import "server-only";
import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type Auth, type DecodedIdToken } from "firebase-admin/auth";
import { getEnv } from "@/server/config/env";
import {
  IdentityError,
  type IdentityProvider,
  type ProviderUserRecord,
  type VerifiedIdentity,
} from "./identity-provider";

const APP_NAME = "fluxpay-admin";

function getAdminApp(): App {
  const existing = getApps().find((a) => a.name === APP_NAME);
  if (existing) return existing;

  const env = getEnv();
  if (env.FIREBASE_AUTH_EMULATOR_HOST) {
    // firebase-admin reads FIREBASE_AUTH_EMULATOR_HOST from process.env and
    // accepts the emulator's unsigned tokens. Never allowed in production (env.ts).
    process.env.FIREBASE_AUTH_EMULATOR_HOST = env.FIREBASE_AUTH_EMULATOR_HOST;
    return initializeApp({ projectId: env.FIREBASE_PROJECT_ID ?? "demo-fluxpay" }, APP_NAME);
  }

  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    throw new IdentityError("NOT_CONFIGURED", "Firebase Admin credentials are not configured");
  }
  return initializeApp(
    {
      credential: cert({
        projectId: env.FIREBASE_PROJECT_ID,
        clientEmail: env.FIREBASE_CLIENT_EMAIL,
        // Env files store the PEM with literal "\n" sequences.
        privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
      }),
      projectId: env.FIREBASE_PROJECT_ID,
    },
    APP_NAME,
  );
}

function auth(): Auth {
  return getAuth(getAdminApp());
}

function toIdentity(t: DecodedIdToken): VerifiedIdentity {
  return {
    uid: t.uid,
    email: t.email,
    emailVerified: t.email_verified === true,
    name: typeof t.name === "string" ? t.name : undefined,
    picture: t.picture,
    phoneNumber: t.phone_number,
    signInProvider: t.firebase?.sign_in_provider,
    authTime: t.auth_time,
  };
}

/** Translate firebase-admin errors without leaking their (sometimes verbose) messages. */
function mapError(err: unknown): IdentityError {
  if (err instanceof IdentityError) return err;
  const code = (err as { code?: string } | null)?.code ?? "";
  if (/expired/.test(code)) return new IdentityError("EXPIRED", "Session expired");
  if (/revoked/.test(code)) return new IdentityError("REVOKED", "Session revoked");
  if (/user-disabled/.test(code)) return new IdentityError("DISABLED", "Account disabled");
  if (/user-not-found|argument-error|invalid|decode|claim|signature/.test(code)) {
    return new IdentityError("INVALID", "Invalid credentials");
  }
  return new IdentityError("UNAVAILABLE", "Authentication service unavailable");
}

export const firebaseIdentityProvider: IdentityProvider = {
  async verifyIdToken(idToken, opts) {
    try {
      return toIdentity(await auth().verifyIdToken(idToken, opts?.checkRevoked ?? false));
    } catch (err) {
      throw mapError(err);
    }
  },

  async createSessionCookie(idToken, expiresInMs) {
    try {
      return await auth().createSessionCookie(idToken, { expiresIn: expiresInMs });
    } catch (err) {
      throw mapError(err);
    }
  },

  async verifySessionCookie(cookie, opts) {
    try {
      return toIdentity(await auth().verifySessionCookie(cookie, opts?.checkRevoked ?? false));
    } catch (err) {
      throw mapError(err);
    }
  },

  async getUser(uid): Promise<ProviderUserRecord> {
    try {
      const u = await auth().getUser(uid);
      return {
        uid: u.uid,
        email: u.email,
        emailVerified: u.emailVerified,
        disabled: u.disabled,
        displayName: u.displayName,
        phoneNumber: u.phoneNumber,
      };
    } catch (err) {
      throw mapError(err);
    }
  },

  async revokeRefreshTokens(uid) {
    try {
      await auth().revokeRefreshTokens(uid);
    } catch (err) {
      throw mapError(err);
    }
  },
};
