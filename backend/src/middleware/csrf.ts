import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import type { Request, Response, NextFunction } from "express";
import { isValidWatcherKey } from "./auth.js";

// Signed double-submit cookie pattern
// The token is stored in an httpOnly cookie and must also be sent in the X-CSRF-Token header
// Cross-site attackers can neither read the token nor set the custom header

export const CSRF_COOKIE = "soeji_csrf_token";
export const CSRF_HEADER = "x-csrf-token";

const CSRF_SECRET =
  process.env.CSRF_SECRET || process.env.JWT_SECRET || "development-secret-change-me";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function sign(value: string): string {
  return createHmac("sha256", CSRF_SECRET).update(value).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function generateCsrfToken(): string {
  const value = randomBytes(32).toString("base64url");
  return `${value}.${sign(value)}`;
}

// Check that the token was issued by this server (prevents cookie injection with arbitrary values)
export function isValidCsrfToken(token: unknown): token is string {
  if (typeof token !== "string") return false;
  const [value, signature, ...rest] = token.split(".");
  if (!value || !signature || rest.length > 0) return false;
  return safeEqual(signature, sign(value));
}

// Reuse the existing token if valid, otherwise issue a new one and set the cookie
export function issueCsrfToken(req: Request, res: Response): string {
  const existing = req.cookies?.[CSRF_COOKIE];
  if (isValidCsrfToken(existing)) {
    return existing;
  }

  const token = generateCsrfToken();
  res.cookie(CSRF_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    path: "/api",
  });
  return token;
}

export function csrfProtection(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }

  // Requests authenticated by the watcher API key do not rely on cookies
  if (isValidWatcherKey(req)) {
    return next();
  }

  const cookieToken = req.cookies?.[CSRF_COOKIE];
  const headerToken = req.get(CSRF_HEADER);

  if (
    !isValidCsrfToken(cookieToken) ||
    !isValidCsrfToken(headerToken) ||
    !safeEqual(cookieToken, headerToken)
  ) {
    return res.status(403).json({ error: "Invalid CSRF token", code: "CSRF_INVALID" });
  }

  next();
}
