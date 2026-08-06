import { config as loadEnv } from "dotenv";

/**
 * Load environment for the test run, in the same order Next.js uses.
 *
 * `.env.local` first, then `.env`. dotenv never overwrites an already-set
 * variable, so loading the local file first gives it precedence — matching both
 * the running app and prisma.config.ts. A bare `dotenv/config` would read only
 * `.env`, and a DATABASE_URL set in `.env.local` would be invisible here while
 * being live everywhere else.
 *
 * This runs because lib/prisma.ts constructs its client at module scope, so
 * anything transitively importing it needs DATABASE_URL present at import time
 * even in a test that never queries. The client is constructed, not connected:
 * pure-logic tests still need no live Postgres.
 */
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

// A placeholder so pure-logic tests can run before any account exists. Real
// values in .env.local always win, because dotenv already ran above.
process.env.DATABASE_URL ||= "postgresql://placeholder:placeholder@localhost:5432/placeholder";
