// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../src/app.js";
import type { Catalog } from "../../src/repositories/questions.js";
import type { MatchManifest } from "../../src/types/index.js";
import { matchesScreen } from "../../src/screens/matches.js";
import { readFileSync } from "node:fs";
import type { QuestionPack } from "../../src/types/index.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function emptyCatalog(): Catalog {
  return { valid: [], invalid: [], conflicts: [] };
}

function openManifest(title: string): MatchManifest {
  return {
    schemaVersion: "1.0.0",
    matchId: `partida_${title.toLowerCase().replaceAll(" ", "_")}`,
    matchType: "individual",
    title,
    createdBy: "jogador_1",
    createdAtIso: "2026-12-06T00:00:00.000Z",
    roster: [],
    rounds: [],
    snapshotHash: "hash",
    status: "open",
    syncWindowMs: 120000
  };
}

function makeApp(
  refreshCatalog: () => Promise<Catalog>,
  listOpenMatches: () => Promise<MatchManifest[]>,
  subscribeOpenMatches: (
    listener: (matches: MatchManifest[]) => void,
    onError?: (error: Error) => void
  ) => (() => void) | null = () => null
) {
  const cleanups: Array<() => void> = [];
  const sync = {
    listOpenMatches: vi.fn(listOpenMatches),
    subscribeOpenMatches: vi.fn(subscribeOpenMatches),
    joinMatch: vi.fn()
  };
  const app = {
    refreshCatalog: vi.fn(refreshCatalog),
    registerScreenCleanup: vi.fn((cleanup: () => void) => cleanups.push(cleanup)),
    navigate: vi.fn(),
    sync,
    player: null
  } as unknown as App;
  return { app, cleanups, sync };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("matches screen lifecycle", () => {
  it("cria duas rodadas normais por padrão para a votação de categoria entrar em jogo", async () => {
    const files = (JSON.parse(readFileSync("public/packs/manifest.json", "utf-8")) as { files: string[] }).files;
    const packs = files.map((file) => JSON.parse(readFileSync(`public/packs/${file}`, "utf-8")) as QuestionPack);
    const catalog: Catalog = {
      valid: packs.map((pack) => ({ pack, sourceFile: pack.packId, validation: { ok: true, file: pack.packId, errors: [], warnings: [] } })),
      invalid: [], conflicts: []
    };
    const { app, cleanups } = makeApp(async () => catalog, async () => []);
    app.refreshCatalog = vi.fn(async () => catalog);
    app.player = { playerId: "jogador_1", displayName: "Ana" } as never;
    const root = document.createElement("main");

    await matchesScreen(root, app);

    expect(root.querySelectorAll(".round-builder-card")).toHaveLength(2);
    cleanups[0]?.();
  });

  it("does not subscribe or start polling if navigation happens while the catalog loads", async () => {
    const catalog = deferred<Catalog>();
    const interval = vi.fn(() => 1 as unknown as ReturnType<typeof setInterval>);
    vi.stubGlobal("setInterval", interval);
    const { app, cleanups, sync } = makeApp(() => catalog.promise, async () => []);
    const root = document.createElement("div");

    const screen = matchesScreen(root, app);
    const cleanupBeforeCatalog = cleanups[0];
    cleanupBeforeCatalog?.();
    catalog.resolve(emptyCatalog());
    await screen;

    expect(cleanupBeforeCatalog).toBeTypeOf("function");
    expect(sync.subscribeOpenMatches).not.toHaveBeenCalled();
    expect(sync.listOpenMatches).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
  });

  it("ignores a fallback list result that resolves after navigation", async () => {
    const list = deferred<MatchManifest[]>();
    const listStarted = deferred<void>();
    const interval = vi.fn(() => 1 as unknown as ReturnType<typeof setInterval>);
    vi.stubGlobal("setInterval", interval);
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), () => {
      listStarted.resolve();
      return list.promise;
    });
    const root = document.createElement("div");

    const screen = matchesScreen(root, app);
    await listStarted.promise;
    const cleanup = cleanups[0];
    cleanup?.();
    list.resolve([]);
    await screen;

    expect(cleanup).toBeTypeOf("function");
    expect(root.querySelector(".empty-state")).toBeNull();
    expect(interval).not.toHaveBeenCalled();
    expect(sync.subscribeOpenMatches).toHaveBeenCalledOnce();
  });

  it("does not toast or start polling when a fallback list fails after navigation", async () => {
    const list = deferred<MatchManifest[]>();
    const listStarted = deferred<void>();
    const interval = vi.fn(() => 1 as unknown as ReturnType<typeof setInterval>);
    vi.stubGlobal("setInterval", interval);
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), () => {
      listStarted.resolve();
      return list.promise;
    });
    const root = document.createElement("div");

    const screen = matchesScreen(root, app);
    await listStarted.promise;
    const cleanup = cleanups[0];
    cleanup?.();
    list.reject(new Error("Firestore unavailable"));
    await screen;

    expect(cleanup).toBeTypeOf("function");
    expect(document.querySelector(".toast")).toBeNull();
    expect(interval).not.toHaveBeenCalled();
    expect(sync.subscribeOpenMatches).toHaveBeenCalledOnce();
  });

  it("renders live matches without reads and unsubscribes on navigation", async () => {
    let publish!: (matches: MatchManifest[]) => void;
    const unsubscribe = vi.fn();
    const interval = vi.fn(() => 1 as unknown as ReturnType<typeof setInterval>);
    vi.stubGlobal("setInterval", interval);
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), async () => [],
      (listener) => { publish = listener; return unsubscribe; });
    const root = document.createElement("div");
    const screen = matchesScreen(root, app);
    await screen;

    publish([openManifest("Ao Vivo")]);
    expect(root.querySelector(".match-title")?.textContent).toBe("Ao Vivo");
    expect(sync.listOpenMatches).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();

    cleanups[0]();
    publish([openManifest("Tarde Demais")]);
    expect(root.querySelector(".match-title")?.textContent).toBe("Ao Vivo");
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("switches to polling after a transient live-listener error", async () => {
    let reportError!: (error: Error) => void;
    const unsubscribe = vi.fn();
    let intervalCallback!: () => void;
    const interval = vi.fn((callback: TimerHandler, delay?: number) => {
      if (typeof callback === "function") intervalCallback = callback as () => void;
      return 1 as unknown as ReturnType<typeof setInterval>;
    });
    vi.stubGlobal("setInterval", interval);
    const readStarted = deferred<void>();
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), async () => {
      readStarted.resolve();
      return [openManifest("Recuperada")];
    }, (_listener, onError) => {
      reportError = onError!;
      return unsubscribe;
    });
    const root = document.createElement("div");
    await matchesScreen(root, app);

    reportError(Object.assign(new Error("Rede instável"), { code: "unavailable" }));
    await readStarted.promise;
    await Promise.resolve();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 10000);
    expect(sync.listOpenMatches).toHaveBeenCalledOnce();
    expect(root.querySelector(".match-title")?.textContent).toBe("Recuperada");

    intervalCallback();
    expect(sync.listOpenMatches).toHaveBeenCalledTimes(2);
    reportError(Object.assign(new Error("Outra falha"), { code: "unavailable" }));
    expect(interval).toHaveBeenCalledOnce();
    expect(sync.listOpenMatches).toHaveBeenCalledTimes(2);
    cleanups[0]();
  });

  it.each([
    ["Spark quota", "resource-exhausted"],
    ["permissão negada", "permission-denied"]
  ])("does not poll after %s listener errors", async (_label, code) => {
    let reportError!: (error: Error) => void;
    const unsubscribe = vi.fn();
    const interval = vi.fn(() => 1 as unknown as ReturnType<typeof setInterval>);
    vi.stubGlobal("setInterval", interval);
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), async () => [],
      (_listener, onError) => { reportError = onError!; return unsubscribe; });
    const root = document.createElement("div");
    await matchesScreen(root, app);

    reportError(Object.assign(new Error("Limite do Firebase"), { code }));
    await Promise.resolve();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(sync.listOpenMatches).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
    expect(document.querySelector(".toast")?.textContent).toContain("Limite do Firebase");
    cleanups[0]();
  });

  it("shows a terminal quota read error after a transient listener warning", async () => {
    let reportError!: (error: Error) => void;
    const unsubscribe = vi.fn();
    const interval = vi.fn(() => 1 as unknown as ReturnType<typeof setInterval>);
    vi.stubGlobal("setInterval", interval);
    const quotaMessage = "A cota gratuita do Firebase Spark foi atingida.";
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), async () => {
      throw Object.assign(new Error(quotaMessage), { code: "resource-exhausted" });
    }, (_listener, onError) => { reportError = onError!; return unsubscribe; });
    const root = document.createElement("div");
    await matchesScreen(root, app);

    reportError(Object.assign(new Error("Rede instável"), { code: "unavailable" }));
    await Promise.resolve();
    await Promise.resolve();

    expect(sync.listOpenMatches).toHaveBeenCalledOnce();
    expect(document.querySelector(".toast")?.textContent).toContain(quotaMessage);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(interval).not.toHaveBeenCalled();
    cleanups[0]();
  });

  it("shows a terminal permission error after a transient listener warning", async () => {
    let reportError!: (error: Error) => void;
    const unsubscribe = vi.fn();
    const interval = vi.fn(() => 1 as unknown as ReturnType<typeof setInterval>);
    vi.stubGlobal("setInterval", interval);
    const permissionMessage = "O Firebase recusou esta operação.";
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), async () => {
      throw Object.assign(new Error(permissionMessage), { code: "permission-denied" });
    }, (_listener, onError) => { reportError = onError!; return unsubscribe; });
    const root = document.createElement("div");
    await matchesScreen(root, app);

    reportError(Object.assign(new Error("Rede instável"), { code: "unavailable" }));
    await Promise.resolve();
    await Promise.resolve();

    expect(sync.listOpenMatches).toHaveBeenCalledOnce();
    expect(document.querySelector(".toast")?.textContent).toContain(permissionMessage);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(interval).not.toHaveBeenCalled();
    cleanups[0]();
  });

  it("throttles repeated read-error toasts while polling", async () => {
    let reportError!: (error: Error) => void;
    let intervalCallback!: () => void;
    const interval = vi.fn((callback: TimerHandler) => {
      if (typeof callback === "function") intervalCallback = callback as () => void;
      return 1 as unknown as ReturnType<typeof setInterval>;
    });
    const timeout = vi.fn(() => 1 as unknown as ReturnType<typeof setTimeout>);
    vi.stubGlobal("setInterval", interval);
    vi.stubGlobal("setTimeout", timeout);
    const { app, cleanups, sync } = makeApp(async () => emptyCatalog(), async () => {
      throw new Error("read unavailable");
    }, (_listener, onError) => { reportError = onError!; return vi.fn(); });
    const root = document.createElement("div");
    await matchesScreen(root, app);

    reportError(Object.assign(new Error("listener unavailable"), { code: "unavailable" }));
    await Promise.resolve();
    await Promise.resolve();
    expect(sync.listOpenMatches).toHaveBeenCalledOnce();
    expect(interval).toHaveBeenCalledOnce();
    expect(timeout).toHaveBeenCalledOnce();

    intervalCallback();
    await Promise.resolve();
    await Promise.resolve();
    expect(sync.listOpenMatches).toHaveBeenCalledTimes(2);
    expect(timeout).toHaveBeenCalledOnce();
    cleanups[0]();
  });
});
