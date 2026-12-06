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
import { loadPlayer, savePlayer } from "./repositories/players.js";
import { validateQuestionPackText } from "./services/file-validator.js";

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
  drivePickerConfig: { apiKey: string; projectNumber: string } | null;
  driveRootFolderId: string | null;
  /** troca de tela: cada tela registra um render(root: HTMLElement) */
  navigate(render: (root: HTMLElement, app: App) => void | Promise<void>): Promise<void>;
  /** Registra recursos da tela atual para liberar ao navegar para outra tela. */
  registerScreenCleanup(cleanup: () => void): void;
  setPlayer(p: PlayerFile | null): Promise<void>;
  setDriveRootFolder(folderId: string): void;
  importDriveQuestionPack(fileId: string, fileName: string): Promise<void>;
  refreshCatalog(): Promise<Catalog>;
  mode: "google-drive" | "local-sim";
}

const SETTINGS_KEY = "quiz:settings";
const DRIVE_ROOT_KEY = "quiz:drive-root-folder-id";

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
  const apiKey = (import.meta.env.VITE_GOOGLE_API_KEY as string | undefined) ?? null;
  const projectNumber = (import.meta.env.VITE_GOOGLE_PROJECT_NUMBER as string | undefined) ?? null;
  const storedDriveRootId = localStorage.getItem(DRIVE_ROOT_KEY);
  const googleConfigIsPartial = [clientId, apiKey, projectNumber].some(Boolean) &&
    !(clientId && apiKey && projectNumber);

  let driver: StorageDriver;
  let auth: GoogleAuthService | null = null;
  let mode: "google-drive" | "local-sim";

  if (clientId && apiKey && projectNumber) {
    auth = new GoogleAuthService({ clientId, scopes: ["https://www.googleapis.com/auth/drive.file"] });
    driver = new GoogleDriveDriver(() => auth!.accessToken, storedDriveRootId ?? "");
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
  const screenCleanups = new Set<() => void>();

  const app: App = {
    driver, auth, sync, cache, sfx, particles, settings, player,
    catalog: null, mode,
    drivePickerConfig: mode === "google-drive" ? { apiKey: apiKey!, projectNumber: projectNumber! } : null,
    driveRootFolderId: mode === "google-drive" ? storedDriveRootId : null,
    storageWarning: googleConfigIsPartial
      ? "Configuração Google incompleta. Preenche o Client ID, a chave da API e o número do projeto para ligar o Drive."
      : undefined,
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
      app.player = p;
      if (p) await savePlayer(cache, p);
    },
    setDriveRootFolder(folderId) {
      if (driver.kind !== "google-drive" || !driver.setRootFolderId) {
        throw new Error("O Google Drive não está configurado.");
      }
      driver.setRootFolderId(folderId);
      app.driveRootFolderId = driver.rootFolderId ?? null;
      if (app.driveRootFolderId) localStorage.setItem(DRIVE_ROOT_KEY, app.driveRootFolderId);
    },
    async importDriveQuestionPack(fileId, fileName) {
      if (!(driver instanceof GoogleDriveDriver)) {
        throw new Error("Liga o Google Drive antes de importar um pacote.");
      }
      if (!fileName.toLowerCase().endsWith(".json")) {
        throw new Error("O ficheiro selecionado precisa terminar em .json.");
      }
      const content = await driver.readSelectedFile(fileId);
      const validation = validateQuestionPackText(fileName, content);
      if (!validation.ok) {
        throw new Error(validation.errors.slice(0, 3).join(" · "));
      }
      const safeName = fileName.replaceAll("/", "_").replaceAll("\\", "_").trim();
      if (!safeName || safeName.toLowerCase() === "manifest.json") {
        throw new Error("Esse nome não pode ser usado como pacote de perguntas.");
      }
      const catalog = await buildCatalog(driver);
      if (catalog.valid.some((entry) => entry.pack.packId === validation.packId)) {
        throw new Error("Já existe um pacote com este packId no catálogo.");
      }
      if ((await driver.readFile("perguntas/" + safeName)) !== null) {
        throw new Error("Já existe um ficheiro com esse nome no catálogo.");
      }
      await driver.writeFile("perguntas/" + safeName, content);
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
