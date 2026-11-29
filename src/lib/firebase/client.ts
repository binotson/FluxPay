"use client";

import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import {
  browserPopupRedirectResolver,
  connectAuthEmulator,
  inMemoryPersistence,
  initializeAuth,
  type Auth,
} from "firebase/auth";

/**
 * Browser Firebase client. Public config only (NEXT_PUBLIC_*), never secrets.
 *
 * Persistence is in-memory: the HttpOnly server session cookie is the source
 * of truth, so no Firebase credentials are stored in localStorage/IndexedDB
 * where injected scripts could read them.
 */

// Literal process.env.NEXT_PUBLIC_* references so Next.js inlines them at build time.
const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
};
const emulatorHost = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST;

export function isFirebaseConfigured(): boolean {
  return Boolean(config.apiKey && config.authDomain && config.projectId);
}

let authInstance: Auth | undefined;

export function getFirebaseAuth(): Auth {
  if (authInstance) return authInstance;
  if (!isFirebaseConfigured()) {
    throw new Error("Sign-in is not configured. Set the NEXT_PUBLIC_FIREBASE_* variables.");
  }
  const app: FirebaseApp = getApps().length ? getApp() : initializeApp(config);
  authInstance = initializeAuth(app, {
    persistence: inMemoryPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  if (emulatorHost) {
    connectAuthEmulator(authInstance, `http://${emulatorHost}`, { disableWarnings: true });
  }
  return authInstance;
}
