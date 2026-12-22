import type { Env } from "./env";

/**
 * Kampus may be served under a path of another site, such as https://example.com/apps/kampus, which passes
 * those requests on. PUBLIC_URL holds that address. It is configured, never taken from a request header, because
 * a proxy may hide the address the user sees and anyone can send a header.
 */
export interface Place { base: string; path: string }

const WELL_KNOWN = /^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server)(\/.*)$/;

export function placeOf(url: URL, env: Env): Place {
  const { pathname: path, origin } = url;
  if (env.PUBLIC_URL) {
    const base = env.PUBLIC_URL.replace(/\/+$/, ""), prefix = new URL(base).pathname.replace(/\/$/, "");
    if (!prefix) return { base, path };
    if (path === prefix || path.startsWith(prefix + "/")) return { base, path: path.slice(prefix.length) || "/" };
    // RFC 8414 and RFC 9728 put the path of the issuer or resource after the well-known name.
    const [, name, rest] = WELL_KNOWN.exec(path) ?? [];
    if (rest === prefix || rest === prefix + "/mcp") return { base, path: `/.well-known/${name}${rest.slice(prefix.length)}` };
  }
  return { base: origin, path };
}

/** Where the description of the MCP endpoint stands. */
export function resourceMetadata(base: string): string {
  const u = new URL(base);
  return `${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/$/, "")}/mcp`;
}
