import {
  EmailAuthProvider,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  type User
} from "firebase/auth";
import type { FirebaseApp } from "firebase/app";
import { doc, getDoc, getFirestore } from "firebase/firestore";
import { isAdminEmail, normalizeUsername, usernameToAuthEmail } from "./quiz-user-credentials.js";

export interface FirebaseUserInfo {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  isAdmin: boolean;
}

export interface FirebaseAuthAdapter {
  onAuthStateChanged(listener: (user: FirebaseUserInfo | null) => void): () => void;
  signInWithGoogle(): Promise<void>;
  signInWithUsername(username: string, password: string): Promise<void>;
  changeOwnPassword(currentPassword: string, newPassword: string): Promise<void>;
  isCurrentUserAllowed(): Promise<boolean>;
  getIdToken(): Promise<string>;
  signOut(): Promise<void>;
}

function userInfo(user: User | null, adminEmail: string): FirebaseUserInfo | null {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    photoURL: user.photoURL,
    isAdmin: user.emailVerified && isAdminEmail(user.email, adminEmail)
  };
}

/** Creates the production adapter for invited password users and the single Google admin. */
export function createFirebaseAuth(app: FirebaseApp, adminEmail: string): FirebaseAuthService {
  const auth = getAuth(app);
  const firestore = getFirestore(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return new FirebaseAuthService({
    onAuthStateChanged(listener) {
      return onAuthStateChanged(auth, (user) => listener(userInfo(user, adminEmail)));
    },
    async signInWithGoogle() { await signInWithPopup(auth, provider); },
    async signInWithUsername(username, password) {
      await signInWithEmailAndPassword(auth, usernameToAuthEmail(username), password);
    },
    async changeOwnPassword(currentPassword, newPassword) {
      const user = auth.currentUser;
      if (!user?.email?.endsWith("@members.quiz-club.invalid")) {
        throw new Error("Só uma conta de jogador pode alterar a senha neste ecrã.");
      }
      if (newPassword.length < 10 || newPassword.length > 128) {
        throw new Error("A nova senha precisa de 10 a 128 caracteres.");
      }
      if (newPassword === currentPassword) throw new Error("Escolhe uma senha diferente da atual.");
      const credential = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, credential);
      await updatePassword(user, newPassword);
    },
    async isCurrentUserAllowed() {
      const user = auth.currentUser;
      if (!user) return false;
      if (user.emailVerified && isAdminEmail(user.email, adminEmail)) return true;
      try {
        const member = await getDoc(doc(firestore, "members", user.uid));
        return member.exists() && member.data().active === true;
      } catch {
        return false;
      }
    },
    async getIdToken() {
      if (!auth.currentUser) throw new Error("Entra novamente para continuar.");
      return auth.currentUser.getIdToken();
    },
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
  get isAdmin(): boolean { return this.userValue?.isAdmin === true; }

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

  async signInWithUsername(username: string, password: string): Promise<void> {
    await this.adapter.signInWithUsername(normalizeUsername(username), password);
  }

  async changeOwnPassword(currentPassword: string, newPassword: string): Promise<void> {
    if (newPassword.length < 10 || newPassword.length > 128) {
      throw new Error("A nova senha precisa de 10 a 128 caracteres.");
    }
    await this.adapter.changeOwnPassword(currentPassword, newPassword);
  }

  async isCurrentUserAllowed(): Promise<boolean> {
    if (!this.userValue) return false;
    if (this.userValue.isAdmin) return true;
    return this.adapter.isCurrentUserAllowed();
  }

  async getIdToken(): Promise<string> {
    return this.adapter.getIdToken();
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
