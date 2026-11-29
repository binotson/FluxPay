/**
 * Customer-friendly messages for Firebase Auth client errors.
 * Sign-in failures are deliberately generic, so they do not reveal whether an
 * email address has an account.
 */
const MESSAGES: Record<string, string> = {
  "auth/invalid-credential": "Incorrect email or password.",
  "auth/wrong-password": "Incorrect email or password.",
  "auth/user-not-found": "Incorrect email or password.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/user-disabled": "This account has been disabled. Please contact support.",
  "auth/email-already-in-use": "An account with this email already exists. Try signing in instead.",
  "auth/weak-password": "Choose a stronger password.",
  "auth/password-does-not-meet-requirements": "Choose a stronger password.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/network-request-failed": "Network error. Check your connection and try again.",
  "auth/popup-closed-by-user": "The Google sign-in window was closed before finishing.",
  "auth/cancelled-popup-request": "The Google sign-in window was closed before finishing.",
  "auth/popup-blocked": "Your browser blocked the Google sign-in window. Allow pop-ups and try again.",
  "auth/account-exists-with-different-credential":
    "This email is registered with a different sign-in method. Use that method instead.",
  "auth/requires-recent-login": "Please sign in again to continue.",
};

export function firebaseErrorMessage(err: unknown): string {
  const code = (err as { code?: string } | null)?.code;
  if (code && MESSAGES[code]) return MESSAGES[code];
  if (err instanceof Error && err.name === "ApiClientError") return err.message;
  if (err instanceof Error && /not configured/.test(err.message)) return err.message;
  return "Something went wrong. Please try again.";
}
