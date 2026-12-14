export interface UpstreamUrls {
  accountUrl: string;
  workspaceUrl: string;
  intelligenceUrl: string;
}

export interface UpstreamTarget {
  baseUrl: string;
  isChat: boolean;
}

export function stripApiPrefix(rawUrl: string): { path: string; rawTarget: string } {
  const qIdx = rawUrl.indexOf("?");
  const fullPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  const query = qIdx === -1 ? "" : rawUrl.slice(qIdx);
  const stripped = fullPath.startsWith("/api") ? fullPath.slice(4) || "/" : fullPath;
  return {
    path: stripped,
    rawTarget: `${stripped}${query}`,
  };
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function resolveUpstream(path: string, urls: UpstreamUrls): UpstreamTarget | null {
  if (matchesPrefix(path, "/internal")) {
    return null;
  }
  if (matchesPrefix(path, "/auth") || matchesPrefix(path, "/billing")) {
    return { baseUrl: urls.accountUrl.replace(/\/$/, ""), isChat: false };
  }
  if (/^\/projects\/[^/]+\/chat$/.test(path) || matchesPrefix(path, "/usage")) {
    return { baseUrl: urls.intelligenceUrl.replace(/\/$/, ""), isChat: true };
  }
  if (matchesPrefix(path, "/projects")) {
    return { baseUrl: urls.workspaceUrl.replace(/\/$/, ""), isChat: false };
  }
  return null;
}

const PUBLIC_ROUTES: Array<{ method: string; path: string }> = [
  { method: "POST", path: "/auth/signup" },
  { method: "POST", path: "/auth/login" },
  { method: "GET", path: "/billing/plans" },
  { method: "POST", path: "/billing/webhook" },
];

export function isPublicGatewayRoute(method: string, strippedPath: string): boolean {
  const upper = method.toUpperCase();
  return PUBLIC_ROUTES.some((r) => r.method === upper && r.path === strippedPath);
}

export function isAuthRateLimitedRoute(method: string, rawUrl: string): boolean {
  if (method.toUpperCase() !== "POST") return false;
  const path = rawUrl.split("?")[0];
  return path === "/api/auth/signup" || path === "/api/auth/login";
}
