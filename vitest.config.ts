import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    /**
     * See test/setup-env.ts. Loads .env.local ahead of .env, matching Next.js
     * and prisma.config.ts, and supplies a placeholder DATABASE_URL so
     * pure-logic tests run before any account exists.
     */
    setupFiles: ["./test/setup-env.ts"],
  },
});
