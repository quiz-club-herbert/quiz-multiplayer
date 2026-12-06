/**
 * Autenticacao Google (secao 14 do plano). Usa Google Identity Services (GIS)
 * no navegador quando VITE_GOOGLE_CLIENT_ID estiver configurado; sem ele, o
 * app roda em modo local/simulado (somente desenvolvimento e demonstracao).
 */
export interface AuthConfig {
  clientId: string | null;
  scopes: string[];
}

export const DEFAULT_SCOPES = ["https://www.googleapis.com/auth/drive.file"];

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; error?: string }) => void;
            error_callback?: (e: unknown) => void;
          }): TokenClient;
          revoke(token: string, cb?: () => void): void;
        };
      };
    };
  }
}

export class GoogleAuthService {
  private accessTokenValue: string | null = null;

  constructor(private config: AuthConfig) {}

  get isConfigured(): boolean { return !!this.config.clientId; }

  private loadGis(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (window.google?.accounts?.oauth2) return resolve();
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Falha ao carregar Google Identity Services"));
      document.head.appendChild(script);
    });
  }

  async signIn(): Promise<string> {
    if (!this.isConfigured) {
      throw new Error("Google OAuth nao configurado (defina VITE_GOOGLE_CLIENT_ID).");
    }
    await this.loadGis();
    return new Promise((resolve, reject) => {
      const client = window.google!.accounts.oauth2.initTokenClient({
        client_id: this.config.clientId!,
        scope: this.config.scopes.join(" "),
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            reject(new Error(resp.error ?? "Sem access_token"));
            return;
          }
          this.accessTokenValue = resp.access_token;
          resolve(this.accessTokenValue);
        }
      });
      client.requestAccessToken();
    });
  }

  signOut(): void {
    if (this.accessTokenValue && window.google?.accounts?.oauth2) {
      window.google.accounts.oauth2.revoke(this.accessTokenValue);
    }
    this.accessTokenValue = null;
  }

  get accessToken(): string | null { return this.accessTokenValue; }
}
