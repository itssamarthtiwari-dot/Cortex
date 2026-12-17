import { describe, expect, it } from "vitest";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { GET as sessionRoute } from "@/app/api/auth/session/route";
import { GET as meGetRoute, PATCH as mePatchRoute } from "@/app/api/me/route";
import { GET as workspacesGetRoute } from "@/app/api/workspaces/route";
import { getDb } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import { hashSessionToken, parseCookieHeader } from "@/lib/auth/session";
import {
  callRoute,
  makeRequest,
  readBody,
  registerTestUser,
  ORIGIN,
} from "./helpers/api";

describe("registration", () => {
  it("creates a user, default workspace and session cookie", async () => {
    const res = await callRoute(
      registerRoute,
      makeRequest("/api/auth/register", "POST", {
        name: "Samarth Tiwari",
        email: "Sam@Example.com",
        password: "correct-horse-1",
      }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain("cortex_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain("Secure"); // COOKIE_SECURE=false in tests

    const body = await readBody(res);
    expect(body.user).toMatchObject({ name: "Samarth Tiwari", email: "sam@example.com" });
    expect(body.user.id).toMatch(/^usr_/);
    expect(body.user).not.toHaveProperty("passwordHash");
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0]).toMatchObject({
      name: "Samarth Tiwari's workspace",
      plan: "free",
      role: "owner",
    });

    // Only a hash of the session token is stored, never the raw token.
    const token = parseCookieHeader(setCookie).cortex_session;
    const db = getDb();
    const sessionRows = await db.select().from(sessions);
    expect(sessionRows).toHaveLength(1);
    expect(sessionRows[0].id).toBe(hashSessionToken(token));
    expect(sessionRows[0].id).not.toBe(token);

    const [storedUser] = await db.select().from(users);
    expect(storedUser.passwordHash).not.toContain("correct-horse-1");
    expect(storedUser.passwordHash.startsWith("scrypt$")).toBe(true);
  });

  it("honours an explicit workspace name", async () => {
    const user = await registerTestUser({ name: "Asha Rao", workspaceName: "Acme Support" });
    expect(user.cookie).toContain("cortex_session=");
    const res = await callRoute(
      workspacesGetRoute,
      makeRequest("/api/workspaces", "GET", undefined, { cookie: user.cookie }),
    );
    const body = await readBody(res);
    expect(body.workspaces[0].name).toBe("Acme Support");
  });

  it("rejects invalid input with field details", async () => {
    const res = await callRoute(
      registerRoute,
      makeRequest("/api/auth/register", "POST", {
        name: "",
        email: "not-an-email",
        password: "short",
      }),
    );
    expect(res.status).toBe(400);
    const body = await readBody(res);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.message).toBe("Request validation failed.");
    const paths = body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["name", "email", "password"]));
    expect(await getDb().select().from(users)).toHaveLength(0);
  });

  it("rejects duplicate emails (case-insensitive) with 409 EMAIL_TAKEN", async () => {
    const first = await callRoute(
      registerRoute,
      makeRequest("/api/auth/register", "POST", {
        name: "One",
        email: "dup@example.com",
        password: "correct-horse-1",
      }),
    );
    expect(first.status).toBe(201);
    const second = await callRoute(
      registerRoute,
      makeRequest("/api/auth/register", "POST", {
        name: "Two",
        email: "DUP@example.com",
        password: "correct-horse-1",
      }),
    );
    expect(second.status).toBe(409);
    expect((await readBody(second)).error.code).toBe("EMAIL_TAKEN");
    expect(await getDb().select().from(users)).toHaveLength(1);
  });

  it("requires JSON content type and a valid JSON body", async () => {
    const wrongType = await callRoute(
      registerRoute,
      new Request(`${ORIGIN}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "hello",
      }),
    );
    expect(wrongType.status).toBe(415);
    expect((await readBody(wrongType)).error.code).toBe("UNSUPPORTED_MEDIA_TYPE");

    const badJson = await callRoute(
      registerRoute,
      new Request(`${ORIGIN}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
    );
    expect(badJson.status).toBe(400);
    expect((await readBody(badJson)).error.code).toBe("INVALID_JSON");
  });

  it("rate-limits repeated sign-ups from one IP", async () => {
    let lastStatus = 0;
    let lastBody: any;
    for (let i = 0; i < 11; i += 1) {
      const res = await callRoute(
        registerRoute,
        makeRequest("/api/auth/register", "POST", {
          name: "Spammer",
          email: `spam-${i}@example.com`,
          password: "correct-horse-1",
        }),
      );
      lastStatus = res.status;
      lastBody = await readBody(res);
      if (i < 10) expect(res.status).toBe(201);
    }
    expect(lastStatus).toBe(429);
    expect(lastBody.error.code).toBe("RATE_LIMITED");
    expect(lastBody.error.details.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("login, logout and session", () => {
  it("logs in with correct credentials and rejects wrong ones identically", async () => {
    const user = await registerTestUser({ email: "login@example.com", name: "Login User" });

    const ok = await callRoute(
      loginRoute,
      makeRequest("/api/auth/login", "POST", {
        email: "LOGIN@example.com",
        password: "correct-horse-1",
      }),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toContain("cortex_session=");
    const okBody = await readBody(ok);
    expect(okBody.user.id).toBe(user.userId);
    expect(okBody.workspaces).toHaveLength(1);
    expect(okBody).not.toHaveProperty("authenticated");

    const wrongPassword = await callRoute(
      loginRoute,
      makeRequest("/api/auth/login", "POST", {
        email: "login@example.com",
        password: "wrong-password",
      }),
    );
    const unknownEmail = await callRoute(
      loginRoute,
      makeRequest("/api/auth/login", "POST", {
        email: "nobody@example.com",
        password: "correct-horse-1",
      }),
    );
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    const wrongBody = await readBody(wrongPassword);
    const unknownBody = await readBody(unknownEmail);
    expect(wrongBody.error.code).toBe("INVALID_CREDENTIALS");
    expect(unknownBody.error.code).toBe("INVALID_CREDENTIALS");
    expect(wrongBody.error.message).toBe(unknownBody.error.message);
  });

  it("rate-limits repeated failures for one account even with the right password", async () => {
    await registerTestUser({ email: "locked@example.com" });
    for (let i = 0; i < 10; i += 1) {
      const res = await callRoute(
        loginRoute,
        makeRequest("/api/auth/login", "POST", {
          email: "locked@example.com",
          password: "wrong-password",
        }),
      );
      expect(res.status).toBe(401);
    }
    const blocked = await callRoute(
      loginRoute,
      makeRequest("/api/auth/login", "POST", {
        email: "locked@example.com",
        password: "correct-horse-1",
      }),
    );
    expect(blocked.status).toBe(429);
    expect((await readBody(blocked)).error.code).toBe("RATE_LIMITED");
  });

  it("reports session state without 401s and never leaks the password hash", async () => {
    const anon = await callRoute(
      sessionRoute,
      makeRequest("/api/auth/session", "GET"),
    );
    expect(anon.status).toBe(200);
    expect(await readBody(anon)).toEqual({ authenticated: false, user: null, workspaces: [] });

    const user = await registerTestUser();
    const res = await callRoute(
      sessionRoute,
      makeRequest("/api/auth/session", "GET", undefined, { cookie: user.cookie }),
    );
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.authenticated).toBe(true);
    expect(body.user.id).toBe(user.userId);
    expect(body.workspaces[0].id).toBe(user.workspaceId);
    expect(JSON.stringify(body)).not.toContain("scrypt$");
  });

  it("logout clears the cookie and destroys the server-side session", async () => {
    const user = await registerTestUser();
    const before = await callRoute(
      meGetRoute,
      makeRequest("/api/me", "GET", undefined, { cookie: user.cookie }),
    );
    expect(before.status).toBe(200);

    const out = await callRoute(
      logoutRoute,
      makeRequest("/api/auth/logout", "POST", undefined, { cookie: user.cookie }),
    );
    expect(out.status).toBe(204);
    const clearCookie = out.headers.get("set-cookie")!;
    expect(clearCookie).toContain("cortex_session=");
    expect(clearCookie).toContain("Max-Age=0");
    expect(clearCookie).toContain("HttpOnly");

    expect(await getDb().select().from(sessions)).toHaveLength(0);
    const after = await callRoute(
      meGetRoute,
      makeRequest("/api/me", "GET", undefined, { cookie: user.cookie }),
    );
    expect(after.status).toBe(401);
    expect((await readBody(after)).error.code).toBe("UNAUTHENTICATED");

    // Logging out again without a cookie is harmless.
    const again = await callRoute(logoutRoute, makeRequest("/api/auth/logout", "POST"));
    expect(again.status).toBe(204);
  });

  it("rejects expired sessions", async () => {
    const user = await registerTestUser();
    const token = parseCookieHeader(user.cookie).cortex_session;
    await getDb().update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    const res = await callRoute(
      meGetRoute,
      makeRequest("/api/me", "GET", undefined, { cookie: user.cookie }),
    );
    expect(res.status).toBe(401);
    expect(token).toBeTruthy();
    // Expired row is cleaned up.
    expect(await getDb().select().from(sessions)).toHaveLength(0);
  });
});

describe("account endpoints and CSRF", () => {
  it("returns the current user's workspaces from /api/me", async () => {
    const user = await registerTestUser();
    const res = await callRoute(
      meGetRoute,
      makeRequest("/api/me", "GET", undefined, { cookie: user.cookie }),
    );
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.user).toEqual({
      id: user.userId,
      name: "Test User",
      email: user.email,
      createdAt: expect.any(String),
    });
    expect(body.workspaces.map((w: { id: string }) => w.id)).toEqual([user.workspaceId]);
  });

  it("updates name and password after verifying the current password", async () => {
    const user = await registerTestUser({ email: "patch@example.com" });
    const renamed = await callRoute(
      mePatchRoute,
      makeRequest("/api/me", "PATCH", { name: "New Name" }, { cookie: user.cookie }),
    );
    expect(renamed.status).toBe(200);
    expect((await readBody(renamed)).user.name).toBe("New Name");

    const wrong = await callRoute(
      mePatchRoute,
      makeRequest(
        "/api/me",
        "PATCH",
        { currentPassword: "not-the-password", newPassword: "new-password-1" },
        { cookie: user.cookie },
      ),
    );
    expect(wrong.status).toBe(401);
    expect((await readBody(wrong)).error.code).toBe("INVALID_CREDENTIALS");

    const changed = await callRoute(
      mePatchRoute,
      makeRequest(
        "/api/me",
        "PATCH",
        { currentPassword: "correct-horse-1", newPassword: "new-password-1" },
        { cookie: user.cookie },
      ),
    );
    expect(changed.status).toBe(200);

    const oldLogin = await callRoute(
      loginRoute,
      makeRequest("/api/auth/login", "POST", {
        email: "patch@example.com",
        password: "correct-horse-1",
      }),
    );
    expect(oldLogin.status).toBe(401);
    const newLogin = await callRoute(
      loginRoute,
      makeRequest("/api/auth/login", "POST", {
        email: "patch@example.com",
        password: "new-password-1",
      }),
    );
    expect(newLogin.status).toBe(200);
  });

  it("validates /api/me patches", async () => {
    const user = await registerTestUser();
    const empty = await callRoute(
      mePatchRoute,
      makeRequest("/api/me", "PATCH", {}, { cookie: user.cookie }),
    );
    expect(empty.status).toBe(400);
    const onlyNew = await callRoute(
      mePatchRoute,
      makeRequest("/api/me", "PATCH", { newPassword: "abcdefgh" }, { cookie: user.cookie }),
    );
    expect(onlyNew.status).toBe(400);
    const short = await callRoute(
      mePatchRoute,
      makeRequest(
        "/api/me",
        "PATCH",
        { currentPassword: "correct-horse-1", newPassword: "short" },
        { cookie: user.cookie },
      ),
    );
    expect(short.status).toBe(400);
    const unauth = await callRoute(
      mePatchRoute,
      makeRequest("/api/me", "PATCH", { name: "X" }),
    );
    expect(unauth.status).toBe(401);
  });

  it("blocks cross-origin cookie mutations and allows same-origin ones", async () => {
    const user = await registerTestUser();
    const evil = await callRoute(
      mePatchRoute,
      makeRequest(
        "/api/me",
        "PATCH",
        { name: "Hacked" },
        { cookie: user.cookie, headers: { origin: "https://evil.example" } },
      ),
    );
    expect(evil.status).toBe(403);
    expect((await readBody(evil)).error.code).toBe("CSRF_ORIGIN_MISMATCH");

    const same = await callRoute(
      mePatchRoute,
      makeRequest(
        "/api/me",
        "PATCH",
        { name: "Allowed" },
        { cookie: user.cookie, headers: { origin: ORIGIN } },
      ),
    );
    expect(same.status).toBe(200);
    expect((await readBody(same)).user.name).toBe("Allowed");
  });
});
