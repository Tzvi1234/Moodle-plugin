import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** Needs a site from test/moodle/setup.sh. MOODLE_SEED points at the JSON it printed. */
export const seed = JSON.parse(readFileSync(process.env.MOODLE_SEED!, "utf8")) as { wwwroot: string; course: number; tokens: Record<string, string> };

export async function startKampus(port: number): Promise<{ url: string; stop: () => void; log: () => string }> {
  let out = "";
  const key = randomBytes(32).toString("base64");
  // KAMPUS_RUNTIME=node tests the Vercel build (npm run build:vercel first) instead of the Worker.
  const child: ChildProcess = process.env.KAMPUS_RUNTIME === "node" ? spawn("node", ["test/integration/node-server.mjs", String(port)], { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, KAMPUS_KEY: key, DEV_ALLOW_LOCAL: "1" } }) : spawn("npx", ["wrangler", "dev", "--port", String(port), "--inspector-port", "0", "--persist-to", mkdtempSync(join(tmpdir(), "kampus-")), "--var", `KAMPUS_KEY:${key}`, "--var", "DEV_ALLOW_LOCAL:1"], { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } });
  child.stdout!.on("data", (d) => (out += d)); child.stderr!.on("data", (d) => (out += d));
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return { url, log: () => out, stop: () => { try { process.kill(-child.pid!, "SIGTERM"); } catch { /* already gone */ } } };
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Kampus did not start:\n" + out);
}

/** A browser's cookie jar, just enough to log in to Moodle. */
class Browser {
  private jar = new Map<string, string>();
  async go(url: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(url, { ...init, redirect: "manual", headers: { ...(init.headers as object), cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const c of res.headers.getSetCookie()) { const [k, ...v] = c.split(";")[0]!.split("="); this.jar.set(k!, v.join("=")); }
    return res;
  }
}

export const unescape = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, "&");
export const hidden = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)![1]!;

/** Where the success page sends the user back to. */
export const returnAddress = (html: string) => unescape(/id="go" href="([^"]+)"/.exec(html)![1]!);

/** What the user does in Moodle: log in, open the launch address, copy the link's address. */
export async function copyLaunchLink(launch: string, username: string): Promise<string> {
  const b = new Browser();
  const form = await (await b.go(seed.wwwroot + "/login/index.php")).text();
  const logintoken = /name="logintoken" value="(\w+)"/.exec(form)![1]!;
  await b.go(seed.wwwroot + "/login/index.php", { method: "POST", body: new URLSearchParams({ username, password: username, logintoken }) });
  const html = await (await b.go(launch)).text();
  return /href="(moodlemobile:\/\/token=[^"]+)"/.exec(html)![1]!;
}

export interface Prefs { role?: string; approval?: string; lang?: string }
export const REDIRECT = "http://localhost:9999/callback";

export async function register(kampus: string, redirect = REDIRECT): Promise<string> {
  const r = await fetch(kampus + "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test agent", redirect_uris: [redirect] }) });
  return ((await r.json()) as any).client_id;
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export const authorizeUrl = (kampus: string, client: string, challenge: string, redirect = REDIRECT) =>
  `${kampus}/authorize?` + new URLSearchParams({ response_type: "code", client_id: client, redirect_uri: redirect, state: "st&1", code_challenge: challenge, code_challenge_method: "S256", resource: kampus + "/mcp" });

/** Opens the consent page and returns it with the cookie the browser would keep. */
export async function consent(kampus: string, client: string, challenge: string, redirect = REDIRECT) {
  const r = await fetch(authorizeUrl(kampus, client, challenge, redirect));
  return { html: await r.text(), headers: { cookie: (r.headers.get("set-cookie") ?? "").split(";")[0]! } };
}

/** The whole connection as a person and an agent do it. Returns the token answer. */
export async function connectAccount(kampus: string, username: string, prefs: Prefs = {}): Promise<{ access_token: string; refresh_token: string; expires_in: number; client: string }> {
  const client = await register(kampus), { verifier, challenge } = pkce();
  const { html: start, headers } = await consent(kampus, client, challenge);
  const second = await (await fetch(kampus + "/connect", { method: "POST", headers, body: new URLSearchParams({ req: hidden(start, "req"), lang: prefs.lang ?? "en", tz: "Asia/Jerusalem", site: seed.wwwroot + "/my/", role: prefs.role ?? "student", approval: prefs.approval ?? "sensitive" }) })).text();
  const link = await copyLaunchLink(unescape(/href="([^"]*launch\.php[^"]*|[^"]*launch&#46;php[^"]*)"/.exec(second)![1]!), username);
  const done = await fetch(kampus + "/finish", { method: "POST", headers, body: new URLSearchParams({ flow: hidden(second, "flow"), link }), redirect: "manual" });
  const to = new URL(returnAddress(await done.text()));
  if (to.searchParams.get("state") !== "st&1" || to.searchParams.get("iss") !== kampus) throw new Error("bad redirect " + to.origin);
  const r = await fetch(kampus + "/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: client, code: to.searchParams.get("code")!, code_verifier: verifier, redirect_uri: REDIRECT }) });
  if (!r.ok) throw new Error(await r.text());
  return { ...((await r.json()) as any), client };
}

export interface Agent { call: (name: string, args?: object) => Promise<any>; raw: (name: string, args?: object) => Promise<any>; tools: () => Promise<any[]> }

export async function agent(kampus: string, access: string): Promise<Agent> {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(kampus + "/mcp"), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  const raw = (name: string, args: object = {}) => c.callTool({ name, arguments: args as any }) as Promise<any>;
  return {
    raw, tools: async () => (await c.listTools()).tools,
    call: async (name, args) => {
      const r = await raw(name, args), t = r.content.map((x: any) => x.text ?? "").join("\n");
      if (r.isError) throw new Error(t);
      try { return JSON.parse(t); } catch { return t; }
    },
  };
}

/** Calls once, checks that nothing ran, then repeats with the user's approval. */
export async function approve(a: Agent, name: string, args: object): Promise<any> {
  const first = await a.call(name, args);
  if (first.status !== "approval_required") throw new Error("Expected an approval request, got " + JSON.stringify(first));
  return a.call(name, { ...args, approval_code: first.approval_code });
}
