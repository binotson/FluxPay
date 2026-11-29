import { deletionRequestSchema } from "@/lib/validation/account";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import {
  cancelAccountDeletion,
  getProfile,
  requestAccountDeletion,
} from "@/server/services/users/user-service";

/** POST /api/v1/me/deletion-request — ask for the account to be deleted. */
export const POST = authedRoute({ checkRevoked: true }, async ({ request, auth, deps }) => {
  const body = await parseJsonBody(request, deletionRequestSchema);
  await requestAccountDeletion(deps.db, auth.user, { reason: body.reason, now: deps.now() });
  return ok(await getProfile(deps.db, auth.user.id), { status: 202 });
});

/** DELETE /api/v1/me/deletion-request — withdraw a pending request. */
export const DELETE = authedRoute({}, async ({ auth, deps }) => {
  await cancelAccountDeletion(deps.db, auth.user);
  return ok(await getProfile(deps.db, auth.user.id));
});
