"use client";

import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
  type User,
} from "firebase/auth";
import { api } from "@/lib/api/client";
import { getFirebaseAuth } from "@/lib/firebase/client";
import type { Profile } from "./types";

/**
 * Client-side auth actions. Firebase handles credentials; the FluxPay server
 * then verifies the ID token and issues its own HttpOnly session cookie.
 */

export interface SessionResult {
  profile: Profile;
  created: boolean;
  referralApplied: boolean;
}

function continueUrl(path: string): string {
  return `${window.location.origin}${path}`;
}

async function establishSession(user: User, referralCode?: string): Promise<SessionResult> {
  const idToken = await user.getIdToken(true);
  return api<SessionResult>("/auth/session", {
    method: "POST",
    body: { idToken, ...(referralCode ? { referralCode } : {}) },
  });
}

export async function signInWithEmail(email: string, password: string) {
  const cred = await signInWithEmailAndPassword(getFirebaseAuth(), email.trim(), password);
  return establishSession(cred.user);
}

export async function registerWithEmail(input: {
  displayName: string;
  email: string;
  password: string;
  referralCode?: string;
}) {
  const cred = await createUserWithEmailAndPassword(getFirebaseAuth(), input.email.trim(), input.password);
  await updateProfile(cred.user, { displayName: input.displayName.trim() });
  await sendEmailVerification(cred.user, { url: continueUrl("/verify-email") });
  return establishSession(cred.user, input.referralCode);
}

export async function signInWithGoogle(referralCode?: string) {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const cred = await signInWithPopup(getFirebaseAuth(), provider);
  return establishSession(cred.user, referralCode);
}

export async function requestPasswordReset(email: string) {
  await sendPasswordResetEmail(getFirebaseAuth(), email.trim(), { url: continueUrl("/login") });
}

/** Returns false if the user must sign in again before a new email can be sent. */
export async function resendVerificationEmail(): Promise<boolean> {
  const user = getFirebaseAuth().currentUser;
  if (!user) return false;
  await sendEmailVerification(user, { url: continueUrl("/verify-email") });
  return true;
}

export async function refreshVerificationStatus(): Promise<Profile> {
  return api<Profile>("/me/email-verification", { method: "POST" });
}

export async function signOut(opts: { allDevices?: boolean } = {}) {
  try {
    await api("/auth/session", { method: "DELETE", body: opts.allDevices ? { allDevices: true } : {} });
  } finally {
    await firebaseSignOut(getFirebaseAuth()).catch(() => undefined);
  }
}
