import type { NextAuthConfig } from "next-auth";

/**
 * Edge-safe half of the Auth.js configuration.
 *
 * `middleware.ts` runs in the Edge runtime, which cannot load the Prisma
 * adapter. Splitting the config lets middleware do cheap JWT-based route
 * protection while the full config — adapter, providers, database access —
 * stays in lib/auth.ts on Node.
 *
 * Keep this file free of any Node-only import. Importing lib/auth.ts from
 * middleware fails at build time, which is the intended safety net.
 */

/**
 * Routes reachable without a session.
 *
 * `/recover` is public on purpose: it exists precisely for people who cannot
 * sign in because the Google account their licence is tied to is gone.
 */
const PUBLIC_ROUTES = ["/sign-in", "/recover", "/pricing", "/"];

export const authConfig = {
  pages: {
    signIn: "/sign-in",
  },

  session: { strategy: "jwt" },

  // Providers are attached in lib/auth.ts. Middleware only reads the session
  // cookie; it never issues one.
  providers: [],

  callbacks: {
    /**
     * Called by the middleware wrapper for every matched request.
     * Returning false redirects to the sign-in page.
     */
    authorized({ auth, request }) {
      const isLoggedIn = Boolean(auth?.user);
      const { pathname } = request.nextUrl;

      const isPublicRoute = PUBLIC_ROUTES.some(
        (route) =>
          pathname === route ||
          (route !== "/" && pathname.startsWith(`${route}/`)),
      );

      if (isPublicRoute) {
        // Signed-in users have no reason to sit on the sign-in page.
        if (isLoggedIn && pathname === "/sign-in") {
          return Response.redirect(new URL("/documents", request.nextUrl));
        }
        return true;
      }

      return isLoggedIn;
    },
  },
} satisfies NextAuthConfig;
