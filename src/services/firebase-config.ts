export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  adminEmail: string;
  adminApiUrl: string | null;
}

export type FirebaseConfigResult =
  | { status: "ready"; config: FirebaseWebConfig }
  | { status: "partial"; config: null; warning: string }
  | { status: "absent"; config: null };

const CONFIG_KEYS = [
  ["VITE_FIREBASE_API_KEY", "apiKey"],
  ["VITE_FIREBASE_AUTH_DOMAIN", "authDomain"],
  ["VITE_FIREBASE_PROJECT_ID", "projectId"],
  ["VITE_FIREBASE_APP_ID", "appId"]
] as const;

/** Reads only the public Firebase web-app values needed by the browser SDK. */
export function readFirebaseConfig(
  env: Readonly<Record<string, string | undefined>>
): FirebaseConfigResult {
  const values = Object.fromEntries(CONFIG_KEYS.map(([key]) => [key, env[key]?.trim() ?? ""]));
  const present = CONFIG_KEYS.filter(([key]) => values[key]);

  if (present.length === 0) return { status: "absent", config: null };

  const missing = CONFIG_KEYS.filter(([key]) => !values[key]).map(([key]) => key);
  if (missing.length > 0) {
    return {
      status: "partial",
      config: null,
      warning: `Configuração Firebase incompleta. Preenche ${missing.join(", ")} para ativar a sincronização partilhada; a aplicação continua em modo de demonstração.`
    };
  }

  return {
    status: "ready",
    config: {
      apiKey: values.VITE_FIREBASE_API_KEY,
      authDomain: values.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: values.VITE_FIREBASE_PROJECT_ID,
      appId: values.VITE_FIREBASE_APP_ID,
      adminEmail: env.VITE_QUIZ_ADMIN_EMAIL?.trim().toLowerCase() || "qquizherbert@gmail.com",
      adminApiUrl: env.VITE_FIREBASE_ADMIN_API_URL?.trim().replace(/\/+$/, "") || null
    }
  };
}
