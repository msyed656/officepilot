import type { DefaultSession } from "next-auth";

/**
 * Adds the database user id to the session.
 *
 * Without this, `session.user.id` is untyped and every call site either casts
 * or re-queries by email. The workspace is keyed on user id, so this gets read
 * on essentially every authenticated request.
 */
declare module "next-auth" {
  interface Session {
    user: {
      id: string;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    sub?: string;
  }
}

export {};
