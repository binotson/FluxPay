import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { getWalletOverview } from "@/server/services/dashboard/dashboard-service";

/**
 * GET /api/v1/wallet: the signed-in user's own wallet balance and the 20 most
 * recent ledger movements (true posting order). Kobo as strings.
 */
export const GET = authedRoute({}, async ({ auth, deps }) => ok(await getWalletOverview(deps.db, auth.user.id)));
