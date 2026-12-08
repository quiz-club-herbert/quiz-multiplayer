import {
  canAcceptRoomConnection,
  RoomStateStore,
  type RoomAnswer,
  type RoomCommand,
  type RoomGameContext,
  type RoomIdentity,
  type RoomVoteOption,
  type RoomStorage
} from "./room-state.js";

const MAX_TICKET_BODY = 2048;
const MAX_SOCKET_FRAME = 4096;
const ROOM_IDLE_TTL_MS = 24 * 60 * 60 * 1000;
const ROOM_SOCKET_LEASE_MS = 5 * 60 * 1000;
const LAST_ACTIVITY_KEY = "room:last-activity";
const EVENT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MATCH_ID = /^partida_[A-Za-z0-9-]{1,80}$/;

interface RoomContext {
  storage: { kv: RoomStorage; setAlarm?(time: number | Date): Promise<void> };
  acceptWebSocket(socket: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
}

interface RoomSocket extends WebSocket {
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

interface RoomSocketAttachment {
  identity: RoomIdentity;
  leaseExpiresAt: number;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function isIdentity(value: unknown): value is RoomIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const identity = value as Record<string, unknown>;
  return typeof identity.uid === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(identity.uid) &&
    identity.playerId === `jogador_${identity.uid}` &&
    typeof identity.displayName === "string" && identity.displayName.trim().length > 0 &&
    identity.displayName.length <= 80;
}

function identityFromSocket(socket: RoomSocket): RoomIdentity | null {
  return socketAttachment(socket)?.identity ?? null;
}

function socketAttachment(socket: RoomSocket): RoomSocketAttachment | null {
  const value = socket.deserializeAttachment();
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const attachment = value as Record<string, unknown>;
  if (!isIdentity(attachment.identity) || typeof attachment.leaseExpiresAt !== "number" ||
      !Number.isFinite(attachment.leaseExpiresAt)) return null;
  return { identity: attachment.identity, leaseExpiresAt: attachment.leaseExpiresAt };
}

function safeSend(socket: RoomSocket, value: unknown): void {
  try { socket.send(JSON.stringify(value)); }
  catch { try { socket.close(1011, "send-failed"); } catch { /* socket already closed */ } }
}

/** One hibernatable WebSocket room and bounded activity state per match ID. */
export class QuizRoom {
  private readonly roomState: RoomStateStore;

  constructor(private readonly ctx: RoomContext, _env: unknown) {
    this.roomState = new RoomStateStore(ctx.storage.kv);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ticket" && request.method === "POST") return this.issueTicket(request);
    if (url.pathname === "/lease" && request.method === "POST") return this.renewLease(request);
    if (url.pathname === "/context-status" && request.method === "GET") {
      return jsonResponse({ available: this.roomState.hasGameContext() }, 200);
    }
    if (url.pathname === "/activity" && request.method === "GET") {
      const viewer = url.searchParams.get("viewer") ?? "";
      if (!/^jogador_[A-Za-z0-9_-]{1,120}$/.test(viewer)) {
        return jsonResponse({ error: "invalid-viewer" }, 400);
      }
      return jsonResponse(this.activityWithPresence(viewer), 200);
    }
    if (url.pathname === "/validate-tiebreaker" && request.method === "POST") return this.validateTiebreaker(request);
    if (url.pathname === "/final-results" && request.method === "GET") {
      return jsonResponse(this.roomState.finalResults(), 200);
    }
    if (url.pathname === "/context" && request.method === "POST") return this.updateGameContext(request);
    if (url.pathname === "/validate-advance" && request.method === "POST") return this.validateAdvance(request);
    if (url.pathname === "/activate-tiebreaker" && request.method === "POST") return this.activateTiebreaker(request);
    if (url.pathname === "/connect" && request.method === "GET") return this.connect(request, url);
    return jsonResponse({ error: "not-found" }, 404);
  }

  webSocketMessage(socket: WebSocket, rawMessage: string | ArrayBuffer): void {
    const ws = socket as RoomSocket;
    const text = typeof rawMessage === "string"
      ? rawMessage
      : new TextDecoder().decode(rawMessage);
    if (text.length > MAX_SOCKET_FRAME) {
      try { ws.close(1009, "message-too-large"); } catch { /* socket already closed */ }
      return;
    }
    const attachment = socketAttachment(ws);
    if (!attachment) {
      try { ws.close(1008, "invalid-socket-identity"); } catch { /* socket already closed */ }
      return;
    }
    if (attachment.leaseExpiresAt <= Date.now()) {
      try { ws.close(1008, "room-lease-expired"); } catch { /* socket already closed */ }
      this.broadcastPresence();
      return;
    }
    const identity = attachment.identity;

    let value: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      value = parsed as Record<string, unknown>;
    } catch { return; }
    if (typeof value.id !== "string" || !EVENT_ID.test(value.id)) return;

    let command: RoomCommand | null = null;
    if (value.type === "chat.send" && typeof value.text === "string") {
      command = { id: value.id, type: "chat.send", text: value.text };
    } else if (value.type === "vote.set" && typeof value.categoryId === "string" &&
        (value.roundIndex === undefined || Number.isInteger(value.roundIndex))) {
      command = {
        id: value.id, type: "vote.set", categoryId: value.categoryId,
        ...(Number.isInteger(value.roundIndex) ? { roundIndex: value.roundIndex as number } : {}),
        ...(Array.isArray(value.options) ? { options: value.options as RoomVoteOption[] } : {})
      };
    } else if (value.type === "reaction.send" && typeof value.emoji === "string") {
      command = { id: value.id, type: "reaction.send", emoji: value.emoji };
    } else if (value.type === "question.ready" && typeof value.questionInstanceId === "string") {
      command = { id: value.id, type: "question.ready", questionInstanceId: value.questionInstanceId };
    } else if (value.type === "power.use" && typeof value.questionInstanceId === "string") {
      command = { id: value.id, type: "power.use", questionInstanceId: value.questionInstanceId };
    } else if (value.type === "result.update" && typeof value.matchId === "string" &&
        MATCH_ID.test(value.matchId) && Number.isInteger(value.revision) &&
        Number.isInteger(value.currentRound) && typeof value.status === "string" &&
        typeof value.updatedAtIso === "string") {
      const answer = roomAnswer(value.answer);
      if (answer) {
        command = {
          id: value.id,
          type: "result.update",
          matchId: value.matchId,
          revision: value.revision as number,
          currentRound: value.currentRound as number,
          status: value.status as "joined" | "playing" | "finished" | "abandoned",
          updatedAtIso: value.updatedAtIso,
          answer
        };
      }
    }

    if (!command) {
      safeSend(ws, { type: "ack", id: value.id, ok: false, error: "invalid-event" });
      return;
    }
    const result = this.roomState.applyCommand(identity, command);
    safeSend(ws, {
      type: "ack",
      id: value.id,
      ok: result.ok,
      ...(result.ok ? {
        ...(result.message ? { message: result.message } : {}),
        ...(result.responseOrder == null ? {} : { responseOrder: result.responseOrder }),
        ...(result.readyAtIso == null ? {} : { readyAtIso: result.readyAtIso }),
        ...(result.remainingMs == null ? {} : { remainingMs: result.remainingMs }),
        ...(result.nextQuestionInMs == null ? {} : { nextQuestionInMs: result.nextQuestionInMs }),
        ...(result.removedOptionId == null ? {} : { removedOptionId: result.removedOptionId })
      } : { error: result.error })
    });
    if (result.ok) {
      this.scheduleExpiry();
      this.broadcastActivity();
    }
  }

  webSocketClose(): void {
    this.scheduleExpiry();
    this.broadcastPresence();
  }

  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "socket-error"); } catch { /* socket already closed */ }
    this.scheduleExpiry();
    this.broadcastPresence();
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const socket of this.sockets()) {
      const attachment = socketAttachment(socket);
      if (!attachment || attachment.leaseExpiresAt <= now) {
        try { socket.close(1008, "room-lease-expired"); } catch { /* socket already closed */ }
      }
    }
    if (this.activeSockets().length > 0) {
      this.scheduleNextAlarm();
      return;
    }
    const lastActivityAt = this.ctx.storage.kv.get<number>(LAST_ACTIVITY_KEY) ?? now;
    const expiresAt = lastActivityAt + ROOM_IDLE_TTL_MS;
    if (expiresAt <= now) {
      this.roomState.clear();
      this.ctx.storage.kv.delete(LAST_ACTIVITY_KEY);
      return;
    }
    await this.ctx.storage.setAlarm?.(expiresAt);
  }

  private scheduleExpiry(): void {
    this.ctx.storage.kv.put(LAST_ACTIVITY_KEY, Date.now());
    this.scheduleNextAlarm();
  }

  private scheduleNextAlarm(): void {
    const now = Date.now();
    const idleExpiry = (this.ctx.storage.kv.get<number>(LAST_ACTIVITY_KEY) ?? now) + ROOM_IDLE_TTL_MS;
    const leaseExpiries = this.sockets()
      .map((socket) => socketAttachment(socket)?.leaseExpiresAt ?? 0)
      .filter((expiresAt) => expiresAt > now);
    const nextExpiry = leaseExpiries.length > 0
      ? Math.min(idleExpiry, ...leaseExpiries)
      : idleExpiry;
    void this.ctx.storage.setAlarm?.(nextExpiry);
  }

  private async issueTicket(request: Request): Promise<Response> {
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > MAX_TICKET_BODY) return jsonResponse({ error: "request-too-large" }, 413);
    const text = await request.text();
    if (text.length > MAX_TICKET_BODY) return jsonResponse({ error: "request-too-large" }, 413);

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse({ error: "invalid-ticket-request" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch { return jsonResponse({ error: "invalid-ticket-request" }, 400); }
    if (!isIdentity(body.identity) || typeof body.origin !== "string" ||
        typeof body.matchId !== "string" || !MATCH_ID.test(body.matchId)) {
      return jsonResponse({ error: "invalid-ticket-request" }, 400);
    }
    let origin: string;
    try {
      const parsedOrigin = new URL(body.origin);
      if ((parsedOrigin.protocol !== "https:" && parsedOrigin.hostname !== "localhost") ||
          parsedOrigin.origin !== body.origin) return jsonResponse({ error: "invalid-ticket-request" }, 400);
      origin = parsedOrigin.origin;
    } catch { return jsonResponse({ error: "invalid-ticket-request" }, 400); }

    const currentIdentities = this.activeSockets().flatMap((socket) => {
      const activeIdentity = identityFromSocket(socket);
      return activeIdentity ? [activeIdentity] : [];
    });
    if (!canAcceptRoomConnection(currentIdentities, body.identity.uid)) {
      return jsonResponse({ error: "room-socket-capacity" }, 429);
    }

    try {
      const ticket = this.roomState.issueTicket(body.identity, origin, body.matchId);
      this.scheduleExpiry();
      return jsonResponse(ticket, 200);
    } catch {
      return jsonResponse({ error: "room-ticket-capacity" }, 429);
    }
  }

  private async updateGameContext(request: Request): Promise<Response> {
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > 900 * 1024) return jsonResponse({ error: "context-too-large" }, 413);
    let value: unknown;
    try { value = await request.json(); }
    catch { return jsonResponse({ error: "invalid-room-context" }, 400); }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return jsonResponse({ error: "invalid-room-context" }, 400);
    }
    try {
      this.roomState.setGameContext(value as RoomGameContext);
      this.scheduleExpiry();
      this.broadcastActivity();
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : "invalid-room-context" }, 400);
    }
  }

  private async validateAdvance(request: Request): Promise<Response> {
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > 900 * 1024) return jsonResponse({ error: "request-too-large" }, 413);
    let input: unknown;
    try { input = await request.json(); }
    catch { return jsonResponse({ error: "invalid-round-advance" }, 400); }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return jsonResponse({ error: "invalid-round-advance" }, 400);
    }
    const value = input as Record<string, unknown>;
    if (typeof value.playerId !== "string" || !/^jogador_[A-Za-z0-9_-]{1,120}$/.test(value.playerId) ||
        typeof value.isAdmin !== "boolean" || !Number.isInteger(value.activeRoundIndex) ||
        typeof value.startsAtIso !== "string" || !Array.isArray(value.rounds) ||
        !value.snapshot || typeof value.snapshot !== "object" || Array.isArray(value.snapshot)) {
      return jsonResponse({ error: "invalid-round-advance" }, 400);
    }
    const result = this.roomState.validateAdvance({
      playerId: value.playerId,
      isAdmin: value.isAdmin,
      rounds: value.rounds,
      snapshot: value.snapshot,
      activeRoundIndex: value.activeRoundIndex as number,
      startsAtIso: value.startsAtIso
    });
    return result.ok ? jsonResponse({ ok: true }, 200) : jsonResponse(result, 409);
  }

  private async validateTiebreaker(request: Request): Promise<Response> {
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > MAX_TICKET_BODY) return jsonResponse({ error: "request-too-large" }, 413);
    let value: unknown;
    try { value = await request.json(); }
    catch { return jsonResponse({ error: "invalid-tiebreaker" }, 400); }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return jsonResponse({ error: "invalid-tiebreaker" }, 400);
    }
    const body = value as Record<string, unknown>;
    if (typeof body.playerId !== "string" || !/^jogador_[A-Za-z0-9_-]{1,120}$/.test(body.playerId) ||
        typeof body.isAdmin !== "boolean") return jsonResponse({ error: "invalid-tiebreaker" }, 400);
    const result = this.roomState.validateTiebreaker(body.playerId, body.isAdmin);
    return result.ok ? jsonResponse({ ok: true }, 200) : jsonResponse(result, 409);
  }

  private async activateTiebreaker(request: Request): Promise<Response> {
    let value: unknown;
    try { value = await request.json(); }
    catch { return jsonResponse({ error: "invalid-tiebreaker" }, 400); }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return jsonResponse({ error: "invalid-tiebreaker" }, 400);
    }
    const body = value as Record<string, unknown>;
    if (!Number.isInteger(body.activeRoundIndex) || typeof body.startsAtIso !== "string") {
      return jsonResponse({ error: "invalid-tiebreaker" }, 400);
    }
    try {
      this.roomState.activateTiebreaker(body.activeRoundIndex as number, body.startsAtIso);
      this.scheduleExpiry();
      this.broadcastActivity();
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : "invalid-tiebreaker" }, 409);
    }
  }

  private connect(request: Request, url: URL): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return jsonResponse({ error: "websocket-upgrade-required" }, 426);
    }
    const origin = request.headers.get("origin") ?? "";
    const ticket = url.searchParams.get("ticket") ?? "";
    if (!origin || !ticket || ticket.length > 128) return jsonResponse({ error: "invalid-room-ticket" }, 401);
    const identity = this.roomState.consumeTicket(ticket, origin);
    if (!identity) return jsonResponse({ error: "invalid-room-ticket" }, 401);
    const currentIdentities = this.activeSockets().flatMap((socket) => {
      const activeIdentity = identityFromSocket(socket);
      return activeIdentity ? [activeIdentity] : [];
    });
    if (!canAcceptRoomConnection(currentIdentities, identity.uid)) {
      return jsonResponse({ error: "room-socket-capacity" }, 429);
    }

    const Pair = (globalThis as unknown as {
      WebSocketPair: new () => { 0: WebSocket; 1: WebSocket }
    }).WebSocketPair;
    const pair = new Pair();
    const client = pair[0];
    const server = pair[1] as RoomSocket;
    server.serializeAttachment({ identity, leaseExpiresAt: Date.now() + ROOM_SOCKET_LEASE_MS });
    this.ctx.acceptWebSocket(server, ["room"]);
    this.scheduleExpiry();
    safeSend(server, { type: "snapshot", activity: this.activityWithPresence(identity.playerId) });
    this.broadcastPresence(server);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  private activityWithPresence(viewerPlayerId?: string) {
    const activity = this.roomState.snapshotFor(viewerPlayerId ?? "");
    const online = new Map<string, { playerId: string; displayName: string }>();
    for (const socket of this.activeSockets()) {
      const identity = identityFromSocket(socket);
      if (identity) online.set(identity.playerId, {
        playerId: identity.playerId,
        displayName: identity.displayName
      });
    }
    const powerUses = activity.powerUses.map((event) => {
      if (event.playerId === viewerPlayerId) return event;
      const { removedOptionId: _removedOptionId, ...publicEvent } = event;
      return publicEvent;
    });
    return { ...activity, powerUses, onlinePlayers: [...online.values()] };
  }

  private sockets(): RoomSocket[] {
    return this.ctx.getWebSockets("room") as RoomSocket[];
  }

  private activeSockets(): RoomSocket[] {
    const now = Date.now();
    return this.sockets().filter((socket) => {
      const attachment = socketAttachment(socket);
      return attachment !== null && attachment.leaseExpiresAt > now;
    });
  }

  private broadcastActivity(): void {
    for (const socket of this.activeSockets()) {
      const identity = identityFromSocket(socket);
      if (!identity) continue;
      const frame = JSON.stringify({ type: "activity", activity: this.activityWithPresence(identity.playerId) });
      try { socket.send(frame); }
      catch { try { socket.close(1011, "send-failed"); } catch { /* socket already closed */ } }
    }
  }

  private broadcastPresence(except?: RoomSocket): void {
    const frame = JSON.stringify({ type: "presence", onlinePlayers: this.activityWithPresence().onlinePlayers });
    for (const socket of this.activeSockets()) {
      if (socket === except) continue;
      try { socket.send(frame); }
      catch { try { socket.close(1011, "send-failed"); } catch { /* socket already closed */ } }
    }
  }

  private async renewLease(request: Request): Promise<Response> {
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > MAX_TICKET_BODY) return jsonResponse({ error: "request-too-large" }, 413);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse({ error: "invalid-room-lease" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch { return jsonResponse({ error: "invalid-room-lease" }, 400); }
    if (!isIdentity(body.identity)) return jsonResponse({ error: "invalid-room-lease" }, 400);

    const identity = body.identity;
    const matching = this.sockets().filter((socket) => {
      const attachment = socketAttachment(socket);
      return attachment?.identity.uid === identity.uid &&
        attachment.identity.playerId === identity.playerId &&
        attachment.leaseExpiresAt > Date.now();
    });
    if (matching.length === 0) return jsonResponse({ error: "room-lease-expired" }, 409);
    const leaseExpiresAt = Date.now() + ROOM_SOCKET_LEASE_MS;
    for (const socket of matching) socket.serializeAttachment({ identity, leaseExpiresAt });
    this.scheduleExpiry();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }
}

function roomAnswer(value: unknown): RoomAnswer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.questionInstanceId !== "string" || typeof raw.questionId !== "string" ||
      (raw.status !== "answered" && raw.status !== "timeout" && raw.status !== "invalidated")) return null;
  return {
    questionInstanceId: raw.questionInstanceId,
    questionId: raw.questionId,
    status: raw.status,
    ...(typeof raw.selectedOptionId === "string" || raw.selectedOptionId === null
      ? { selectedOptionId: raw.selectedOptionId } : {}),
    ...(typeof raw.selectedAnswer === "boolean" || raw.selectedAnswer === null
      ? { selectedAnswer: raw.selectedAnswer } : {}),
    ...(typeof raw.responseTimeMs === "number" || raw.responseTimeMs === null
      ? { responseTimeMs: raw.responseTimeMs } : {}),
    ...(Number.isInteger(raw.responseOrder) && Number(raw.responseOrder) > 0
      ? { responseOrder: Number(raw.responseOrder) } : {}),
    ...(typeof raw.answeredAtIso === "string" ? { answeredAtIso: raw.answeredAtIso } : {})
  };
}
