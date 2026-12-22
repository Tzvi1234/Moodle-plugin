import raw from "./catalog.json";

/** One parameter: t type, d description, o optional, v default, p object fields, i array item. */
export interface Param { t: string; d?: string; o?: 1; v?: unknown; p?: Record<string, Param>; i?: Param }
export interface Fn { type: string; desc: string; params: Record<string, Param> }

export const catalog = raw as unknown as Record<string, Fn>;

/** Compact, readable signature: { courseid: int, options?: [{ name: string }] } */
export function signature(params: Record<string, Param>): string {
  const show = (p: Param): string => {
    const base = p.t === "object" ? signature(p.p ?? {}) : p.t === "array" ? `[${show(p.i!)}]` : p.t;
    return base + (p.v !== undefined ? ` = ${JSON.stringify(p.v)}` : "") + (p.d && p.t !== "object" ? ` /* ${p.d} */` : "");
  };
  const fields = Object.entries(params).map(([k, p]) => `${k}${p.o ? "?" : ""}: ${show(p)}`);
  return fields.length ? `{ ${fields.join(", ")} }` : "{}";
}

/** Free-text search over names and descriptions, best matches first. */
export function searchCatalog(query: string, allowed: (name: string) => boolean): string[] {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  return Object.entries(catalog)
    .filter(([name]) => allowed(name))
    .map(([name, f]) => {
      const n = name.toLowerCase(), d = f.desc.toLowerCase();
      return { name, score: words.reduce((s, w) => s + (n.split("_").includes(w) ? 4 : n.includes(w) ? 3 : 0) + (d.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0 || !words.length)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .map((x) => x.name);
}
