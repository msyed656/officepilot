import { handlers } from "@/lib/auth";

/**
 * Auth.js route handler. Node runtime, because lib/auth.ts loads the Prisma
 * adapter.
 *
 * This path is excluded from the middleware matcher — Auth.js manages its own
 * request handling and must not sit behind the session check it exists to
 * establish.
 */
export const { GET, POST } = handlers;

export const runtime = "nodejs";
