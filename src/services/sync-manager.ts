import type {
  CategoryVote, MatchChatMessage, MatchManifest, MatchParticipant, MatchReaction,
  MatchActivityState, QuickReaction, ResultFile, Snapshot, RankedEntry, TeamStanding, PlayerFile,
  PowerUseEvent, GlobalLeaderboardEntry, LiveAnswerAcknowledgement
} from "../types/index.js";
import type { StorageDriver, StoredFile } from "./storage-driver.js";
import type { RoomConnectionStatus } from "./live-room-client.js";
import { computeRanking } from "../core/ranking-engine.js";
import { snapshotHash } from "../core/question-engine.js";
import { computeGlobalLeaderboard, type LeaderboardMatch } from "../core/global-leaderboard.js";

function asError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error && typeof error === "object") {
    const value = error as { message?: unknown; code?: unknown };
    const normalized = new Error(typeof value.message === "string" ? value.message : String(error));
    if (typeof value.code === "string") Object.assign(normalized, { code: value.code });
    return normalized;
  }
  return new Error(String(error));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowedKeys.includes(key));
}

function isDateTimeString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i);
  if (!parts || !Number.isFinite(Date.parse(value.toUpperCase()))) return false;

  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map(Number);
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(year, month - 1, day);
  calendarDate.setUTCHours(hour, minute, second, 0);
  return calendarDate.getUTCFullYear() === year &&
    calendarDate.getUTCMonth() === month - 1 &&
    calendarDate.getUTCDate() === day;
}

export interface LiveRoomTransport {
  loadActivity(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">): Promise<MatchActivityState>;
  subscribeActivity(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    listener: (activity: MatchActivityState) => void,
    onError?: (error: Error) => void,
    onStatus?: (status: RoomConnectionStatus) => void
  ): () => void;
  voteCategory(
    matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">, categoryId: string,
    roundIndex?: number, options?: { id: string; label: string; packIds: string[] }[]
  ): Promise<void>;
  sendReaction(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">, emoji: QuickReaction): Promise<void>;
  markQuestionReady?(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">, questionInstanceId: string): Promise<number | null>;
  sendPowerUse(
    matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">, questionInstanceId: string
  ): Promise<string>;
  sendChat(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">, text: string): Promise<MatchChatMessage>;
  publishResult(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">, result: ResultFile): Promise<LiveAnswerAcknowledgement>;
  syncResult(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">, result: ResultFile): Promise<void>;
  finalizeMatch?(
    matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">
  ): Promise<{ ready: boolean; results: ResultFile[] }>;
  retryConnection(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">): void;
  joinMatch(matchId: string, participant: MatchParticipant): Promise<MatchManifest>;
  startMatch(
    matchId: string, playerId: string, rounds: MatchManifest["rounds"], snapshot: Snapshot, startsAtIso: string
  ): Promise<MatchManifest>;
  advanceRound(
    matchId: string, playerId: string, rounds: MatchManifest["rounds"], snapshot: Snapshot,
    activeRoundIndex: number, startsAtIso: string
  ): Promise<MatchManifest>;
  activateTiebreaker(matchId: string, playerId: string): Promise<MatchManifest>;
}

/**
 * Protocolo descentralizado (secao 12): manifesto imutavel, registros
 * individuais cumulativos com revision, fila de sincronizacao e consolidacao
 * deterministica dos resultados disponiveis. A tela de resultados limita o
 * polling automatico a `syncWindowMs`; o ranking só fica definitivo quando
 * todos os participantes concluem.
 */
export class SyncManager {
  private lastChatSentAt = new Map<string, number>();
  private globalLeaderboardCache: { expiresAt: number; entries: GlobalLeaderboardEntry[] } | null = null;

  constructor(private drive: StorageDriver, private liveRoom?: LiveRoomTransport) {}

  get hasLiveRoom(): boolean { return this.liveRoom !== undefined; }

  private matchPath(matchId: string) { return `partidas/${matchId}`; }

  private requireFirebaseRoomControl(): void {
    if (this.drive.kind === "firebase" && !this.liveRoom) {
      throw new Error("O serviço de sala autenticado não está configurado. Atualiza a página ou contacta o administrador.");
    }
  }

  private isRoundConfig(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const round = value as Record<string, unknown>;
    if (!hasOnlyKeys(round, ["roundId", "theme", "type", "mode", "difficulty", "quantity", "timeLimitMs"])) return false;
    if (typeof round.roundId !== "string" || !/^round_\d{2,}$/.test(round.roundId)) return false;

    const theme = round.theme;
    if (!theme || typeof theme !== "object" || Array.isArray(theme)) return false;
    const themeObject = theme as Record<string, unknown>;
    if (!hasOnlyKeys(themeObject, ["packIds"])) return false;
    const packIds = themeObject.packIds;
    const validPackIds = packIds === "all" ||
      (Array.isArray(packIds) && packIds.length > 0 && packIds.every(isNonEmptyString));
    const validDifficulty = (typeof round.difficulty === "number" &&
      Number.isInteger(round.difficulty) && round.difficulty >= 1 && round.difficulty <= 5) ||
      round.difficulty === "mixed" || round.difficulty === "progressive";

    return validPackIds &&
      (round.type === "multiple_choice" || round.type === "true_false" || round.type === "mixed") &&
      (round.mode === "normal" || round.mode === "lightning") &&
      validDifficulty &&
      typeof round.quantity === "number" && Number.isInteger(round.quantity) &&
      round.quantity >= 1 && round.quantity <= 200 &&
      typeof round.timeLimitMs === "number" && Number.isInteger(round.timeLimitMs) &&
      round.timeLimitMs >= 3000 && round.timeLimitMs <= 60000;
  }

  private isOpenMatchManifest(value: unknown): value is MatchManifest {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const manifest = value as Record<string, unknown>;
    if (!hasOnlyKeys(manifest, [
      "schemaVersion", "matchId", "matchType", "title", "createdBy", "createdAtIso",
      "roster", "rounds", "snapshotHash", "status", "syncWindowMs", "startsAtIso",
      "activeRoundIndex", "tiebreakerRoundId", "tiebreakerActive", "resultsFinalized"
    ]) ||
        manifest.schemaVersion !== "1.0.0" ||
        typeof manifest.matchId !== "string" || !/^partida_[a-zA-Z0-9-]+$/.test(manifest.matchId) ||
        typeof manifest.title !== "string" || !manifest.title.trim() || manifest.title.length > 120 ||
        !isNonEmptyString(manifest.createdBy) ||
        !isDateTimeString(manifest.createdAtIso) ||
        (manifest.status !== "open" && manifest.status !== "in_progress") ||
        (manifest.matchType !== "individual" && manifest.matchType !== "teams") ||
        !Array.isArray(manifest.roster) || manifest.roster.length === 0 ||
        !Array.isArray(manifest.rounds) || manifest.rounds.length === 0 ||
        !manifest.rounds.every((round) => this.isRoundConfig(round)) ||
        typeof manifest.snapshotHash !== "string" || !/^[0-9a-f]{8}$/.test(manifest.snapshotHash) ||
        typeof manifest.syncWindowMs !== "number" || !Number.isInteger(manifest.syncWindowMs) ||
        manifest.syncWindowMs < 5000 || manifest.syncWindowMs > 600000 ||
        (manifest.startsAtIso !== undefined && !isDateTimeString(manifest.startsAtIso)) ||
        (manifest.activeRoundIndex !== undefined && (!Number.isInteger(manifest.activeRoundIndex) ||
          Number(manifest.activeRoundIndex) < 0 || Number(manifest.activeRoundIndex) >= manifest.rounds.length)) ||
        (manifest.tiebreakerRoundId !== undefined &&
          (typeof manifest.tiebreakerRoundId !== "string" ||
           !manifest.rounds.some((round) => (round as { roundId?: unknown }).roundId === manifest.tiebreakerRoundId))) ||
        (manifest.tiebreakerActive !== undefined && typeof manifest.tiebreakerActive !== "boolean") ||
        (manifest.resultsFinalized !== undefined && typeof manifest.resultsFinalized !== "boolean")) return false;

    return manifest.roster.every((member: unknown) => {
      if (!member || typeof member !== "object" || Array.isArray(member)) return false;
      const rosterMember = member as Record<string, unknown>;
      return hasOnlyKeys(rosterMember, ["playerId", "displayName", "avatarId", "team"]) &&
        isNonEmptyString(rosterMember.playerId) &&
        isNonEmptyString(rosterMember.displayName) &&
        (rosterMember.avatarId === undefined ||
          (isNonEmptyString(rosterMember.avatarId) && rosterMember.avatarId.length <= 40)) &&
        (rosterMember.team === undefined ||
          (isNonEmptyString(rosterMember.team) && rosterMember.team.length <= 40));
    });
  }

  private parseOpenMatchManifests(contents: string[]): MatchManifest[] {
    const manifests: MatchManifest[] = [];
    const seen = new Set<string>();
    for (const content of contents) {
      try {
        const parsed: unknown = JSON.parse(content);
        if (this.isOpenMatchManifest(parsed) && !seen.has(parsed.matchId)) {
          const manifest = parsed;
          seen.add(manifest.matchId);
          manifests.push(manifest);
        }
      } catch { /* malformed manifests are excluded from the lobby */ }
    }
    return manifests;
  }

  // ---- Publicacao e descoberta (secao 3.1) ----

  async publishMatch(manifest: MatchManifest, snapshot: Snapshot): Promise<void> {
    if (snapshotHash(snapshot) !== manifest.snapshotHash) {
      throw new Error("snapshotHash do manifesto nao corresponde ao snapshot.");
    }
    await this.drive.writeFile(
      `${this.matchPath(manifest.matchId)}/perguntas_snapshot.json`,
      JSON.stringify(snapshot, null, 2)
    );
    for (const member of manifest.roster) {
      const participant: MatchParticipant = {
        playerId: member.playerId,
        displayName: member.displayName,
        ...(member.avatarId ? { avatarId: member.avatarId } : {}),
        ...(member.team ? { team: member.team } : {})
      };
      await this.drive.writeFile(
        `${this.matchPath(manifest.matchId)}/participantes/${this.pathSegment(member.playerId)}.json`,
        JSON.stringify(participant)
      );
    }
    await this.drive.writeFile(
      `${this.matchPath(manifest.matchId)}/partida.json`,
      JSON.stringify(manifest, null, 2)
    );
  }

  private pathSegment(value: string): string {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 120 || trimmed === "." || trimmed === "..") {
      throw new Error("Identificador de arquivo inválido.");
    }
    return encodeURIComponent(trimmed).replaceAll(".", "%2E");
  }

  private parseJsonObject(content: string): Record<string, unknown> | null {
    try {
      const value: unknown = JSON.parse(content);
      return value && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
    } catch { return null; }
  }

  private async listFolderDescendants(path: string): Promise<StoredFile[]> {
    return this.drive.listDescendants
      ? this.drive.listDescendants(path)
      : this.drive.list(path);
  }

  /** Files shared by a room, useful for the lobby and live match listeners. */
  async loadMatchFiles(matchId: string): Promise<StoredFile[]> {
    return this.listFolderDescendants(this.matchPath(matchId));
  }

  subscribeMatchFiles(
    matchId: string,
    listener: (files: StoredFile[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    if (!this.drive.subscribeDescendants) return null;
    try {
      return this.drive.subscribeDescendants(this.matchPath(matchId), listener, onError);
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

  subscribeMatchManifest(
    matchId: string,
    listener: (manifest: MatchManifest) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    const manifestPath = `${this.matchPath(matchId)}/partida.json`;
    const accept = (content: string | null) => {
      if (!content) return;
      try {
        const parsed: unknown = JSON.parse(content);
        if (this.isOpenMatchManifest(parsed) && parsed.matchId === matchId) listener(parsed);
      } catch { /* malformed updates leave the last valid manifest in place */ }
    };

    if (this.drive.subscribeFile) {
      try {
        return this.drive.subscribeFile(manifestPath, (file) => {
          if (file?.path === manifestPath) accept(file.content);
        }, onError);
      } catch (error) {
        onError?.(asError(error));
        return null;
      }
    }

    if (!this.drive.subscribeDescendants) return null;
    return this.subscribeMatchFiles(matchId, (files) => {
      const file = files.find((item) => item.path === manifestPath);
      if (file) accept(file.content);
    }, onError);
  }

  async loadParticipants(matchId: string, fallback: MatchParticipant[] = []): Promise<MatchParticipant[]> {
    const files = await this.listFolderDescendants(`${this.matchPath(matchId)}/participantes`);
    const participants = new Map(fallback.map((member) => [member.playerId, member]));
    for (const file of files) {
      const value = this.parseJsonObject(file.content);
      if (!value || typeof value.playerId !== "string" || typeof value.displayName !== "string") continue;
      participants.set(value.playerId, {
        playerId: value.playerId,
        displayName: value.displayName,
        ...(typeof value.avatarId === "string" ? { avatarId: value.avatarId } : {}),
        ...(typeof value.team === "string" ? { team: value.team } : {})
      });
    }
    return [...participants.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async startMatch(
    manifest: MatchManifest,
    snapshot: Snapshot,
    roster: MatchParticipant[],
    startsAtIso: string
  ): Promise<MatchManifest> {
    this.requireFirebaseRoomControl();
    if (snapshot.matchId !== manifest.matchId) throw new Error("O snapshot pertence a outra partida.");
    if (!isDateTimeString(startsAtIso)) throw new Error("Instante de início inválido.");
    if (this.liveRoom) {
      return this.liveRoom.startMatch(manifest.matchId, manifest.createdBy, manifest.rounds, snapshot, startsAtIso);
    }
    const started: MatchManifest = {
      ...manifest,
      roster,
      snapshotHash: snapshotHash(snapshot),
      status: "in_progress",
      startsAtIso,
      activeRoundIndex: 0,
      tiebreakerActive: false
    };
    // The snapshot lands before the manifest publishes its hash and start time.
    await this.drive.writeFile(
      `${this.matchPath(started.matchId)}/perguntas_snapshot.json`,
      JSON.stringify(snapshot, null, 2)
    );
    await this.drive.writeFile(
      `${this.matchPath(started.matchId)}/partida.json`,
      JSON.stringify(started, null, 2)
    );
    return started;
  }

  async advanceRound(
    manifest: MatchManifest,
    rounds: MatchManifest["rounds"],
    snapshot: Snapshot,
    activeRoundIndex: number,
    startsAtIso: string
  ): Promise<MatchManifest> {
    this.requireFirebaseRoomControl();
    const expectedIndex = (manifest.activeRoundIndex ?? 0) + 1;
    if (manifest.status !== "in_progress" || activeRoundIndex !== expectedIndex ||
        activeRoundIndex >= rounds.length || snapshot.matchId !== manifest.matchId ||
        snapshot.rounds.length !== rounds.length || !isDateTimeString(startsAtIso)) {
      throw new Error("Não é possível publicar esta próxima rodada.");
    }
    if (this.liveRoom) {
      return this.liveRoom.advanceRound(
        manifest.matchId, manifest.createdBy, rounds, snapshot, activeRoundIndex, startsAtIso
      );
    }
    const updated: MatchManifest = {
      ...manifest, rounds, activeRoundIndex, startsAtIso, snapshotHash: snapshotHash(snapshot)
    };
    await this.drive.writeFile(
      `${this.matchPath(updated.matchId)}/perguntas_snapshot.json`, JSON.stringify(snapshot, null, 2)
    );
    await this.drive.writeFile(
      `${this.matchPath(updated.matchId)}/partida.json`, JSON.stringify(updated, null, 2)
    );
    return updated;
  }

  async activateTiebreaker(manifest: MatchManifest): Promise<MatchManifest> {
    this.requireFirebaseRoomControl();
    if (!manifest.tiebreakerRoundId) throw new Error("Esta partida não tem rodada de desempate preparada.");
    if (manifest.tiebreakerActive) return manifest;
    if (this.liveRoom) return this.liveRoom.activateTiebreaker(manifest.matchId, manifest.createdBy);
    const updated = {
      ...manifest,
      tiebreakerActive: true,
      startsAtIso: new Date(Date.now() + 3000).toISOString()
    };
    await this.drive.writeFile(
      `${this.matchPath(updated.matchId)}/partida.json`,
      JSON.stringify(updated, null, 2)
    );
    return updated;
  }

  private parseMatchActivity(files: StoredFile[]): MatchActivityState {
    const votes = new Map<string, CategoryVote>();
    const messages = new Map<string, MatchChatMessage>();
    const reactions = new Map<string, MatchReaction>();
    const powerUses = new Map<string, PowerUseEvent>();
    for (const file of files) {
      const value = this.parseJsonObject(file.content);
      if (!value) continue;
      if (file.path.includes("/atividade/votos/")) {
        if (typeof value.playerId === "string" && typeof value.displayName === "string" &&
            typeof value.categoryId === "string" && typeof value.updatedAtIso === "string") {
          const roundIndex = Number.isInteger(value.roundIndex) ? Number(value.roundIndex) : undefined;
          votes.set(`${value.playerId}:${roundIndex ?? "lobby"}`, {
            playerId: value.playerId, displayName: value.displayName,
            categoryId: value.categoryId,
            ...(roundIndex === undefined ? {} : { roundIndex }),
            updatedAtIso: value.updatedAtIso
          });
        }
      } else if (file.path.includes("/atividade/reacoes/")) {
        if (typeof value.playerId === "string" && typeof value.displayName === "string" &&
            this.isQuickReaction(value.emoji) && typeof value.createdAtIso === "string") {
          reactions.set(value.playerId, {
            playerId: value.playerId, displayName: value.displayName,
            emoji: value.emoji, createdAtIso: value.createdAtIso
          });
        }
      } else if (file.path.includes("/atividade/chat/")) {
        const entries = Array.isArray(value.messages) ? value.messages : [];
        for (const entry of entries) {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
          const message = entry as Record<string, unknown>;
          if (typeof message.id !== "string" || typeof message.playerId !== "string" ||
              typeof message.displayName !== "string" || typeof message.text !== "string" ||
              typeof message.createdAtIso !== "string") continue;
          messages.set(message.id, {
            id: message.id, playerId: message.playerId,
            displayName: message.displayName, text: message.text,
            createdAtIso: message.createdAtIso
          });
        }
      } else if (file.path.includes("/atividade/poderes/")) {
        const events = Array.isArray(value.events) ? value.events : [value];
        for (const entry of events) {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
          const event = entry as Record<string, unknown>;
          if (typeof event.playerId !== "string" || typeof event.displayName !== "string" ||
              typeof event.questionInstanceId !== "string" || typeof event.createdAtIso !== "string") continue;
          powerUses.set(`${event.playerId}:${event.questionInstanceId}`, {
            playerId: event.playerId, displayName: event.displayName,
            questionInstanceId: event.questionInstanceId, createdAtIso: event.createdAtIso
          });
        }
      }
    }
    return {
      votes: [...votes.values()].sort((a, b) => a.playerId.localeCompare(b.playerId)),
      messages: [...messages.values()].sort((a, b) => a.createdAtIso.localeCompare(b.createdAtIso)).slice(-40),
      reactions: [...reactions.values()].sort((a, b) => a.createdAtIso.localeCompare(b.createdAtIso)),
      powerUses: [...powerUses.values()].sort((a, b) => a.createdAtIso.localeCompare(b.createdAtIso)).slice(-50)
    };
  }

  private isQuickReaction(value: unknown): value is QuickReaction {
    return value === "👏" || value === "😮" || value === "😂" || value === "🔥" || value === "❤️";
  }

  async loadMatchActivity(
    matchId: string,
    player?: Pick<MatchParticipant, "playerId" | "displayName">
  ) {
    if (this.liveRoom) {
      if (!player) throw new Error("É necessário identificar o jogador para abrir a sala ao vivo.");
      return this.liveRoom.loadActivity(matchId, player);
    }
    return this.parseMatchActivity(await this.listFolderDescendants(`${this.matchPath(matchId)}/atividade`));
  }

  publishResult(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    result: ResultFile
  ): Promise<LiveAnswerAcknowledgement | null> {
    return this.liveRoom?.publishResult(matchId, player, result) ?? Promise.resolve(null);
  }

  syncLiveResult(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    result: ResultFile
  ): Promise<void> {
    return this.liveRoom?.syncResult(matchId, player, result) ?? Promise.resolve();
  }

  retryLiveRoom(matchId: string, player: Pick<MatchParticipant, "playerId" | "displayName">): void {
    this.liveRoom?.retryConnection(matchId, player);
  }

  subscribeMatchActivity(
    matchId: string,
    listener: (activity: MatchActivityState) => void,
    onError?: (error: Error) => void,
    player?: Pick<MatchParticipant, "playerId" | "displayName">,
    onStatus?: (status: RoomConnectionStatus) => void
  ): (() => void) | null {
    if (this.liveRoom) {
      if (!player) {
        onError?.(new Error("É necessário identificar o jogador para abrir a sala ao vivo."));
        return null;
      }
      return this.liveRoom.subscribeActivity(matchId, player, listener, onError, onStatus);
    }
    if (!this.drive.subscribeDescendants) return null;
    try {
      return this.drive.subscribeDescendants(
        `${this.matchPath(matchId)}/atividade`,
        (files) => listener(this.parseMatchActivity(files)),
        onError
      );
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

  subscribeResults(
    matchId: string,
    listener: (results: ResultFile[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    if (!this.drive.subscribeDescendants) return null;
    try {
      return this.drive.subscribeDescendants(
        `${this.matchPath(matchId)}/resultados`,
        (files) => listener(files.flatMap((file) => {
          const result = this.parseResultFile(file, matchId);
          return result ? [result] : [];
        })),
        onError
      );
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

  async voteCategory(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    categoryId: string,
    roundIndex?: number,
    options?: { id: string; label: string; packIds: string[] }[]
  ): Promise<void> {
    if (!categoryId.trim() || categoryId.length > 80) throw new Error("Categoria inválida.");
    if (roundIndex !== undefined && (!Number.isInteger(roundIndex) || roundIndex < 1 || roundIndex > 100)) {
      throw new Error("Rodada de votação inválida.");
    }
    if (this.liveRoom) {
      return roundIndex === undefined
        ? this.liveRoom.voteCategory(matchId, player, categoryId)
        : this.liveRoom.voteCategory(matchId, player, categoryId, roundIndex, options);
    }
    const vote: CategoryVote = {
      ...player, categoryId, ...(roundIndex === undefined ? {} : { roundIndex }), updatedAtIso: new Date().toISOString()
    };
    await this.drive.writeFile(
      `${this.matchPath(matchId)}/atividade/votos/${this.pathSegment(player.playerId)}${roundIndex === undefined ? "" : `_r${roundIndex}`}.json`,
      JSON.stringify(vote)
    );
  }

  async sendReaction(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    emoji: QuickReaction
  ): Promise<void> {
    if (!this.isQuickReaction(emoji)) throw new Error("Reação inválida.");
    if (this.liveRoom) return this.liveRoom.sendReaction(matchId, player, emoji);
    const reaction: MatchReaction = { ...player, emoji, createdAtIso: new Date().toISOString() };
    await this.drive.writeFile(
      `${this.matchPath(matchId)}/atividade/reacoes/${this.pathSegment(player.playerId)}.json`,
      JSON.stringify(reaction)
    );
  }

  async sendPowerUse(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    questionInstanceId: string
  ): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(questionInstanceId)) throw new Error("Pergunta inválida para usar o poder.");
    if (this.liveRoom) return this.liveRoom.sendPowerUse(matchId, player, questionInstanceId);
    const event: PowerUseEvent = { ...player, questionInstanceId, createdAtIso: new Date().toISOString() };
    const path = `${this.matchPath(matchId)}/atividade/poderes/${this.pathSegment(player.playerId)}.json`;
    const existing = this.parseJsonObject(await this.drive.readFile(path) ?? "");
    const events = Array.isArray(existing?.events) ? existing.events.filter((entry) =>
      !!entry && typeof entry === "object" && !Array.isArray(entry)
    ) as PowerUseEvent[] : [];
    if (!events.some((entry) => entry.questionInstanceId === questionInstanceId)) events.push(event);
    await this.drive.writeFile(
      path,
      JSON.stringify({ playerId: player.playerId, events: events.slice(-50) })
    );
    return null;
  }

  markQuestionReady(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    questionInstanceId: string
  ): Promise<number | null> {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(questionInstanceId)) throw new Error("Pergunta inválida.");
    return this.liveRoom?.markQuestionReady?.(matchId, player, questionInstanceId) ?? Promise.resolve(null);
  }

  async sendChat(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    text: string
  ): Promise<MatchChatMessage> {
    const cleaned = text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ");
    if (!cleaned) throw new Error("A mensagem não pode ficar vazia.");
    if (cleaned.length > 240) throw new Error("A mensagem pode ter até 240 caracteres.");
    const rateKey = `${matchId}:${player.playerId}`;
    const now = Date.now();
    if (now - (this.lastChatSentAt.get(rateKey) ?? Number.NEGATIVE_INFINITY) < 1200) {
      throw new Error("Aguarda um instante antes de enviar outra mensagem.");
    }
    if (this.liveRoom) {
      const message = await this.liveRoom.sendChat(matchId, player, cleaned);
      this.lastChatSentAt.set(rateKey, now);
      return message;
    }
    const path = `${this.matchPath(matchId)}/atividade/chat/${this.pathSegment(player.playerId)}.json`;
    const previous = await this.drive.readFile(path);
    const previousObject = previous ? this.parseJsonObject(previous) : null;
    const messages = Array.isArray(previousObject?.messages)
      ? previousObject.messages.filter((entry): entry is MatchChatMessage =>
          !!entry && typeof entry === "object" && !Array.isArray(entry) &&
          typeof (entry as Record<string, unknown>).id === "string" &&
          typeof (entry as Record<string, unknown>).playerId === "string" &&
          typeof (entry as Record<string, unknown>).displayName === "string" &&
          typeof (entry as Record<string, unknown>).text === "string" &&
          typeof (entry as Record<string, unknown>).createdAtIso === "string")
      : [];
    const message: MatchChatMessage = {
      id: `${now}_${Math.random().toString(36).slice(2, 8)}`,
      ...player,
      text: cleaned,
      createdAtIso: new Date(now).toISOString()
    };
    messages.push(message);
    await this.drive.writeFile(path, JSON.stringify({ messages: messages.slice(-100) }));
    this.lastChatSentAt.set(rateKey, now);
    return message;
  }

  async listOpenMatches(): Promise<MatchManifest[]> {
    let manifestContents: string[];
    if (this.drive.listOpenMatchManifests) {
      manifestContents = await this.drive.listOpenMatchManifests();
    } else {
      const files = this.drive.listDescendants
        ? await this.drive.listDescendants("partidas")
        : await this.drive.list("partidas");
      manifestContents = files
        .filter((file) => file.path.endsWith("/partida.json"))
        .map((file) => file.content);
    }
    return this.parseOpenMatchManifests(manifestContents);
  }

  /**
   * Subscribe to indexed manifests when the driver supports realtime updates.
   * Returns null for local/legacy drivers so callers can use a polling fallback.
   */
  subscribeOpenMatches(
    listener: (matches: MatchManifest[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    if (!this.drive.subscribeOpenMatches) return null;
    try {
      return this.drive.subscribeOpenMatches(
        (contents) => listener(this.parseOpenMatchManifests(contents)),
        onError
      );
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

  async loadMatch(matchId: string): Promise<{ manifest: MatchManifest; snapshot: Snapshot } | null> {
    const mRaw = await this.drive.readFile(`${this.matchPath(matchId)}/partida.json`);
    const sRaw = await this.drive.readFile(`${this.matchPath(matchId)}/perguntas_snapshot.json`);
    if (!mRaw || !sRaw) return null;
    const manifest = JSON.parse(mRaw) as MatchManifest;
    const snapshot = JSON.parse(sRaw) as Snapshot;
    if (snapshotHash(snapshot) !== manifest.snapshotHash) {
      throw new Error("Divergencia: snapshot nao corresponde ao hash do manifesto.");
    }
    return { manifest, snapshot };
  }

  // ---- Participantes (lista congelada no inicio) ----

  async joinMatch(manifest: MatchManifest, player: PlayerFile): Promise<MatchManifest> {
    this.requireFirebaseRoomControl();
    if (this.liveRoom) {
      return this.liveRoom.joinMatch(manifest.matchId, {
        playerId: player.playerId,
        displayName: player.displayName,
        ...(player.avatarId ? { avatarId: player.avatarId } : {})
      });
    }
    const already = manifest.roster.some((r) => r.playerId === player.playerId);
    const roster = already
      ? manifest.roster.map((member) => member.playerId === player.playerId
        ? { ...member, displayName: player.displayName, avatarId: player.avatarId }
        : member)
      : [...manifest.roster, {
          playerId: player.playerId,
          displayName: player.displayName,
          avatarId: player.avatarId
        }];
    const updated: MatchManifest = { ...manifest, roster };
    await this.drive.writeFile(
      `${this.matchPath(updated.matchId)}/participantes/jogador_${player.playerId.replace(/^jogador_/, "")}.json`,
      JSON.stringify(player, null, 2)
    );
    // Roster congelado: somente o criador republica o manifesto apos todos entrarem.
    await this.drive.writeFile(
      `${this.matchPath(updated.matchId)}/partida.json`,
      JSON.stringify(updated, null, 2)
    );
    return updated;
  }

  // ---- Resultados ----

  async uploadResult(result: ResultFile): Promise<void> {
    if (this.drive.kind === "firebase" && this.liveRoom) return;
    const existing = await this.drive.readFile(
      `${this.matchPath(result.matchId)}/resultados/jogador_${result.playerId.replace(/^jogador_/, "")}.json`
    );
    let revision = result.revision;
    if (existing) {
      const prev = JSON.parse(existing) as ResultFile;
      if (prev.revision >= revision && prev.updatedAtIso >= result.updatedAtIso &&
          prev.status === result.status && prev.currentRound === result.currentRound &&
          prev.powerCharges === result.powerCharges &&
          JSON.stringify(prev.powerAwardedRounds ?? []) === JSON.stringify(result.powerAwardedRounds ?? []) &&
          JSON.stringify(prev.usedPowerQuestionIds ?? []) === JSON.stringify(result.usedPowerQuestionIds ?? []) &&
          JSON.stringify(prev.answers) === JSON.stringify(result.answers)) {
        return; // operacao repetida com mesmos dados nao duplica pontos
      }
      revision = Math.max(revision, prev.revision + 1);
    }
    const toWrite: ResultFile = { ...result, revision };
    await this.drive.writeFile(
      `${this.matchPath(result.matchId)}/resultados/jogador_${result.playerId.replace(/^jogador_/, "")}.json`,
      JSON.stringify(toWrite, null, 2)
    );
    this.globalLeaderboardCache = null;
  }

  async loadResults(matchId: string): Promise<ResultFile[]> {
    const files = await this.drive.list(`${this.matchPath(matchId)}/resultados`);
    const results: ResultFile[] = [];
    for (const f of files) {
      const result = this.parseResultFile(f, matchId);
      if (result) results.push(result);
    }
    return results;
  }

  async loadGlobalLeaderboard(): Promise<GlobalLeaderboardEntry[]> {
    if (this.globalLeaderboardCache && this.globalLeaderboardCache.expiresAt > Date.now()) {
      return structuredClone(this.globalLeaderboardCache.entries);
    }
    const files = this.drive.listDescendants
      ? await this.drive.listDescendants("partidas")
      : await this.drive.list("partidas");
    const groups = new Map<string, {
      manifest?: MatchManifest;
      snapshot?: Snapshot;
      results: ResultFile[];
    }>();
    const groupFor = (matchId: string) => {
      const current = groups.get(matchId) ?? { results: [] };
      groups.set(matchId, current);
      return current;
    };
    for (const file of files) {
      const segments = file.path.split("/");
      if (segments.length < 3 || segments[0] !== "partidas" || !/^partida_[A-Za-z0-9-]{1,80}$/.test(segments[1]!)) continue;
      const matchId = segments[1]!;
      const group = groupFor(matchId);
      if (file.path === `${this.matchPath(matchId)}/partida.json`) {
        try {
          const manifest = JSON.parse(file.content) as MatchManifest;
          if (manifest.matchId === matchId && Array.isArray(manifest.roster) && Array.isArray(manifest.rounds)) group.manifest = manifest;
        } catch { /* ignore damaged legacy file */ }
      } else if (file.path === `${this.matchPath(matchId)}/perguntas_snapshot.json`) {
        try {
          const snapshot = JSON.parse(file.content) as Snapshot;
          if (snapshot.matchId === matchId && Array.isArray(snapshot.rounds)) group.snapshot = snapshot;
        } catch { /* ignore damaged legacy file */ }
      } else if (segments[2] === "resultados") {
        const result = this.parseResultFile(file, matchId);
        if (result) group.results.push(result);
      }
    }
    const matches: LeaderboardMatch[] = [...groups.values()].flatMap((group) => {
      if (!group.manifest || !group.snapshot || snapshotHash(group.snapshot) !== group.manifest.snapshotHash) return [];
      return [{ manifest: group.manifest, snapshot: group.snapshot, results: group.results }];
    });
    const entries = computeGlobalLeaderboard(matches);
    this.globalLeaderboardCache = { expiresAt: Date.now() + 60_000, entries };
    return structuredClone(entries);
  }

  private parseResultFile(file: StoredFile, matchId: string): ResultFile | null {
    const value = this.parseJsonObject(file.content);
    if (!value) return null;
    const playerId = value.playerId;
    if (value.schemaVersion !== "1.0.0" || value.matchId !== matchId ||
        typeof playerId !== "string" || !/^jogador_[A-Za-z0-9_-]{1,120}$/.test(playerId) ||
        file.path !== `${this.matchPath(matchId)}/resultados/${this.pathSegment(playerId)}.json` ||
        typeof value.revision !== "number" || !Number.isInteger(value.revision) || value.revision < 0 ||
        typeof value.currentRound !== "number" || !Number.isInteger(value.currentRound) || value.currentRound < 0 ||
        (value.status !== "joined" && value.status !== "playing" && value.status !== "finished" && value.status !== "abandoned") ||
        !Array.isArray(value.answers) || !isDateTimeString(value.updatedAtIso)) return null;
    return value as unknown as ResultFile;
  }

  // ---- Consolidação ----

  /** Consolidates the result files currently available for the frozen roster. */
  async consolidate(
    manifest: MatchManifest,
    snapshot: Snapshot,
    player?: Pick<MatchParticipant, "playerId" | "displayName">
  ): Promise<{ ranking: RankedEntry[]; teams: TeamStanding[]; provisional: boolean; pendingPlayers: string[] }> {
    let results: ResultFile[];
    if (this.liveRoom?.finalizeMatch && player) {
      const finalized = await this.liveRoom.finalizeMatch(manifest.matchId, player);
      results = finalized.results;
      if (finalized.ready) this.globalLeaderboardCache = null;
    } else if (this.liveRoom && this.drive.kind === "firebase") {
      throw new Error("Entra no teu perfil para consultar o placar oficial.");
    } else {
      results = await this.loadResults(manifest.matchId);
    }

    const finishedIds = new Set(
      results.filter((r) => r.status === "finished").map((r) => r.playerId)
    );
    const pendingPlayers = manifest.roster
      .map((r) => r.playerId)
      .filter((id) => !finishedIds.has(id));
    const provisional = pendingPlayers.length > 0;

    const maxRound = Math.max(
      ...results.map((r) => r.currentRound),
      ...manifest.roster.map(() => 1)
    );
    const ranking = computeRanking({
      snapshot,
      results,
      roster: manifest.roster,
      maxRoundReached: maxRound
    });

    const teams = this.computeTeams(manifest, ranking);
    return { ranking, teams, provisional, pendingPlayers };
  }

  /**
   * Equipes (secao 11): pontuacaoEquipe = somaDosPontosIndividuais /
   * quantidadeDeIntegrantesInscritosNoInicio (denominador congelado).
   */
  computeTeams(manifest: MatchManifest, ranking: RankedEntry[]): TeamStanding[] {
    if (manifest.matchType !== "teams") return [];
    const byTeam = new Map<string, { sum: number; size: number }>();
    for (const r of manifest.roster) {
      if (!r.team) continue;
      const acc = byTeam.get(r.team) ?? { sum: 0, size: 0 };
      acc.size += 1; // congelado no inicio, mesmo se desconectar
      byTeam.set(r.team, acc);
    }
    const points = new Map(ranking.map((e) => [e.playerId, e.points]));
    const standings: TeamStanding[] = [];
    for (const [team, acc] of byTeam) {
      if (acc.size === 0) continue; // equipes vazias nao sao permitidas
      let sum = 0;
      for (const r of manifest.roster) {
        if (r.team === team) sum += points.get(r.playerId) ?? 0;
      }
      standings.push({ team, score: sum / acc.size });
    }
    standings.sort((a, b) => b.score - a.score || a.team.localeCompare(b.team));
    return standings;
  }
}
