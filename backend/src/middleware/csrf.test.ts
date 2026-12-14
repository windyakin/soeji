import express from "express";
import cookieParser from "cookie-parser";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./auth.js", () => ({
  isValidWatcherKey: (req: express.Request) => req.headers["x-watcher-key"] === "watcher-key",
}));

const { csrfProtection, issueCsrfToken, generateCsrfToken, isValidCsrfToken, CSRF_COOKIE } =
  await import("./csrf.js");

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(cookieParser());
  app.use("/api", csrfProtection);
  app.get("/api/csrf", (req, res) => res.json({ csrfToken: issueCsrfToken(req, res) }));
  app.all("/api/action", (_req, res) => res.json({ ok: true }));

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

async function fetchToken(): Promise<{ token: string; cookie: string }> {
  const res = await fetch(`${baseUrl}/api/csrf`);
  const { csrfToken } = await res.json();
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  return { token: csrfToken, cookie };
}

describe("isValidCsrfToken", () => {
  it("accepts tokens issued by the server", () => {
    expect(isValidCsrfToken(generateCsrfToken())).toBe(true);
  });

  it("rejects forged or malformed tokens", () => {
    expect(isValidCsrfToken("abc.def")).toBe(false);
    expect(isValidCsrfToken("abc")).toBe(false);
    expect(isValidCsrfToken(`${generateCsrfToken()}.extra`)).toBe(false);
    expect(isValidCsrfToken(undefined)).toBe(false);
  });
});

describe("csrfProtection", () => {
  it("sets an httpOnly SameSite=Strict cookie scoped to /api", async () => {
    const res = await fetch(`${baseUrl}/api/csrf`);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain(`${CSRF_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Path=/api");
  });

  it("reuses an existing valid token", async () => {
    const { token, cookie } = await fetchToken();
    const res = await fetch(`${baseUrl}/api/csrf`, { headers: { cookie } });
    expect((await res.json()).csrfToken).toBe(token);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("allows safe methods without a token", async () => {
    const res = await fetch(`${baseUrl}/api/action`);
    expect(res.status).toBe(200);
  });

  it("allows state-changing requests with matching cookie and header", async () => {
    const { token, cookie } = await fetchToken();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await fetch(`${baseUrl}/api/action`, {
        method,
        headers: { cookie, "x-csrf-token": token },
      });
      expect(res.status).toBe(200);
    }
  });

  it("rejects requests without a header", async () => {
    const { cookie } = await fetchToken();
    const res = await fetch(`${baseUrl}/api/action`, { method: "POST", headers: { cookie } });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("CSRF_INVALID");
  });

  it("rejects requests without a cookie", async () => {
    const { token } = await fetchToken();
    const res = await fetch(`${baseUrl}/api/action`, {
      method: "POST",
      headers: { "x-csrf-token": token },
    });
    expect(res.status).toBe(403);
  });

  it("rejects mismatched tokens", async () => {
    const { cookie } = await fetchToken();
    const res = await fetch(`${baseUrl}/api/action`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": generateCsrfToken() },
    });
    expect(res.status).toBe(403);
  });

  it("rejects unsigned tokens even if cookie and header match", async () => {
    const forged = "attacker.value";
    const res = await fetch(`${baseUrl}/api/action`, {
      method: "POST",
      headers: { cookie: `${CSRF_COOKIE}=${forged}`, "x-csrf-token": forged },
    });
    expect(res.status).toBe(403);
  });

  it("skips the check for requests with a valid watcher API key", async () => {
    const res = await fetch(`${baseUrl}/api/action`, {
      method: "POST",
      headers: { "x-watcher-key": "watcher-key" },
    });
    expect(res.status).toBe(200);
  });

  it("does not skip the check for an invalid watcher API key", async () => {
    const res = await fetch(`${baseUrl}/api/action`, {
      method: "POST",
      headers: { "x-watcher-key": "wrong" },
    });
    expect(res.status).toBe(403);
  });
});
