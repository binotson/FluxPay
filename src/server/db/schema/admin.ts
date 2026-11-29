import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, userRole } from "./_shared";
import { users } from "./identity";

/**
 * Staff roles. Each row maps 1:1 to a `user_role` value; permissions are
 * granted per role through admin_role_permissions.
 */
export const adminRoles = pgTable(
  "admin_roles",
  {
    id: id(),
    role: userRole("role").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("admin_roles_role_uq").on(t.role)],
);

export const adminPermissions = pgTable(
  "admin_permissions",
  {
    id: id(),
    /** Dotted permission code, e.g. "refunds.approve". */
    code: text("code").notNull(),
    description: text("description").notNull(),
    /** Sensitive permissions require MFA and an audit reason. */
    isSensitive: boolean("is_sensitive").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("admin_permissions_code_uq").on(t.code),
    check("admin_permissions_code_ck", sql`${t.code} ~ '^[a-z_]+(\\.[a-z_]+)+$'`),
  ],
);

export const adminRolePermissions = pgTable(
  "admin_role_permissions",
  {
    adminRoleId: uuid("admin_role_id")
      .notNull()
      .references(() => adminRoles.id, { onDelete: "cascade" }),
    adminPermissionId: uuid("admin_permission_id")
      .notNull()
      .references(() => adminPermissions.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.adminRoleId, t.adminPermissionId] })],
);

/** Append-only log of every sensitive staff action. */
export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: id(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "restrict" }),
    actorRole: userRole("actor_role"),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    reason: text("reason"),
    before: jsonb("before"),
    after: jsonb("after"),
    ipHash: text("ip_hash"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [
    index("admin_audit_logs_actor_idx").on(t.actorUserId, t.createdAt),
    index("admin_audit_logs_target_idx").on(t.targetType, t.targetId),
    index("admin_audit_logs_created_idx").on(t.createdAt),
  ],
);
