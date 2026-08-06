import { config as loadEnv } from "dotenv";
import { defineConfig, env } from "prisma/config";

/**
 * Prisma CLI configuration.
 *
 * Prisma 7 removed `url` from the datasource block in schema.prisma. CLI
 * commands (`migrate`, `db push`, `studio`) read the connection string from
 * here; the application reads it through a driver adapter in lib/prisma.ts.
 *
 * The load ORDER matters and is not the dotenv default.
 *
 * Next.js loads `.env.local` ahead of `.env`, so `.env.local` wins wherever
 * both define a key. A bare `import "dotenv/config"` reads only `.env`, which
 * means a DATABASE_URL set in `.env.local` would be visible to the running app
 * and invisible to `prisma migrate` — the CLI would silently target a different
 * database, or none at all.
 *
 * dotenv does not overwrite a variable that is already set, so loading
 * `.env.local` first gives it precedence and reproduces Next.js's behaviour
 * exactly. vitest.config.ts does the same thing for the same reason.
 */
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url: env("DATABASE_URL"),
  },
});
