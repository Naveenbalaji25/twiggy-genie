import { NextResponse } from "next/server";
import { getEnvReadiness } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * Lightweight health check endpoint for verifying Phase 0 local/deploy startup.
 * Never returns secret values.
 */
export function GET() {
  return NextResponse.json({
    status: "ok",
    service: "twiggy-genie",
    phase: "phase-2-auth-commerce",
    timestamp: new Date().toISOString(),
    readiness: getEnvReadiness(),
  });
}
