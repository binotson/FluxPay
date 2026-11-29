import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import type * as schema from "./schema";

type Schema = typeof schema;

/**
 * Driver-agnostic database handle: node-postgres in the app, PGlite in tests.
 * Services accept this type so they can run against either.
 */
export type Database = PgDatabase<PgQueryResultHKT, Schema>;

export type DbTransaction = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;

/** Anything that can run queries: the root handle or an open transaction. */
export type DbExecutor = Database | DbTransaction;
