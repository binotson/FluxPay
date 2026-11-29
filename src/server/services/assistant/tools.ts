import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { naira } from "@/lib/dashboard/format";
import { formatNaira } from "@/lib/money";
import { aiActionConfirmations, orders } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import type { LlmToolSpec } from "@/server/integrations/ai/llm-provider";
import type { VtuProvider } from "@/server/integrations/vtu/vtu-provider";
import { listBillers, listNetworks, listProducts } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";
import { createQuote, listOrdersForUser, toOrderDto } from "@/server/services/orders/order-service";
import { findWallet } from "@/server/services/wallet/wallet-service";

/**
 * Tools the assistant may call. Rules:
 *  - The user is ALWAYS the signed-in user from the session (ToolContext);
 *    no tool accepts a user id, and inputs are validated strictly.
 *  - Nothing here moves money. prepare_purchase creates a quote and a
 *    single-use confirmation; the plaintext token goes only to the app (a
 *    card the user taps), never back to the model.
 *  - Results are compact JSON; supplier data is returned as data.
 */

export interface ToolContext {
  db: Database;
  vtu: VtuProvider;
  now: () => Date;
  userId: string;
  conversationId: string;
  channel: "AI_TEXT" | "AI_VOICE";
}

/** Shown to the user as a confirmation card. The token never reaches the model. */
export interface ConfirmationCard {
  confirmationId: string;
  token: string;
  orderId: string;
  reference: string;
  serviceType: string;
  productName: string;
  provider: string | null;
  destination: string;
  verifiedCustomerName: string | null;
  amountKobo: string;
  expiresAt: string;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  card?: ConfirmationCard;
}

const serviceEnum = z.enum(["DATA", "AIRTIME", "CABLE_TV", "ELECTRICITY"]);

const schemas = {
  search_products: z
    .object({ serviceType: serviceEnum, provider: z.string().max(40).optional() })
    .strict(),
  list_providers: z.object({ serviceType: serviceEnum }).strict(),
  get_wallet_balance: z.object({}).strict(),
  prepare_purchase: z
    .object({
      productSlug: z.string().max(80),
      destination: z.string().max(30),
      amountNaira: z.number().int().positive().max(10_000_000).optional(),
      meterType: z.enum(["PREPAID", "POSTPAID"]).optional(),
    })
    .strict(),
  get_recent_orders: z.object({ limit: z.number().int().min(1).max(5).optional() }).strict(),
  get_order_status: z.object({ reference: z.string().max(40) }).strict(),
};

export type ToolName = keyof typeof schemas;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const serviceTypeProp = { type: "string", enum: ["DATA", "AIRTIME", "CABLE_TV", "ELECTRICITY"] };

export const TOOL_SPECS: LlmToolSpec[] = [
  {
    name: "search_products",
    description:
      "List products on sale for a service, optionally for one network or biller (name or code, e.g. MTN, Ikeja Electric). Returns slug, name, provider, price or allowed amount range, validity.",
    inputSchema: obj({ serviceType: serviceTypeProp, provider: { type: "string" } }, ["serviceType"]),
  },
  {
    name: "list_providers",
    description: "List the networks (data/airtime) or billers (cable TV/electricity) that currently have products on sale.",
    inputSchema: obj({ serviceType: serviceTypeProp }, ["serviceType"]),
  },
  {
    name: "get_wallet_balance",
    description: "Get the signed-in user's wallet balance.",
    inputSchema: obj({}),
  },
  {
    name: "prepare_purchase",
    description:
      "Prepare a purchase for the user to confirm. Validates the phone/smartcard/meter number (and verifies the account name for cable TV and electricity), locks the price for 5 minutes and shows the user a confirmation card. It does NOT pay: only the user can, by tapping Pay on the card. amountNaira is required for airtime and electricity (whole naira) and must be omitted for fixed-price products. meterType is required for electricity.",
    inputSchema: obj(
      {
        productSlug: { type: "string", description: "slug from search_products" },
        destination: { type: "string", description: "phone number, smartcard/IUC number or meter number, exactly as the user gave it" },
        amountNaira: { type: "integer" },
        meterType: { type: "string", enum: ["PREPAID", "POSTPAID"] },
      },
      ["productSlug", "destination"],
    ),
  },
  {
    name: "get_recent_orders",
    description: "The user's most recent purchases with their status.",
    inputSchema: obj({ limit: { type: "integer" } }),
  },
  {
    name: "get_order_status",
    description: "Status of one of the user's purchases by its reference (e.g. FXP-20261129-7K3QZ9).",
    inputSchema: obj({ reference: { type: "string" } }, ["reference"]),
  },
];

const PAYLOAD_KEYS = ["orderId", "slug", "destination", "amountKobo"] as const;

/** Hash of exactly what the user is approving. Recomputed from the order at approval time. */
export function purchasePayloadHash(p: { orderId: string; slug: string; destination: string; amountKobo: string }): string {
  return createHash("sha256")
    .update(JSON.stringify(PAYLOAD_KEYS.map((k) => p[k])))
    .digest("hex");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function ok(data: unknown, card?: ConfirmationCard): ToolOutcome {
  return { content: JSON.stringify(data), isError: false, card };
}

function fail(message: string): ToolOutcome {
  return { content: JSON.stringify({ error: message }), isError: true };
}

export async function runTool(ctx: ToolContext, name: string, rawInput: unknown): Promise<ToolOutcome> {
  if (!(name in schemas)) return fail(`Unknown tool ${name}.`);
  const parsed = schemas[name as ToolName].safeParse(rawInput ?? {});
  if (!parsed.success) return fail(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}`);
  const input = parsed.data as Record<string, unknown>;
  const env = currentSupplierEnvironment();

  try {
    switch (name as ToolName) {
      case "search_products": {
        const all = await listProducts(ctx.db, env, { serviceType: input.serviceType as never });
        const q = typeof input.provider === "string" ? input.provider.toLowerCase() : null;
        const items = all
          .filter((p) => {
            if (!q) return true;
            const prov = p.network ?? p.biller;
            return prov ? prov.code.toLowerCase() === q || prov.name.toLowerCase().includes(q) : false;
          })
          .slice(0, 20)
          .map((p) => ({
            slug: p.slug,
            name: p.name,
            provider: p.network?.name ?? p.biller?.name ?? null,
            price: p.pricing.type === "FIXED" ? naira(p.pricing.priceKobo) : undefined,
            amountRange: p.pricing.type === "RANGE" ? `${naira(p.pricing.minKobo)} to ${naira(p.pricing.maxKobo)} (whole naira)` : undefined,
            validityDays: p.validityDays ?? undefined,
          }));
        return ok({ products: items, note: items.length ? undefined : "Nothing on sale for that right now." });
      }
      case "list_providers": {
        const t = input.serviceType as "DATA" | "AIRTIME" | "CABLE_TV" | "ELECTRICITY";
        const list = t === "DATA" || t === "AIRTIME" ? await listNetworks(ctx.db, env, t) : await listBillers(ctx.db, env, t);
        return ok({ providers: list.map((p) => ({ name: p.name, code: p.code })) });
      }
      case "get_wallet_balance": {
        const w = await findWallet(ctx.db, ctx.userId);
        return ok({ balance: w ? formatNaira(w.balanceKobo) : "₦0.00", status: w?.status ?? "NONE" });
      }
      case "prepare_purchase": {
        const quote = await createQuote(ctx, {
          userId: ctx.userId,
          productSlug: input.productSlug as string,
          destination: input.destination as string,
          amountKobo: typeof input.amountNaira === "number" ? BigInt(input.amountNaira) * 100n : undefined,
          meterType: input.meterType as "PREPAID" | "POSTPAID" | undefined,
          channel: ctx.channel,
        });
        const token = randomBytes(32).toString("base64url");
        const expiresAt = new Date(quote.quoteExpiresAt!);
        const [conf] = await ctx.db
          .insert(aiActionConfirmations)
          .values({
            userId: ctx.userId,
            conversationId: ctx.conversationId,
            orderId: quote.id,
            action: "CONFIRM_PURCHASE",
            tokenHash: hashToken(token),
            payloadHash: purchasePayloadHash({ orderId: quote.id, slug: quote.productSlug, destination: quote.destination, amountKobo: quote.amountKobo }),
            expiresAt,
          })
          .returning({ id: aiActionConfirmations.id });
        const card: ConfirmationCard = {
          confirmationId: conf!.id,
          token,
          orderId: quote.id,
          reference: quote.reference,
          serviceType: quote.serviceType,
          productName: quote.productName,
          provider: quote.provider,
          destination: quote.destination,
          verifiedCustomerName: quote.verifiedCustomerName,
          amountKobo: quote.amountKobo,
          expiresAt: expiresAt.toISOString(),
        };
        return ok(
          {
            status: "awaiting_user_confirmation",
            reference: quote.reference,
            product: quote.productName,
            provider: quote.provider,
            destination: quote.destination,
            accountName: quote.verifiedCustomerName ?? undefined,
            price: naira(quote.amountKobo),
            expiresInMinutes: 5,
            instruction: "A confirmation card is now shown to the user. Ask them to check it and tap the Pay button on the card. You cannot pay on their behalf.",
          },
          card,
        );
      }
      case "get_recent_orders": {
        const page = await listOrdersForUser(ctx.db, ctx.userId, { limit: (input.limit as number | undefined) ?? 5 });
        return ok({
          orders: page.orders.map((o) => ({ reference: o.reference, product: o.productName, for: o.destination, amount: naira(o.amountKobo), status: o.status, date: o.createdAt })),
        });
      }
      case "get_order_status": {
        const [row] = await ctx.db
          .select()
          .from(orders)
          .where(and(eq(orders.userId, ctx.userId), eq(orders.reference, String(input.reference).trim().toUpperCase())))
          .orderBy(desc(orders.createdAt))
          .limit(1);
        if (!row) return fail("No order with that reference on this account.");
        const o = toOrderDto(row);
        return ok({ reference: o.reference, product: o.productName, for: o.destination, amount: naira(o.amountKobo), status: o.status, message: o.message ?? undefined });
      }
    }
  } catch (err) {
    if (err instanceof ApiError) return fail(err.message);
    throw err;
  }
}
