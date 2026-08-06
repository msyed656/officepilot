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
     * lib/prisma.ts constructs its client at module scope, so anything that
     * transitively imports it needs DATABASE_URL present at import time — even
     * a test that never touches the database. Loading .env here keeps that
     * detail out of every test file.
     *
     * The client is constructed, not connected: no query runs unless a test
     * makes one, so pure-logic tests still need no live Postgres.
     */
    setupFiles: ["dotenv/config"],
  },
});
