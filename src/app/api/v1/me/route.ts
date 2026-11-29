import { profilePatchSchema } from "@/lib/validation/account";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { getProfile, updateProfile } from "@/server/services/users/user-service";

/** GET /api/v1/me — the signed-in user's own profile. */
export const GET = authedRoute({}, async ({ auth, deps }) => ok(await getProfile(deps.db, auth.user.id)));

/**
 * PATCH /api/v1/me — update own display name / preferences.
 * The schema is strict: role, status, email or ids in the body are rejected.
 */
export const PATCH = authedRoute({}, async ({ request, auth, deps }) => {
  const patch = await parseJsonBody(request, profilePatchSchema);
  return ok(await updateProfile(deps.db, auth.user.id, patch));
});
