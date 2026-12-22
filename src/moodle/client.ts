import type { Connection } from "../env";
import { readJson } from "../read";

export class MoodleError extends Error {
  constructor(public code: string, message: string) { super(message); }
  get expired() { return this.code === "invalidtoken"; }
}

export type Args = Record<string, unknown>;

/**
 * Moodle's REST format: nested values become a[b][0]=c. Names are checked strictly: PHP rewrites odd
 * ones (" wsfunction" becomes wsfunction), which would let arguments replace the function that the
 * approval policy has just examined.
 */
export function flatten(args: Args): [string, string][] {
  const out: [string, string][] = [];
  const check = (k: string) => {
    if (!/^[A-Za-z0-9_]+$/.test(k)) throw new MoodleError("badargument", `Invalid argument name: ${JSON.stringify(k)}`);
  };
  for (const k of Object.keys(args)) {
    if (/^(wstoken|wsfunction|moodlews)/i.test(k)) throw new MoodleError("badargument", `Reserved argument name: ${k}`);
  }
  const walk = (key: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (typeof v === "boolean") out.push([key, v ? "1" : "0"]);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(`${key}[${i}]`, x));
    else if (typeof v === "object") for (const [k, x] of Object.entries(v)) { check(k); walk(`${key}[${k}]`, x); }
    else out.push([key, String(v)]);
  };
  for (const [k, v] of Object.entries(args)) { check(k); walk(k, v); }
  return out;
}

const SECRET_KEYS = new Set(["userprivateaccesskey", "privatetoken", "token", "wstoken", "autologinkey", "sesskey",
  // Shared secrets of activities, which Moodle shows to lecturers.
  "password", "guestpassword", "resourcekey", "servicesalt"]);

/** Removes credentials Moodle includes in ordinary answers, so they never reach an AI conversation. */
export function redact<T>(value: T, token: string): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      let s = token && v.includes(token) ? v.replaceAll(token, "[hidden]") : v;
      if (s.includes("sesskey")) s = s.replace(/(sesskey(?:=|"\s*:\s*"|"\s+value="))[A-Za-z0-9]+/g, "$1[hidden]");
      if (s.includes("tokenpluginfile.php/")) s = s.replace(/tokenpluginfile\.php\/[A-Za-z0-9]+/g, "webservice/pluginfile.php");
      if (/token=/.test(s)) s = s.replace(/([?&;](?:ws|auth)?token=)[A-Za-z0-9]+/g, "$1[hidden]");
      return s;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).filter(([k, x]) => !(SECRET_KEYS.has(k) && typeof x === "string")).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}

export class Moodle {
  constructor(private conn: Pick<Connection, "site" | "token" | "lang">, private onCall?: (fn: string) => void) {}

  get site() { return this.conn.site; }

  async call<T = any>(fn: string, args: Args = {}): Promise<T> {
    this.onCall?.(fn);
    const body = new URLSearchParams([
      ["wstoken", this.conn.token], ["wsfunction", fn], ["moodlewsrestformat", "json"], ["moodlewssettinglang", this.conn.lang],
      ...flatten(args),
    ]);
    const res = await this.post("/webservice/rest/server.php", body);
    let data: any;
    try { data = await readJson(res, 20_000_000); } catch { throw new MoodleError("badresponse", `Moodle answered with an unexpected page (HTTP ${res.status})`); }
    if (data && typeof data === "object" && "exception" in data) {
      throw new MoodleError(String(data.errorcode ?? "error"), String(redact(data.message ?? data.errorcode ?? "Moodle error", this.conn.token)));
    }
    return redact(data, this.conn.token) as T;
  }

  /** Whether an address is a file served by this site, i.e. one we may send the token to. */
  ownsFile(address: string): boolean { return this.filePath(address) !== null; }

  private filePath(address: string): string | null {
    if (!address.startsWith(this.conn.site + "/")) return null;
    let url: URL;
    try { url = new URL(address); } catch { return null; }
    // URL() has resolved any ../ by now, so check the result and not the text that was sent.
    const root = new URL(this.conn.site);
    const base = root.pathname.replace(/\/$/, "");
    if (url.origin !== root.origin || !url.pathname.startsWith(base + "/")) return null;
    const match = /^\/(?:webservice\/)?pluginfile\.php(\/.+)$/.exec(url.pathname.slice(base.length));
    return match ? "/webservice/pluginfile.php" + match[1] : null;
  }

  /** Fetches a file. The token travels in the body so that it stays out of access logs. */
  async file(address: string): Promise<Response> {
    const path = this.filePath(address);
    if (!path) throw new MoodleError("badfile", "That address is not a file on this Moodle site");
    const res = await this.post(path, new URLSearchParams({ token: this.conn.token }));
    if (!res.ok) throw new MoodleError("filenotfound", `Moodle did not return the file (HTTP ${res.status})`);
    if (/^application\/json/.test(res.headers.get("content-type") ?? "") && !/\.json$/i.test(path)) {
      const e = await res.json().catch(() => null) as any;
      throw new MoodleError(String(e?.errorcode ?? "filenotfound"), String(redact(e?.error ?? "Moodle did not return the file", this.conn.token)));
    }
    return res;
  }

  /** Puts one file in a draft area and returns that area's id. */
  async upload(name: string, content: Uint8Array<ArrayBuffer> | Blob, itemid = 0): Promise<number> {
    const form = new FormData();
    form.set("token", this.conn.token);
    form.set("filearea", "draft");
    form.set("itemid", String(itemid));
    form.set("file_1", content instanceof Blob ? content : new Blob([content]), name);
    const res = await this.post("/webservice/upload.php", form);
    const data = await res.json().catch(() => null) as any;
    if (!Array.isArray(data) || !data[0]?.itemid) {
      throw new MoodleError(String(data?.errorcode ?? "uploadfailed"), String(redact(data?.error ?? "Moodle refused the file", this.conn.token)));
    }
    return Number(data[0].itemid);
  }

  private async post(path: string, body: BodyInit): Promise<Response> {
    let res: Response;
    try {
      // Never follow a redirect: the body holds the token.
      res = await fetch(this.conn.site + path, { method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(60_000) });
    } catch { throw new MoodleError("unreachable", "The Moodle site did not answer. Try again in a moment."); }
    if (res.status >= 300 && res.status < 400) throw new MoodleError("redirected", "The Moodle site moved or is asking for a login page");
    return res;
  }
}
