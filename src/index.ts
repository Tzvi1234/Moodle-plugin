import { placeOf } from "./base";
import type { Env } from "./env";
import { bundlePage, download, finishPage, uploadAction, uploadPage } from "./files";
import { homePage } from "./home";
import { mcp } from "./mcp";
import { authenticate, authorize, connect, finish, protectedResource, register, serverMetadata, token, unauthorized } from "./oauth";
import { langOf, problem, say, useDesign } from "./page";

const CORS = {
  "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, www-authenticate", "access-control-max-age": "86400",
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      useDesign(env);
      const { path, base } = placeOf(new URL(req.url), env);
      const res = await route(req, env, path, base), step = /^\/(register|authorize|connect|finish|token|mcp)$/.exec(path)?.[1];
      // For finding out where a connection stops. Never an address, a user, a client or content.
      if (step) console.log(`${step} ${res.status}`);
      return res;
    } catch (e) {
      // The name only: messages could hold addresses or content.
      console.error("request failed", e instanceof Error ? e.name : "error");
      return new Response("Something went wrong", { status: 500, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    }
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env, path: string, base: string): Promise<Response> {
  const get = req.method === "GET" || req.method === "HEAD", post = req.method === "POST";

  if (path === "/mcp") {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const conn = await authenticate(req, env);
    if (!conn) return unauthorized(base);
    // Stateless: there is no session to stream from or to delete.
    if (!post) return new Response(null, { status: 405, headers: { ...CORS, allow: "POST" } });
    const res = await mcp(req, env, conn, base);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  }
  if (path.startsWith("/.well-known/") || path === "/register" || path === "/token") {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (get && /^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(path)) return protectedResource(base);
    if (get && path === "/.well-known/oauth-authorization-server") return serverMetadata(base);
    if (post && path === "/register") return register(req, env);
    if (post && path === "/token") return token(req, env, base);
    return new Response("Not found", { status: 404, headers: CORS });
  }
  if (get && path === "/authorize") return authorize(req, env, base);
  if (post && path === "/connect") return connect(req, env);
  if (post && path === "/finish") return finish(req, env, base);

  const link = /^\/([fduq])\/([A-Za-z0-9_-]+)(?:\/(file|submit))?$/.exec(path);
  if (link) {
    const [, kind, sealed, action] = link as unknown as [string, string, string, string?];
    if (kind === "f" && get && !action) return download(req, env, sealed);
    if (kind === "d" && get && !action) return bundlePage(req, env, sealed, base);
    if (kind === "u" && get && !action) return uploadPage(req, env, sealed);
    if (kind === "u" && post && action) return uploadAction(req, env, sealed, action);
    if (kind === "q" && (get || post) && !action) return finishPage(req, env, sealed);
  }
  const lang = langOf(req), t = say(lang);
  if (get && path === "/") {
    // The public address has a front page of its own.
    const elsewhere = env.PUBLIC_URL && new URL(env.PUBLIC_URL).origin !== new URL(base).origin;
    return elsewhere ? new Response(null, { status: 302, headers: { location: env.PUBLIC_URL!, "cache-control": "no-store" } }) : homePage(lang, base);
  }
  return problem(lang, t("העמוד לא נמצא", "Page not found"), "", 404);
}
