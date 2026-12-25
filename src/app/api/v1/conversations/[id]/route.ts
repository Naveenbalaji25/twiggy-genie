import { NextResponse } from "next/server";
import { resolveAuthenticatedUser, withNoStore } from "@/lib/auth/session";
import { toErrorResponse } from "@/lib/domain/errors";
import { getConversationMessages } from "@/lib/services/conversations";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveAuthenticatedUser(request);
    const { id } = await context.params;
    const messages = await getConversationMessages(auth.userId, id);
    return withNoStore(NextResponse.json({ conversation_id: id, messages }));
  } catch (err) {
    return toErrorResponse(err);
  }
}
