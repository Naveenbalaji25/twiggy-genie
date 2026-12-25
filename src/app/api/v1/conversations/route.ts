import { NextResponse } from "next/server";
import { resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { toErrorResponse } from "@/lib/domain/errors";
import { listConversations } from "@/lib/services/conversations";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const conversations = await listConversations(auth.userId);
    return withNoStore(NextResponse.json({ conversations }));
  } catch (err) {
    return toErrorResponse(err);
  }
}
