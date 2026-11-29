import { ApiError } from "@/server/http/response";

/**
 * Role-based access control. Code is the source of truth for which role has
 * which permission; Phase 12 mirrors this into admin_roles / admin_permissions
 * for display and auditing.
 *
 * Roles are only ever read from the database row — never from a token claim
 * or a request body.
 */

export const USER_ROLES = ["CUSTOMER", "RESELLER", "SUPPORT", "ADMIN", "SUPER_ADMIN"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const STAFF_ROLES: readonly UserRole[] = ["SUPPORT", "ADMIN", "SUPER_ADMIN"];

export const PERMISSIONS = {
  "reseller.portal": { sensitive: false, description: "Use the reseller portal" },
  "admin.access": { sensitive: false, description: "Open the administration area" },
  "customers.read": { sensitive: false, description: "View customer records" },
  "customers.manage": { sensitive: true, description: "Suspend / reinstate customers, process deletion requests" },
  "orders.read": { sensitive: false, description: "View orders and provider transactions" },
  "orders.manage": { sensitive: true, description: "Resolve orders requiring reconciliation" },
  "tickets.read": { sensitive: false, description: "View support tickets" },
  "tickets.respond": { sensitive: false, description: "Reply to support tickets" },
  "refunds.request": { sensitive: false, description: "Raise a refund request" },
  "refunds.approve": { sensitive: true, description: "Approve or reject refunds" },
  "catalogue.manage": { sensitive: true, description: "Enable / disable products and sync catalogues" },
  "pricing.manage": { sensitive: true, description: "Change retail prices and margins" },
  "promotions.manage": { sensitive: true, description: "Create and edit promo codes" },
  "resellers.manage": { sensitive: true, description: "Approve resellers and wholesale pricing" },
  "notifications.send": { sensitive: false, description: "Send broadcast notifications" },
  "reports.financial": { sensitive: false, description: "View financial reports and ledger" },
  "ai_usage.read": { sensitive: false, description: "View AI usage and costs" },
  "audit.read": { sensitive: false, description: "View audit logs" },
  "providers.manage": { sensitive: true, description: "Configure VTU providers" },
  "reconciliation.manage": { sensitive: true, description: "Resolve reconciliation exceptions" },
  "roles.manage": { sensitive: true, description: "Change staff roles" },
  "settings.manage": { sensitive: true, description: "Change platform configuration" },
} as const satisfies Record<string, { sensitive: boolean; description: string }>;

export type Permission = keyof typeof PERMISSIONS;

const SUPPORT_PERMISSIONS: Permission[] = [
  "admin.access",
  "customers.read",
  "orders.read",
  "tickets.read",
  "tickets.respond",
  "refunds.request",
];

const ADMIN_PERMISSIONS: Permission[] = [
  ...SUPPORT_PERMISSIONS,
  "customers.manage",
  "orders.manage",
  "refunds.approve",
  "catalogue.manage",
  "pricing.manage",
  "promotions.manage",
  "resellers.manage",
  "notifications.send",
  "reports.financial",
  "ai_usage.read",
  "audit.read",
  "providers.manage",
  "reconciliation.manage",
];

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  CUSTOMER: new Set(),
  RESELLER: new Set(["reseller.portal"]),
  SUPPORT: new Set(SUPPORT_PERMISSIONS),
  ADMIN: new Set(ADMIN_PERMISSIONS),
  SUPER_ADMIN: new Set([...ADMIN_PERMISSIONS, "roles.manage", "settings.manage"]),
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function isSensitive(permission: Permission): boolean {
  return PERMISSIONS[permission].sensitive;
}

export function assertRole(role: UserRole, allowed: readonly UserRole[]): void {
  if (!allowed.includes(role)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to this resource.");
  }
}

export function assertPermission(role: UserRole, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to this resource.");
  }
}
