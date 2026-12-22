import { createHash } from "node:crypto";
import type { Env } from "../env";
import { readJson } from "../read";

export type SiteProblem = "bad_url" | "unreachable" | "not_moodle" | "mobile_off";
export class SiteError extends Error {
  constructor(public problem: SiteProblem) { super(problem); }
}

/** Turns what a person typed or pasted into a site root. Only public https hosts are accepted. */
export function normalizeSite(input: string, allowLocal = false): string {
  let text = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "https://" + text;
  let url: URL;
  try { url = new URL(text); } catch { throw new SiteError("bad_url"); }
  const host = url.hostname.toLowerCase();
  const local = allowLocal && host === "localhost";
  if (!local) {
    if (url.protocol === "http:") { url.protocol = "https:"; }
    const isName = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host);
    const isInternal = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid|onion)$/.test(host);
    if (url.protocol !== "https:" || !isName || isInternal || url.port) throw new SiteError("bad_url");
  }
  if (url.username || url.password) throw new SiteError("bad_url");
  // Drop the page part of a copied address: Moodle may live in a sub-folder, its pages never end the root.
  const path = url.pathname
    .replace(/\/(login|my|course|user|mod|admin|calendar|message|grade|local|auth|theme|blocks?|report|enrol|webservice)(\/.*)?$/i, "")
    .replace(/\/[^/]*\.php$/i, "")
    .replace(/\/+$/, "");
  return url.origin + path;
}

export interface SiteInfo { root: string; roots: string[]; name: string }

/** Asks the site, without a login, whether it is a Moodle that lets the mobile service in. */
export async function inspectSite(env: Env, input: string): Promise<SiteInfo> {
  const allowLocal = env.DEV_ALLOW_LOCAL === "1";
  const site = normalizeSite(input, allowLocal);
  let res: Response;
  try {
    res = await fetch(site + "/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ index: 0, methodname: "tool_mobile_get_public_config", args: {} }]),
      signal: AbortSignal.timeout(15_000),
    });
  } catch { throw new SiteError("unreachable"); }
  if (res.status >= 500) throw new SiteError("unreachable");
  let data: any;
  try { data = (await readJson(res, 1_000_000))?.[0]?.data; } catch { throw new SiteError("not_moodle"); }
  if (typeof data?.wwwroot !== "string") throw new SiteError("not_moodle");
  if (!Number(data.enablewebservices) || !Number(data.enablemobilewebservice)) throw new SiteError("mobile_off");
  // Moodle knows its own canonical address, and the login link's signature is computed from it.
  const root = normalizeSite(String(data.httpswwwroot || data.wwwroot), allowLocal);
  // The link's signature may be made from either spelling (http or https) of this same root. A root of any
  // other site must not count, or a fake site could collect a link that a real Moodle signed.
  const roots = [...new Set([String(data.wwwroot), String(data.httpswwwroot || data.wwwroot)])]
    .filter((r) => { try { return normalizeSite(r, allowLocal) === root; } catch { return false; } });
  return { root, roots, name: String(data.sitename || root) };
}

export function launchUrl(root: string, passport: string): string {
  // Sites that allow any scheme then make a link that no installed app grabs. Others use their own regardless.
  const q = new URLSearchParams({ service: "moodle_mobile_app", passport, urlscheme: "kampus", confirmed: "1" });
  return `${root}/admin/tool/mobile/launch.php?${q}`;
}

export type LinkProblem = "not_a_link" | "wrong_link";

/** What a link made by this attempt starts with. */
export const linkSignatures = (roots: string[], passport: string) => roots.map((r) => createHash("md5").update(r + passport).digest("hex"));

/**
 * Reads the token out of the moodlemobile:// link. The link carries md5(site root + passport), which
 * proves it was created by this very connection attempt and not taken from another page or person.
 */
export function readLaunchLink(text: string, roots: string[], passport: string): { token: string } | { problem: LinkProblem } {
  const match = /[a-z][a-z0-9+.-]*:\/\/token=([A-Za-z0-9+/=_%-]+)/i.exec(text.trim());
  if (!match) return { problem: "not_a_link" };
  let parts: string[];
  try {
    parts = atob(decodeURIComponent(match[1]!).replace(/-/g, "+").replace(/_/g, "/")).split(":::");
  } catch { return { problem: "not_a_link" }; }
  const [signature, token] = parts;
  if (!token || !/^[A-Za-z0-9]{16,128}$/.test(token)) return { problem: "not_a_link" };
  const valid = linkSignatures(roots, passport).includes(signature!);
  return valid ? { token } : { problem: "wrong_link" };
}
