import "dotenv/config";
import { defineConfig, env } from "prisma/config";

/**
 * Prisma CLI configuration.
 *
 * Prisma 7 removed `url` from the datasource block in schema.prisma. CLI
 * commands (`migrate`, `db push`, `studio`) read the connection string from
 * here; the application reads it through a driver adapter in lib/prisma.ts.
 *
 * `dotenv/config` is imported explicitly because the Prisma CLI no longer
 * loads .env automatically.
 */
export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url: env("DATABASE_URL"),
  },
});
