import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User
} from "firebase/auth";
import type { FirebaseApp } from "firebase/app";

export interface FirebaseUserInfo {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

export interface FirebaseAuthAdapter {
  onAuthStateChanged(listener: (user: FirebaseUserInfo | null) => void): () => void;
  signInWithGoogle(): Promise<void>;
  signOut(): Promise<void>;
}

function userInfo(user: User | null): FirebaseUserInfo | null {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    photoURL: user.photoURL
  };
}

/** Creates the production adapter using Google OAuth via Firebase Authentication. */
export function createFirebaseAuth(app: FirebaseApp): FirebaseAuthService {
  const auth = getAuth(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return new FirebaseAuthService({
    onAuthStateChanged(listener) {
      return onAuthStateChanged(auth, (user) => listener(userInfo(user)));
    },
    async signInWithGoogle() { await signInWithPopup(auth, provider); },
    async signOut() { await signOut(auth); }
  });
}

/** Maintains the first resolved auth state and exposes a small app-facing API. */
export class FirebaseAuthService {
  readonly isConfigured = true;
  readonly ready: Promise<void>;
  private userValue: FirebaseUserInfo | null = null;
  private initialized = false;
  private listeners = new Set<(user: FirebaseUserInfo | null) => void>();

  constructor(private readonly adapter: FirebaseAuthAdapter) {
    let resolveReady!: () => void;
    this.ready = new Promise((resolve) => { resolveReady = resolve; });
    this.adapter.onAuthStateChanged((user) => {
      this.userValue = user;
      this.initialized = true;
      resolveReady();
      for (const listener of this.listeners) listener(user);
    });
  }

  get currentUser(): FirebaseUserInfo | null { return this.userValue; }
  get user(): FirebaseUserInfo | null { return this.userValue; }

  /** Resolves on the next signed-in state, including the update after popup login. */
  waitForUser(): Promise<FirebaseUserInfo> {
    if (this.userValue) return Promise.resolve(this.userValue);
    return new Promise((resolve) => {
      const unsubscribe = this.onAuthStateChanged((user) => {
        if (!user) return;
        unsubscribe();
        resolve(user);
      });
    });
  }

  async signIn(): Promise<void> {
    await this.adapter.signInWithGoogle();
  }

  async signOut(): Promise<void> {
    await this.adapter.signOut();
  }

  onAuthStateChanged(listener: (user: FirebaseUserInfo | null) => void): () => void {
    this.listeners.add(listener);
    if (this.initialized) {
      queueMicrotask(() => {
        if (this.listeners.has(listener)) listener(this.userValue);
      });
    }
    return () => { this.listeners.delete(listener); };
  }
}
