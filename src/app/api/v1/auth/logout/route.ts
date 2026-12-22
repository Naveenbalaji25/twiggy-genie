import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { withNoStore } from "@/lib/auth/session";
import { toErrorResponse } from "@/lib/domain/errors";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
    return withNoStore(NextResponse.json({ logged_out: true }));
  } catch (err) {
    return toErrorResponse(err);
  }
}
