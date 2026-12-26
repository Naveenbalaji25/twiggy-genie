import { NextResponse } from "next/server";
import { resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { toErrorResponse } from "@/lib/domain/errors";
import { getUserPreferences, resetUserPreferences } from "@/lib/services/preferences";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const prefs = await getUserPreferences(auth.userId);
    return withNoStore(NextResponse.json(prefs));
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const prefs = await resetUserPreferences(auth.userId);
    return withNoStore(NextResponse.json({ reset: true, preferences: prefs }));
  } catch (err) {
    return toErrorResponse(err);
  }
}
