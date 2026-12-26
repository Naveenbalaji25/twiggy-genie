import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getPublicEnv } from "@/lib/env";

/**
 * Next.js 16 Proxy (replaces deprecated middleware.ts).
 * Refreshes Supabase Auth session cookies on page requests and protects
 * `/profile` by redirecting unauthenticated visitors to `/login`.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  // Skip session refresh safely if public env vars aren't configured yet
  let env;
  try {
    env = getPublicEnv();
  } catch {
    return response;
  }

  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    }
  );

  // Always verify user server-side with getUser() (never getSession())
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const protectedPrefixes = ["/profile", "/chat", "/cart", "/checkout", "/orders", "/settings"];
  const isProtected = protectedPrefixes.some((p) => request.nextUrl.pathname.startsWith(p));

  if (isProtected && !user) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

export const config = {
  matcher: [
    "/profile/:path*",
    "/chat/:path*",
    "/cart/:path*",
    "/checkout/:path*",
    "/orders/:path*",
    "/settings/:path*",
    "/login",
    "/signup",
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|images/|api/|mcp(?:$|/)).*)",
  ],
};
