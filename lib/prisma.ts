import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

/**
 * Prisma client singleton.
 *
 * Two things worth knowing:
 *
 * 1. **Driver adapter.** Prisma 7 removed `url` from the datasource block in
 *    schema.prisma. The connection string is supplied at runtime through a
 *    driver adapter (here, node-postgres). CLI commands read theirs from
 *    prisma.config.ts instead.
 *
 * 2. **The global cache.** Next.js hot-reloads modules on every edit in dev.
 *    Without this cache each reload would construct a new client and open a
 *    fresh connection pool, and Postgres starts refusing connections after a
 *    few dozen saves.
 */

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and fill it in.",
    );
  }

  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    log:
      process.env.NODE_ENV === "development"
        ? ["warn", "error"]
        : ["error"],
  });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
