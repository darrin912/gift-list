import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import * as schema from "../db/schema";
import { users } from "../db/schema";
import { authRoutes, authSessionRoutes, requireSession } from "./auth";
import { passkeyPublicRoutes, passkeySessionRoutes } from "./passkeys";
import { activityRoutes } from "./routes/activity";
import { csvRoutes } from "./routes/csv";
import { dashboardRoutes } from "./routes/dashboard";
import { giftRoutes, listStores, loadHistory } from "./routes/gifts";
import { linkPreviewRoutes } from "./routes/link-preview";
import { peopleRoutes } from "./routes/people";
import { seasonRoutes } from "./routes/seasons";
import { wishlistRoutes } from "./routes/wishlist";
import { todayUtc } from "./rules";
import type { AppEnv } from "./types";

/**
 * Origins allowed to call the API cross-origin: the Capacitor app wrapper only (exact match, never
 * reflected). The app authenticates with a bearer token, so no credentials/cookies are allowed.
 */
export const APP_ORIGINS = ["capacitor://localhost"];

export function createApi() {
  const api = new Hono<AppEnv>();

  // CORS first: preflights (OPTIONS) must be answered before the session check, and the headers are
  // set before `next()` so error responses (401/429/500) carry them too.
  api.use("*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin && APP_ORIGINS.includes(origin)) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Vary", "Origin");
      if (c.req.method === "OPTIONS") {
        c.header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
        c.header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
        c.header("Access-Control-Max-Age", "600");
        c.header("Cache-Control", "no-store");
        return c.body(null, 204);
      }
    }
    await next();
  });

  api.use("*", async (c, next) => {
    c.set("db", drizzle(c.env.DB, { schema }));
    c.set("today", todayUtc());
    await next();
    c.header("Cache-Control", "no-store");
  });

  // Public: only login (password or passkey).
  api.route("/auth", authRoutes);
  api.route("/auth/passkey", passkeyPublicRoutes); // /login/options, /login/verify

  // Everything else needs a session.
  api.use("*", requireSession);
  api.route("/auth", authSessionRoutes);
  api.route("/auth", passkeySessionRoutes); // /passkey/register/*, /passkeys
  api.route("/people", peopleRoutes);
  api.route("/seasons", seasonRoutes);
  api.route("/gifts", giftRoutes);
  api.get("/stores", async (c) => c.json(await listStores(c.var.db, c.var.user)));
  api.route("/wishlist", wishlistRoutes);
  // Phase 4: who the other signed-in users are (display names for "From Darrin's wishlist" and
  // "Stephanie will see..."). No emails or anything else.
  api.get("/users", async (c) => {
    const rows = await c.var.db
      .select({ id: users.id, displayName: users.displayName, personId: users.personId })
      .from(users)
      .orderBy(users.id)
      .all();
    return c.json(rows);
  });
  api.get("/history", async (c) => c.json(await loadHistory(c)));
  api.route("/dashboard", dashboardRoutes);
  api.route("/activity", activityRoutes);
  api.route("/link-preview", linkPreviewRoutes);
  api.route("/", csvRoutes); // /export.csv, /import

  api.notFound((c) => c.json({ error: "Not found" }, 404));
  return api;
}

export function createApp() {
  const app = new Hono<AppEnv>();
  app.route("/api", createApi());
  // Anything that isn't /api is the React app (static assets with SPA fallback).
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      // Keep headers the handler set (e.g. Retry-After) and return the JSON error shape.
      return c.json({ error: err.message || "Error" }, err.status);
    }
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });
  return app;
}
