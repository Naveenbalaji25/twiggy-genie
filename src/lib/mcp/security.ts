import {
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * Security helpers for the remote Streamable HTTP MCP endpoint (`/mcp`).
 *
 * Enforces:
 *   1. Origin validation (allows missing Origin for non-browser MCP clients
 *      like Cursor, Claude Desktop, and Inspector CLI; blocks untrusted browser
 *      origins and `null` opaque origins with HTTP 403).
 *   2. Strict `Cache-Control: no-store` headers on every response so private
 *      user data is never cached by CDNs or proxies.
 *   3. Generous sliding-window rate limiting that protects against abuse
 *      without blocking legitimate automated competition suites.
 */

const MCP_RATE_LIMIT_AUTH_PER_MIN = 240;
const MCP_RATE_LIMIT_UNAUTH_PER_MIN = 120;
const MCP_RATE_LIMIT_WINDOW_MS = 60_000;

export function getAllowedMcpOriginHostnames(): string[] {
  const hostnames = new Set<string>(localhostAllowedOrigins());

  const candidates = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    ...(process.env.MCP_ALLOWED_ORIGINS?.split(",") ?? []),
  ];

  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const url = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
      hostnames.add(url.hostname.toLowerCase());
    } catch {
      // Ignore malformed optional env entries
    }
  }

  return Array.from(hostnames);
}

export function withMcpSecurityHeaders(response: Response, trustedOrigin?: string | null): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store, private");
  headers.set("Pragma", "no-cache");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Vary", "Authorization, Origin");
  if (trustedOrigin) {
    headers.set("Access-Control-Allow-Origin", trustedOrigin);
    headers.set("Access-Control-Expose-Headers", "Mcp-Session-Id, MCP-Protocol-Version");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function createMcpJsonRpcError(
  status: number,
  jsonRpcCode: number,
  message: string,
  extraHeaders?: Record<string, string>,
  data?: Record<string, unknown>
): Response {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store, private",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
    Vary: "Authorization, Origin",
    ...extraHeaders,
  });

  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: jsonRpcCode,
        message,
        ...(data ? { data } : {}),
      },
      id: null,
    }),
    { status, headers }
  );
}

export function validateMcpOrigin(request: Request): Response | undefined {
  const rejected = originValidationResponse(request, getAllowedMcpOriginHostnames());
  if (!rejected) return undefined;
  return withMcpSecurityHeaders(rejected);
}

export function extractMcpBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader || authHeader.trim().length === 0) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) return null;
  return match[1];
}

export function checkMcpRateLimit(key: string, authenticated: boolean): Response | undefined {
  const limit = authenticated ? MCP_RATE_LIMIT_AUTH_PER_MIN : MCP_RATE_LIMIT_UNAUTH_PER_MIN;
  const result = checkRateLimit(
    `mcp:${authenticated ? "tok" : "ip"}:${key}`,
    limit,
    MCP_RATE_LIMIT_WINDOW_MS
  );
  if (result.allowed) return undefined;

  return createMcpJsonRpcError(
    429,
    -32000,
    "Rate limit exceeded for /mcp. Please retry shortly.",
    { "Retry-After": String(result.retryAfterSeconds) },
    { code: "RATE_LIMITED", retry_after_seconds: result.retryAfterSeconds }
  );
}
