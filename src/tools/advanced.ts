import { z } from "zod";
import guide from "../../skills/kampus/SKILL.md";
import { catalog, searchCatalog, signature } from "../moodle/catalog";
import { MoodleError } from "../moodle/client";
import { levelOf } from "../moodle/policy";
import { type Context, errorText, pool, text } from "./context";

const args = z.record(z.string(), z.unknown()).default({}).describe("Arguments by name, exactly as find_functions shows them");

/** The way to everything else Moodle can do. */
export function advancedTools(c: Context): void {
  const { moodle } = c;
  const siteFunctions = async () => new Set<string>(((await moodle.call("core_webservice_get_site_info")).functions ?? []).map((f: any) => f.name));

  c.tool("find_functions", {
    title: "Find Moodle functions", level: "read",
    input: { query: z.string().default("").describe("English words, e.g. 'glossary entry', or an exact function name. Empty lists all names") },
    description: "Search every function this user's Moodle offers (about 430: wiki, glossary, choice, feedback, lesson, workshop, groups, badges...). Returns what each does, its arguments and whether it needs approval. Use it when no other tool fits, then run it with call_function.",
  }, async ({ query }) => {
    const available = await siteFunctions(), ok = (n: string) => available.has(n) && levelOf(n) !== "blocked";
    const extra = [...available].filter((n) => !(n in catalog) && ok(n));
    if (!query.trim()) return { functions: [...available].filter(ok).sort() };
    const exact = query.trim().toLowerCase();
    const names = ok(exact) ? [exact] : [...extra.filter((n) => exact.split(/\s+/).every((w) => n.includes(w))), ...searchCatalog(query, ok)].slice(0, 12);
    return names.map((n) => ({ function: n, does: catalog[n]?.desc ?? "Added by this site; no description", kind: levelOf(n), arguments: catalog[n] ? signature(catalog[n].params) : "unknown" }));
  });

  c.tool("call_function", {
    title: "Call Moodle function", level: "read", mayWrite: true, destructive: true,
    input: { function: z.string().regex(/^[a-z][a-z0-9_]+$/), arguments: args, offset: z.number().int().min(0).default(0).describe("Continue a long answer from this character. Reads only"), approval_code: z.string().optional().describe("Only after the user agreed: the code from the approval_required answer") },
    description: "Run any Moodle function by name; look it up with find_functions first. Times are Unix seconds. Changes follow the user's approval settings.",
  }, async (a) => {
    const level = levelOf(a.function, a.arguments);
    const ask = await c.gate(level, a.function, a.arguments, { run: a.function, does: catalog[a.function]?.desc, with: a.arguments }, a.approval_code);
    if (ask) return ask;
    if (a.offset && level !== "read") throw new MoodleError("offset", "offset would run this change a second time");
    return text(await moodle.call(a.function, a.arguments), a.offset);
  });

  c.tool("read_many", {
    title: "Many reads at once", level: "read",
    input: { calls: z.array(z.object({ function: z.string().regex(/^[a-z][a-z0-9_]+$/), arguments: args })).min(1).max(25) },
    description: "Run up to 25 reading functions together, to collect a lot of information in one step. Refuses anything that makes changes.",
  }, async ({ calls }) => {
    const bad = calls.filter((x) => levelOf(x.function, x.arguments) !== "read");
    if (bad.length) throw new MoodleError("notread", `Not a reading function: ${bad.map((x) => x.function).join(", ")}`);
    return pool(calls, async (x) => {
      try { return { function: x.function, result: await moodle.call(x.function, x.arguments) }; } catch (e) { return { function: x.function, error: errorText(e) }; }
    });
  });

  c.tool("kampus_guide", {
    title: "Kampus guide", level: "read", input: {},
    description: "How to work well with this user's Moodle: which tool for which task, ids, files, approvals and bulk work. Read it once if you have no Kampus skill.",
  }, async () => text(guide.replace(/^---[\s\S]*?---\s*/, "")));
}
