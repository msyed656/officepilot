import { PrismaAdapter } from "@auth/prisma-adapter";
import NextAuth from "next-auth";
import Google from "next-auth/providers/google";

import { authConfig } from "@/lib/auth.config";
import { serverEnv } from "@/lib/env";
import { prisma } from "@/lib/prisma";

/**
 * Full Auth.js configuration. Node runtime only.
 *
 * The edge-safe half lives in lib/auth.config.ts and is what middleware.ts
 * imports. This file adds the Prisma adapter and the provider, both of which
 * need Node built-ins.
 *
 * Google is the only provider. Agencies, consultants, and freelancers overwhelmingly
 * have a Google account, and skipping password auth removes bcrypt, a reset
 * flow, and a verification email from the critical path to launch.
 *
 * The tradeoff that creates: a lifetime licence outlives the Google account it
 * was bought with. Someone buys through a client's Workspace account, the
 * engagement ends, and their permanent access is stranded. That is what the
 * signed transfer flow exists to solve — see TransferToken in the schema.
 * Microsoft Entra is deferred, not rejected; premise 4 of the design argues
 * Microsoft 365 dominates this population, so revisit it the first time a real
 * prospect cannot sign in.
 */
export const { handlers, auth, signIn, signOut } = NextAuth(() => {
  const env = serverEnv();

  return {
    ...authConfig,
    adapter: PrismaAdapter(prisma),
    providers: [
      Google({
        clientId: env.AUTH_GOOGLE_ID,
        clientSecret: env.AUTH_GOOGLE_SECRET,
        allowDangerousEmailAccountLinking: false,
      }),
    ],
    callbacks: {
      ...authConfig.callbacks,
      async jwt({ token, user }) {
        if (user?.id) token.sub = user.id;
        return token;
      },
      async session({ session, token }) {
        if (token.sub && session.user) session.user.id = token.sub;
        return session;
      },
    },
  };
});
