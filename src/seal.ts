import type { Env } from "./env";

/**
 * Sealed values are how Kampus works without a database: AES-256-GCM encrypted, authenticated and
 * expiring payloads that only this server can read. Each kind has its own derived key, so a value
 * sealed for one purpose can never be used for another.
 */
export type Kind = "client" | "request" | "flow" | "code" | "access" | "refresh" | "confirm" | "file" | "bundle" | "upload" | "finish";

const keys = new Map<string, Promise<CryptoKey>>();

function keyFor(secret: string, kind: Kind): Promise<CryptoKey> {
  const id = kind + "\0" + secret;
  let key = keys.get(id);
  if (!key) {
    key = (async () => {
      const base = await crypto.subtle.importKey("raw", utf8(secret), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: utf8("kampus:v1:" + kind) },
        base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
      );
    })();
    keys.set(id, key);
  }
  return key;
}

function secrets(env: Env): string[] {
  const list = (env.KAMPUS_KEY ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length || list.some((s) => s.length < 32)) throw new Error("KAMPUS_KEY must be set to at least 32 characters");
  return list;
}

export async function seal(env: Env, kind: Kind, value: unknown, ttlSeconds: number | null): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const exp = ttlSeconds === null ? null : now() + ttlSeconds;
  const data = utf8(JSON.stringify([exp, value]));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(secrets(env)[0]!, kind), data);
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), 12);
  return toB64url(out);
}

/** Returns the payload, or null when the value is forged, of another kind, or expired. */
export async function open<T>(env: Env, kind: Kind, text: string | null | undefined): Promise<T | null> {
  if (!text || text.length > 16_000 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  let raw: ReturnType<typeof fromB64url>;
  try { raw = fromB64url(text); } catch { return null; }
  if (raw.length < 29) return null;
  for (const secret of secrets(env)) {
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await keyFor(secret, kind), raw.slice(12));
      const [exp, value] = JSON.parse(new TextDecoder().decode(plain)) as [number | null, T];
      return exp !== null && exp <= now() ? null : value;
    } catch {
      // Not sealed with this secret: try the next one.
    }
  }
  return null;
}

export const now = () => Math.floor(Date.now() / 1000);
export const utf8 = (s: string) => new TextEncoder().encode(s);

export function toB64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

export async function sha256(text: string): Promise<string> {
  return toB64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text))));
}
