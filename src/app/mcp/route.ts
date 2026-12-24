import { createMcpHandler } from "@modelcontextprotocol/server";
import { verifyBearerToken } from "@/lib/auth/tokens";
import { extractClientIp, requireUserProfile } from "@/lib/auth/session";
import { AppError } from "@/lib/domain/errors";
import { createTwiggyMcpServer } from "@/lib/mcp/server";
import {
  checkMcpRateLimit,
  createMcpJsonRpcError,
  extractMcpBearerToken,
  validateMcpOrigin,
  withMcpSecurityHeaders,
} from "@/lib/mcp/security";
import type { ProfileRow } from "@/types/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface McpAuthExtra {
  profile: ProfileRow;
  tokenId: string;
}

/**
 * Shared stateless MCP HTTP handler serving BOTH protocol eras:
 *   - 2026-07-28 modern per-request envelope protocol
 *   - 2025-era Streamable HTTP stateless fallback (initialize / tools/list / tools/call)
 *
 * A brand-new `McpServer` bound strictly to the authenticated user's profile
 * is constructed per HTTP request — zero shared mutable state between users!
 */
const mcpHandler = createMcpHandler(
  (ctx) => {
    const extra = ctx.authInfo?.extra as McpAuthExtra | undefined;
    if (!extra?.profile) {
      throw new Error("Missing authenticated MCP user context.");
    }
    return createTwiggyMcpServer(extra.profile, extra.tokenId);
  },
  {
    legacy: "stateless",
    responseMode: "auto",
    onerror: (err) => {
      console.error("[MCP Transport Error]", err.message);
    },
  }
);

async function handleMcpRequest(request: Request): Promise<Response> {
  // 1. Origin validation (allows non-browser clients without Origin header;
  //    rejects untrusted browser cross-origin and `null` origins with 403).
  const originRejected = validateMcpOrigin(request);
  if (originRejected) return originRejected;
  const trustedOrigin = request.headers.get("origin");

  // 2. Strict Bearer authentication (NO cookie fallback on /mcp).
  const rawToken = extractMcpBearerToken(request);
  if (!rawToken) {
    const ipLimit = checkMcpRateLimit(extractClientIp(request), false);
    if (ipLimit) return withMcpSecurityHeaders(ipLimit, trustedOrigin);
    return withMcpSecurityHeaders(
      createMcpJsonRpcError(
        401,
        -32001,
        "Missing or malformed Authorization: Bearer <token> header.",
        { "WWW-Authenticate": 'Bearer realm="twiggy-genie-mcp"' },
        { code: "UNAUTHORIZED" }
      ),
      trustedOrigin
    );
  }

  try {
    const verified = await verifyBearerToken(rawToken);
    const rateLimited = checkMcpRateLimit(verified.tokenId, true);
    if (rateLimited) return withMcpSecurityHeaders(rateLimited, trustedOrigin);

    const profile = await requireUserProfile(verified.userId);
    const expiresAtSec = Math.floor(new Date(verified.expiresAt).getTime() / 1000);

    const response = await mcpHandler.fetch(request, {
      authInfo: {
        token: "[opaque-bearer-verified]",
        clientId: verified.userId,
        scopes: verified.scopes,
        expiresAt: Number.isFinite(expiresAtSec) ? expiresAtSec : undefined,
        extra: {
          profile,
          tokenId: verified.tokenId,
        } satisfies McpAuthExtra,
      },
    });

    return withMcpSecurityHeaders(response, trustedOrigin);
  } catch (err) {
    if (err instanceof AppError) {
      return withMcpSecurityHeaders(
        createMcpJsonRpcError(
          err.statusCode,
          err.statusCode === 401 ? -32001 : -32000,
          err.message,
          err.statusCode === 401
            ? { "WWW-Authenticate": 'Bearer realm="twiggy-genie-mcp", error="invalid_token"' }
            : undefined,
          { code: err.code }
        ),
        trustedOrigin
      );
    }
    console.error("[MCP Route Error]", err instanceof Error ? err.message : "Unknown error");
    return withMcpSecurityHeaders(
      createMcpJsonRpcError(500, -32603, "Internal MCP server error."),
      trustedOrigin
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function GET(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  const originRejected = validateMcpOrigin(request);
  if (originRejected) return originRejected;

  const origin = request.headers.get("origin");
  const headers: Record<string, string> = {
    Allow: "POST, GET, DELETE, OPTIONS",
    "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
    "Access-Control-Max-Age": "600",
    "Cache-Control": "no-store, private",
    Vary: "Origin",
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return new Response(null, { status: 204, headers });
}
