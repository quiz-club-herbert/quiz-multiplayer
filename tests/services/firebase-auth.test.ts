import { describe, expect, it, vi } from "vitest";
import {
  FirebaseAuthService,
  type FirebaseAuthAdapter,
  type FirebaseUserInfo
} from "../../src/services/firebase-auth.js";

class FakeAuthAdapter implements FirebaseAuthAdapter {
  user: FirebaseUserInfo | null = null;
  stateListener?: (user: FirebaseUserInfo | null) => void;
  signInWithGoogle = vi.fn(async () => { this.stateListener?.(this.user); });
  signOut = vi.fn(async () => { this.user = null; this.stateListener?.(null); });

  onAuthStateChanged(listener: (user: FirebaseUserInfo | null) => void) {
    this.stateListener = listener;
    queueMicrotask(() => listener(this.user));
    return () => { this.stateListener = undefined; };
  }
}

describe("FirebaseAuthService", () => {
  it("resolves readiness after the initial auth state and exposes the user", async () => {
    const adapter = new FakeAuthAdapter();
    adapter.user = { uid: "u1", email: "quiz@example.com", displayName: "Quiz", photoURL: null };
    const auth = new FirebaseAuthService(adapter);

    await auth.ready;
    expect(auth.currentUser).toEqual(adapter.user);
    expect(auth.isConfigured).toBe(true);
  });

  it("delegates Google sign-in, publishes state changes, and signs out", async () => {
    const adapter = new FakeAuthAdapter();
    const auth = new FirebaseAuthService(adapter);
    const changed = vi.fn();
    auth.onAuthStateChanged(changed);
    await auth.ready;
    changed.mockClear();

    adapter.user = { uid: "u1", email: null, displayName: "Quiz", photoURL: null };
    await auth.signIn();
    expect(adapter.signInWithGoogle).toHaveBeenCalledOnce();
    expect(auth.currentUser?.uid).toBe("u1");
    expect(changed).toHaveBeenLastCalledWith(adapter.user);

    await auth.signOut();
    expect(adapter.signOut).toHaveBeenCalledOnce();
    expect(auth.currentUser).toBeNull();
    expect(changed).toHaveBeenLastCalledWith(null);
  });

  it("waits for the authenticated user after a popup sign-in", async () => {
    const adapter = new FakeAuthAdapter();
    const auth = new FirebaseAuthService(adapter);
    await auth.ready;
    const user = { uid: "u3", email: "quiz@example.com", displayName: "Quiz", photoURL: null };
    const signedIn = auth.waitForUser();

    adapter.user = user;
    adapter.stateListener?.(user);

    await expect(signedIn).resolves.toEqual(user);
  });

  it("removes state listeners when unsubscribed", async () => {
    const auth = new FirebaseAuthService(new FakeAuthAdapter());
    const changed = vi.fn();
    const unsubscribe = auth.onAuthStateChanged(changed);
    await auth.ready;
    changed.mockClear();
    unsubscribe();

    expect(changed).not.toHaveBeenCalled();
  });

  it("delivers the resolved state to listeners added after initialization", async () => {
    const adapter = new FakeAuthAdapter();
    adapter.user = { uid: "u2", email: null, displayName: null, photoURL: null };
    const auth = new FirebaseAuthService(adapter);
    await auth.ready;
    const changed = vi.fn();
    auth.onAuthStateChanged(changed);
    await Promise.resolve();

    expect(changed).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledWith(adapter.user);
  });
});
