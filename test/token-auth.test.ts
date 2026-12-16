import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { app, call, makeUser, nextN } from "./helpers";

const ORIGIN = "capacitor://localhost";

async function raw(path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  const headers = new Headers({ "CF-Connecting-IP": "203.0.113.9", ...(init.headers ?? {}) });
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  return app.fetch(
    new Request(`https://gifts.example/api${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
    env,
  );
}

describe("token login", () => {
  it("returns a bearer token, sets no cookie, and the token works on /me", async () => {
    const u = await makeUser("Tok");
    const res = await call("/auth/token", { method: "POST", body: { email: u.email, password: "password1234" }, ip: `198.51.100.${(nextN() % 200) + 20}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(typeof res.body.expiresAt).toBe("string");
    expect(res.body.user.email).toBe(u.email);

    const me = await raw("/auth/me", { headers: { Authorization: `Bearer ${res.body.token}` } });
    expect(me.status).toBe(200);
    expect((await me.json<any>()).user.email).toBe(u.email);
  });

  it("cookie login never exposes a token", async () => {
    const u = await makeUser("Ck");
    const res = await call("/auth/login", { method: "POST", body: { email: u.email, password: "password1234" } });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeUndefined();
  });

  it("rejects a wrong password and a bad token, and honours the login rate limit", async () => {
    const u = await makeUser("Bad");
    const ip = `192.0.2.${(nextN() % 200) + 20}`;
    for (let i = 0; i < 5; i++) {
      const r = await call("/auth/token", { method: "POST", body: { email: u.email, password: "nope" }, ip });
      expect(r.status).toBe(401);
    }
    const limited = await call("/auth/token", { method: "POST", body: { email: u.email, password: "password1234" }, ip });
    expect(limited.status).toBe(429);
    const bad = await raw("/auth/me", { headers: { Authorization: "Bearer " + "x".repeat(43) } });
    expect(bad.status).toBe(401);
    const none = await raw("/auth/me");
    expect(none.status).toBe(401);
  });

  it("logout invalidates the bearer token", async () => {
    const u = await makeUser("Out");
    const t = await call("/auth/token", { method: "POST", body: { email: u.email, password: "password1234" }, ip: `198.51.100.${(nextN() % 200) + 20}` });
    const h = { Authorization: `Bearer ${t.body.token}` };
    expect((await raw("/auth/logout", { method: "POST", headers: h })).status).toBe(200);
    expect((await raw("/auth/me", { headers: h })).status).toBe(401);
  });

  it("a token can read data (e.g. /people) like a cookie session", async () => {
    const u = await makeUser("Rd");
    const t = await call("/auth/token", { method: "POST", body: { email: u.email, password: "password1234" }, ip: `198.51.100.${(nextN() % 200) + 20}` });
    const res = await raw("/people", { headers: { Authorization: `Bearer ${t.body.token}` } });
    expect(res.status).toBe(200);
  });
});

describe("CORS for the app wrapper", () => {
  it("answers a preflight from the app origin with 204 and the right headers", async () => {
    const res = await raw("/gifts", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });

  it("gives other origins no CORS headers", async () => {
    const res = await raw("/gifts", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" } });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const res2 = await raw("/auth/me", { headers: { Origin: "https://evil.example" } });
    expect(res2.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("error responses carry CORS headers too (401 and 429)", async () => {
    const r401 = await raw("/auth/me", { headers: { Origin: ORIGIN } });
    expect(r401.status).toBe(401);
    expect(r401.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    const u = await makeUser("Cors");
    const ip = `192.0.2.${(nextN() % 200) + 20}`;
    for (let i = 0; i < 5; i++) await call("/auth/token", { method: "POST", body: { email: u.email, password: "nope" }, ip });
    const r429 = await app.fetch(
      new Request("https://gifts.example/api/auth/token", {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": ip },
        body: JSON.stringify({ email: u.email, password: "password1234" }),
      }),
      env,
    );
    expect(r429.status).toBe(429);
    expect(r429.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  });
});
