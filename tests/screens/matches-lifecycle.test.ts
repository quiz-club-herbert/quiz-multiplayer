// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../src/app.js";
import type { Catalog } from "../../src/repositories/questions.js";
import type { MatchManifest } from "../../src/types/index.js";
import { matchesScreen } from "../../src/screens/matches.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function emptyCatalog(): Catalog {
  return { valid: [], invalid: [], conflicts: [] };
}

function makeApp(
  refreshCatalog: () => Promise<Catalog>,
  listOpenMatches: () => Promise<MatchManifest[]>
) {
  const cleanups: Array<() => void> = [];
  const sync = {
    listOpenMatches: vi.fn(listOpenMatches),
    subscribeOpenMatches: vi.fn(() => null),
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
});
