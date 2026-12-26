// The bridge attaches a short-lived bearer token. Only a deployment setting
// or a local loopback origin may determine its destination.
export function mcpEndpoint(requestUrl: string, env: Record<string,string | undefined> = process.env) {
  const incoming = new URL(requestUrl);
  if (!env.VERCEL && ["localhost","127.0.0.1","[::1]"].includes(incoming.hostname)
      && ["http:","https:"].includes(incoming.protocol)) {
    return incoming.origin + "/mcp";
  }
  const configured = env.NEXT_PUBLIC_APP_URL?.trim();
  const error = new Error("Configure NEXT_PUBLIC_APP_URL with the deployed HTTPS origin.");
  if (!configured || !/^https:\/\//i.test(configured)) throw error;
  let url: URL;
  try { url = new URL(configured); } catch { throw error; }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw error;
  return url.origin + "/mcp";
}
