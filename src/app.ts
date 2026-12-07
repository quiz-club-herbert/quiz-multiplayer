import type { StorageDriver } from "./services/storage-driver.js";
import { LocalSimDriver } from "./services/local-sim-driver.js";
import type { FirebaseAuthService } from "./services/firebase-auth.js";
import { FirebaseAdminApiClient } from "./services/firebase-admin-api.js";
import { FirebaseLiveRoomClient } from "./services/live-room-client.js";
import { readFirebaseConfig } from "./services/firebase-config.js";
import { importQuestionPack } from "./services/question-pack-import.js";
import { seedBundledQuestionPacks } from "./services/question-pack-seed.js";
import { SyncManager } from "./services/sync-manager.js";
import type { CacheManager } from "./services/cache-manager.js";
import { getDb } from "./database/indexed-db.js";
import { Sfx } from "./audio/sfx.js";
import { ParticleSystem, type Quality } from "./animations/particles.js";
import type { PlayerFile } from "./types/index.js";
import { buildCatalog, type Catalog } from "./repositories/questions.js";
import { bindPlayerToUid, loadPlayer, savePlayer } from "./repositories/players.js";

export interface AppSettings {
  quality: Quality;
  reduceMotion: boolean;
  muted: boolean;
}

export interface App {
  driver: StorageDriver;
  auth: FirebaseAuthService | null;
  adminApi: FirebaseAdminApiClient | null;
  liveRoom: FirebaseLiveRoomClient | null;
  sync: SyncManager;
  cache: CacheManager;
  sfx: Sfx;
  particles: ParticleSystem;
  settings: AppSettings;
  player: PlayerFile | null;
  catalog: Catalog | null;
  storageWarning?: string;
  /** troca de tela: cada tela registra um render(root: HTMLElement) */
  navigate(render: (root: HTMLElement, app: App) => void | Promise<void>): Promise<void>;
  /** Registra recursos da tela atual para liberar ao navegar para outra tela. */
  registerScreenCleanup(cleanup: () => void): void;
  setPlayer(p: PlayerFile | null): Promise<void>;
  bindPlayerToAuthenticatedUser(): Promise<void>;
  importQuestionPack(fileName: string, content: string): Promise<void>;
  ensureBundledQuestionPacks(): Promise<void>;
  refreshCatalog(): Promise<Catalog>;
  mode: "firebase" | "local-sim";
}

const SETTINGS_KEY = "quiz:settings";

async function loadSettings(): Promise<AppSettings> {
  const defaults: AppSettings = { quality: "ultra", reduceMotion: false, muted: false };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return defaults;
}

async function saveSettings(s: AppSettings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

async function loadBundledQuestionPacks(): Promise<{ path: string; content: string }[]> {
  const manifestResponse = await fetch("./packs/manifest.json");
  if (!manifestResponse.ok) throw new Error("Não foi possível carregar o manifesto dos pacotes de exemplo.");
  const raw: unknown = await manifestResponse.json();
  const files = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as { files?: unknown }).files
    : null;
  if (!Array.isArray(files) || !files.every((file) =>
    typeof file === "string" && file.toLowerCase().endsWith(".json") &&
    !file.includes("/") && !file.includes("\\")
  )) {
    throw new Error("O manifesto dos pacotes de exemplo é inválido.");
  }
  return Promise.all(files.map(async (file) => {
    const response = await fetch(`./packs/${file}`);
    if (!response.ok) throw new Error(`Não foi possível carregar o pacote de exemplo ${file}.`);
    return { path: `perguntas/${file}`, content: await response.text() };
  }));
}

export async function createApp(canvas: HTMLCanvasElement): Promise<App> {
  const cache = await getDb();
  const sfx = new Sfx();
  const particles = new ParticleSystem(canvas);
  const settings = await loadSettings();
  sfx.muted = settings.muted;

  const configResult = readFirebaseConfig(import.meta.env);

  let driver: StorageDriver;
  let auth: FirebaseAuthService | null = null;
  let adminApi: FirebaseAdminApiClient | null = null;
  let liveRoom: FirebaseLiveRoomClient | null = null;
  let mode: "firebase" | "local-sim";

  if (configResult.status === "ready") {
    const [firebaseAppSdk, firebaseAuth, firestoreSdk, firebaseStorage] = await Promise.all([
      import("firebase/app"),
      import("./services/firebase-auth.js"),
      import("firebase/firestore"),
      import("./services/firebase-storage.js")
    ]);
    const firebaseApp = firebaseAppSdk.getApps().some((app) => app.name === "[DEFAULT]")
      ? firebaseAppSdk.getApp()
      : firebaseAppSdk.initializeApp(configResult.config);
    auth = firebaseAuth.createFirebaseAuth(firebaseApp, configResult.config.adminEmail);
    if (configResult.config.adminApiUrl) {
      adminApi = new FirebaseAdminApiClient(
        configResult.config.adminApiUrl,
        () => auth!.getIdToken()
      );
      liveRoom = new FirebaseLiveRoomClient(
        configResult.config.adminApiUrl,
        () => auth!.getIdToken()
      );
    }
    driver = new firebaseStorage.FirebaseStorageDriver(
      firebaseStorage.createFirestoreGateway(firestoreSdk.getFirestore(firebaseApp))
    );
    await auth.ready;
    mode = "firebase";
  } else {
    // Modo de demonstração: pacotes de exemplo vindos do build.
    const sim = new LocalSimDriver();
    try {
      await seedBundledQuestionPacks(sim, await loadBundledQuestionPacks());
    } catch { /* sem packs de demonstração */ }
    driver = sim;
    mode = "local-sim";
  }

  const sync = new SyncManager(driver, liveRoom ?? undefined);
  const player = await loadPlayer(cache);
  const screenCleanups = new Set<() => void>();
  let bundledSeedPromise: Promise<void> | null = null;

  const app: App = {
    driver, auth, adminApi, liveRoom, sync, cache, sfx, particles, settings, player,
    catalog: null, mode,
    storageWarning: configResult.status === "partial" ? configResult.warning : undefined,
    async navigate(render) {
      for (const cleanup of screenCleanups) {
        try { cleanup(); } catch { /* a mudança de tela segue mesmo se uma limpeza falhar */ }
      }
      screenCleanups.clear();
      const root = document.getElementById("app")!;
      root.replaceChildren();
      const screen = document.createElement("div");
      screen.className = "screen";
      root.append(screen);
      await render(screen, app);
      window.scrollTo({ top: 0 });
    },
    registerScreenCleanup(cleanup) {
      screenCleanups.add(cleanup);
    },
    async setPlayer(p) {
      const current = mode === "firebase" ? auth?.currentUser : null;
      const bound = p && current ? bindPlayerToUid(p, current.uid) : p;
      app.player = bound;
      if (bound) await savePlayer(cache, bound);
    },
    async bindPlayerToAuthenticatedUser() {
      const current = mode === "firebase" ? auth?.currentUser : null;
      if (!current || !app.player) return;
      await app.setPlayer(bindPlayerToUid(app.player, current.uid));
    },
    async importQuestionPack(fileName, content) {
      await importQuestionPack(driver, fileName, content);
      app.catalog = await buildCatalog(driver);
    },
    async ensureBundledQuestionPacks() {
      if (mode !== "firebase" || !auth?.currentUser) return;
      if (!bundledSeedPromise) {
        bundledSeedPromise = (async () => {
          const packs = await loadBundledQuestionPacks();
          await seedBundledQuestionPacks(driver, packs);
          app.catalog = await buildCatalog(driver);
        })().catch((error: unknown) => {
          bundledSeedPromise = null;
          throw error;
        });
      }
      await bundledSeedPromise;
    },
    async refreshCatalog() {
      app.catalog = await buildCatalog(driver);
      return app.catalog;
    }
  };

  particles.quality = settings.quality;
  particles.enabled = !settings.reduceMotion &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (particles.enabled) particles.startAmbient();
  return app;
}

export async function persistSettings(app: App) {
  await saveSettings(app.settings);
  app.sfx.muted = app.settings.muted;
  const reduceMotion = app.settings.reduceMotion ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.body.classList.toggle("reduce-motion", reduceMotion);
  app.particles.enabled = !reduceMotion;
  if (reduceMotion) app.particles.stop();
  else app.particles.startAmbient();
}
