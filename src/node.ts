import { lookup as dnsLookup } from "node:dns";
import type { IncomingMessage, ServerResponse } from "node:http";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Agent, buildConnector, setGlobalDispatcher } from "undici";
import type { Env } from "./env";
import app from "./index";

/** Runs Kampus on Node.js: Vercel, or any server behind an HTTPS proxy. */
const env: Env = { KAMPUS_KEY: process.env.KAMPUS_KEY ?? "", DEV_ALLOW_LOCAL: process.env.DEV_ALLOW_LOCAL, PUBLIC_URL: process.env.PUBLIC_URL, DESIGN_URL: process.env.DESIGN_URL };

const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(net, bits, "ipv4");
// Of IPv6 only 2000::/3 is public. 6to4 and NAT64 addresses can wrap a private IPv4 address.
const publicV6 = new BlockList(), wrapped = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
wrapped.addSubnet("2002::", 16, "ipv6");
wrapped.addSubnet("2001::", 32, "ipv6");

export function isPublic(address: string): boolean {
  const v = isIP(address);
  return v === 4 ? !inside.check(address, "ipv4") : v === 6 ? publicV6.check(address, "ipv6") && !wrapped.check(address, "ipv6") : false;
}

// The user types the Moodle address, and its name may point inside the network this runs in. Workers cannot
// reach such addresses, Node can. Checked while connecting, so a name cannot change its answer in between.
if (env.DEV_ALLOW_LOCAL !== "1") {
  const connect = buildConnector({ lookup: (host, options, done) => dnsLookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error, "", 0);
    const bad = found.length === 0 || found.some((a) => !isPublic(a.address));
    if (bad) return done(new Error("address not allowed"), "", 0);
    if ((options as { all?: boolean }).all) return (done as unknown as (e: null, a: typeof found) => void)(null, found);
    done(null, found[0]!.address, found[0]!.family);
  }) });
  setGlobalDispatcher(new Agent({ connect: (options, done) => {
    // Node does not look up an address that is already an IP.
    const host = options.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublic(host)) return done(new Error("address not allowed"), null);
    connect(options, done);
  } }));
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const first = (v: string | string[] | undefined) => String(v ?? "").split(",")[0]!.trim();
    const proto = first(req.headers["x-forwarded-proto"]) || "http", host = first(req.headers["x-forwarded-host"]) || req.headers.host;
    const headers = new Headers();
    for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : Readable.toWeb(req);
    const request = new Request(new URL(`${proto === "https" ? "https" : "http"}://${host}${req.url?.startsWith("/") ? req.url : "/"}`), { method: req.method, headers, body, duplex: "half" } as unknown as RequestInit);
    const out = await app.fetch(request, env);
    res.statusCode = out.status;
    out.headers.forEach((v, k) => { if (k !== "set-cookie") res.setHeader(k, v); });
    const cookies = (out.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
    if (cookies.length) res.setHeader("set-cookie", cookies);
    if (out.body && req.method !== "HEAD") await pipeline(Readable.fromWeb(out.body as never), res);
    else res.end();
  } catch (e) {
    console.error("request failed", e instanceof Error ? e.name : "error");
    if (!res.headersSent) { res.statusCode = 500; res.end("Something went wrong"); } else res.destroy();
  }
}
