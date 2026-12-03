const API_BASE = import.meta.env.VITE_API_BASE || "";

export const CSRF_HEADER = "X-CSRF-Token";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Token is kept in memory only (the server also holds it in an httpOnly cookie)
let csrfToken: string | null = null;
let tokenPromise: Promise<string> | null = null;

async function requestCsrfToken(): Promise<string> {
  const response = await fetch(`${API_BASE}/api/auth/csrf`, {
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error("Failed to fetch CSRF token");
  }
  const data: { csrfToken: string } = await response.json();
  return data.csrfToken;
}

// Get CSRF token (deduplicates concurrent requests)
export async function getCsrfToken(forceRefresh = false): Promise<string> {
  if (forceRefresh) {
    csrfToken = null;
  }
  if (csrfToken) {
    return csrfToken;
  }
  if (!tokenPromise) {
    tokenPromise = requestCsrfToken()
      .then((token) => {
        csrfToken = token;
        return token;
      })
      .finally(() => {
        tokenPromise = null;
      });
  }
  return tokenPromise;
}

export function isCsrfRequired(method: string | undefined): boolean {
  return !SAFE_METHODS.has((method || "GET").toUpperCase());
}

// Check if the response is a CSRF validation error
export async function isCsrfError(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  try {
    const data = await response.clone().json();
    return data?.code === "CSRF_INVALID";
  } catch {
    return false;
  }
}

async function fetchWithToken(url: string, init: RequestInit, forceRefresh: boolean) {
  const headers = new Headers(init.headers);
  headers.set(CSRF_HEADER, await getCsrfToken(forceRefresh));
  return fetch(url, { ...init, headers, credentials: "include" });
}

// fetch wrapper that attaches the CSRF token to state-changing requests
// Retries once with a fresh token if the server rejects it (e.g. cookie expired)
export async function csrfFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!isCsrfRequired(init.method)) {
    return fetch(url, { ...init, credentials: "include" });
  }

  const response = await fetchWithToken(url, init, false);
  if (await isCsrfError(response)) {
    return fetchWithToken(url, init, true);
  }
  return response;
}
