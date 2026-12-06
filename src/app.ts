import type { StorageDriver } from "./services/storage-driver.js";
import { LocalSimDriver } from "./services/local-sim-driver.js";
import { GoogleDriveDriver } from "./services/google-drive.js";
import { GoogleAuthService } from "./services/google-auth.js";
import { SyncManager } from "./services/sync-manager.js";
import type { CacheManager } from "./services/cache-manager.js";
import { getDb } from "./database/indexed-db.js";
import { Sfx } from "./audio/sfx.js";
import { ParticleSystem, type Quality } from "./animations/particles.js";
import type { PlayerFile } from "./types/index.js";
import { buildCatalog, type Catalog } from "./repositories/questions.js";
import { loadPlayer } from "./repositories/players.js";

export interface AppSettings {
  quality: Quality;
  reduceMotion: boolean;
  muted: boolean;
}

export interface App {
  driver: StorageDriver;
  auth: GoogleAuthService | null;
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
  setPlayer(p: PlayerFile | null): Promise<void>;
  refreshCatalog(): Promise<Catalog>;
  mode: "google-drive" | "local-sim";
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

export async function createApp(canvas: HTMLCanvasElement): Promise<App> {
  const cache = await getDb();
  const sfx = new Sfx();
  const particles = new ParticleSystem(canvas);
  const settings = await loadSettings();
  sfx.muted = settings.muted;

  const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? null;
  const rootFolderId = (import.meta.env.VITE_DRIVE_ROOT_FOLDER_ID as string | undefined) ?? "";

  let driver: StorageDriver;
  let auth: GoogleAuthService | null = null;
  let mode: "google-drive" | "local-sim";

  if (clientId && rootFolderId) {
    auth = new GoogleAuthService({ clientId, scopes: ["https://www.googleapis.com/auth/drive.file"] });
    driver = new GoogleDriveDriver(() => auth!.accessToken, rootFolderId);
    mode = "google-drive";
  } else {
    // Modo local/simulação: pacotes de demonstração vindos do build.
    const sim = new LocalSimDriver();
    try {
      const manifest = await (await fetch("./packs/manifest.json")).json() as { files: string[] };
      const packs = await Promise.all(
        manifest.files.map(async (f) => ({
          path: `perguntas/${f}`,
          content: await (await fetch(`./packs/${f}`)).text()
        }))
      );
      await sim.seedDemoPacks(packs);
    } catch { /* sem packs de demonstração */ }
    driver = sim;
    mode = "local-sim";
  }

  const sync = new SyncManager(driver);
  const player = await loadPlayer(cache);

  const app: App = {
    driver, auth, sync, cache, sfx, particles, settings, player,
    catalog: null, mode,
    async navigate(render) {
      const root = document.getElementById("app")!;
      root.replaceChildren();
      const screen = document.createElement("div");
      screen.className = "screen";
      root.append(screen);
      await render(screen, app);
      window.scrollTo({ top: 0 });
    },
    async setPlayer(p) {
      app.player = p;
      const { savePlayer } = await import("./repositories/players.js");
      if (p) await savePlayer(cache, p);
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
  if (app.settings.reduceMotion ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    document.body.classList.add("reduce-motion");
    app.particles.stop();
  }
}
