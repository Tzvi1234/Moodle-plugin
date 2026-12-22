import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { Connection, Env, Role } from "../env";
import { Moodle, MoodleError } from "../moodle/client";
import { decide, type Level } from "../moodle/policy";
import { now, open, seal, sha256 } from "../seal";
import { count } from "../stats";

const MAX_TEXT = 60_000;
const CONFIRM_TTL = 15 * 60;

export interface ToolSpec<S extends z.ZodRawShape> {
  title: string;
  description: string;
  input: S;
  /** "read" tools can never write. Others are hidden from read-only connections. */
  level: Exclude<Level, "blocked">;
  roles?: Role[];
  destructive?: boolean;
  /** For call_function: always offered, but what it runs may write and is gated by itself. */
  mayWrite?: boolean;
}

/** One request's connection, plus the rules every tool shares. */
export class Context {
  readonly moodle: Moodle;

  constructor(readonly server: McpServer, readonly env: Env, readonly conn: Connection, readonly origin: string) {
    this.moodle = new Moodle(conn, (fn) => count(env, fn));
  }

  tool<S extends z.ZodRawShape>(name: string, spec: ToolSpec<S>, run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>): void {
    if (spec.roles && !spec.roles.includes(this.conn.role)) return;
    if (spec.level !== "read" && this.conn.approval === "readonly") return;
    const handler = async (args: any): Promise<CallToolResult> => {
      try {
        const value = await run(args);
        return isResult(value) ? value : text(value);
      } catch (e) {
        if (!(e instanceof MoodleError)) { console.error("tool failed", name, e instanceof Error ? e.name : "error"); return failure("Something went wrong inside Kampus. Try again."); }
        return failure(e.expired ? "The user's Moodle connection has ended. Ask them to disconnect Kampus and connect it again." : `Moodle: ${e.message} (${e.code})`);
      }
    };
    this.server.registerTool(name, {
      title: spec.title, description: spec.description, inputSchema: spec.input,
      annotations: { title: spec.title, readOnlyHint: spec.level === "read" && !spec.mayWrite, destructiveHint: !!spec.destructive, openWorldHint: false },
    } as any, handler as any);
  }

  /**
   * Call before any change. Returns null when it may run now, or an answer for the agent that asks
   * for the user's approval. The approval code is bound to this user, action and exact arguments,
   * so a changed request needs a new one.
   */
  async gate(level: Level, action: string, args: unknown, summary: unknown, approval_code?: string): Promise<CallToolResult | null> {
    const decision = decide(level, this.conn.approval);
    if (decision === "run") return null;
    if (decision === "deny") {
      return failure(level === "blocked" ? "Kampus does not allow this function, because it hands out credentials or bypasses approvals." : "This connection is read only. The user can reconnect Kampus and choose otherwise.");
    }
    if (decision === "page") return failure("Only the user can do this, with a click. Use finish_quiz to get the link.");
    const fingerprint = await sha256(JSON.stringify([this.conn.site, this.conn.userid, action, args]));
    if (approval_code) {
      if ((await open<string>(this.env, "confirm", approval_code)) === fingerprint) return null;
      return failure("The approval code has expired or belongs to a different request. Call again without it to get a new one.");
    }
    return text({
      status: "approval_required",
      about_to: summary,
      next: "NOT done yet. Show the user exactly what will happen and ask. Only after they agree in this chat, call again with the same arguments plus approval_code. Never approve on their behalf.",
      approval_code: await seal(this.env, "confirm", fingerprint, CONFIRM_TTL),
    });
  }

  /** Moodle timestamps as the user's local time, or null for "not set". */
  when(ts: unknown): string | null {
    const n = Number(ts);
    if (!n || !Number.isFinite(n)) return null;
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
      timeZone: this.conn.tz, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(n * 1000)).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} (${p.weekday}, ${this.conn.tz})`;
  }

  now = now;
}

/** Splits long answers; the agent asks for the rest with `offset`. */
export function text(value: unknown, offset = 0): CallToolResult {
  const full = typeof value === "string" ? value : JSON.stringify(value);
  const part = full.slice(offset, offset + MAX_TEXT), end = offset + part.length;
  const more = end < full.length ? `\n\n[cut at ${end} of ${full.length} characters]` : "";
  return { content: [{ type: "text", text: part + more }] };
}

export const failure = (message: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: message }] });
const isResult = (v: unknown): v is CallToolResult => !!v && typeof v === "object" && Array.isArray((v as any).content) && (v as any).content.every((c: any) => c?.type);

/** Runs tasks a few at a time: Moodle servers and Workers both limit parallel requests. */
export async function pool<T, R>(items: T[], run: (item: T) => Promise<R>, size = 5): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await run(items[i]!); }
  }));
  return out;
}

export const errorText = (e: unknown) => (e instanceof MoodleError ? e.message : "failed");
