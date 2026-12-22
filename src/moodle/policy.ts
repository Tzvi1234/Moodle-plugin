import { catalog } from "./catalog";
import type { Args } from "./client";
import type { Approval } from "../env";

/**
 * read       changes nothing
 * routine    changes something small and personal (marks as read, own calendar event)
 * sensitive  others see it, it is graded, or it is hard to undo
 * page       only the user, by a click on a Kampus page
 * blocked    hands out credentials or would bypass these rules
 */
export type Level = "read" | "routine" | "sensitive" | "page" | "blocked";

const BLOCKED = new Set([
  "tool_mobile_call_external_functions", // runs other functions inside, unseen by this policy
  "tool_mobile_get_autologin_key", "tool_mobile_get_tokens_for_qr_login", // log a browser in as the user
  "core_calendar_get_calendar_export_token", "tiny_premium_get_api_key", // return keys
  "mod_lti_get_tool_launch_data", // a signed login to another system
]);

// Labelled "read" by Moodle, but they send data out or run whatever a plugin decides.
const NOT_READ = new Set(["tool_moodlenet_verify_webfinger", "tool_mobile_get_content"]);
// An event with nothing else set is seen by its owner alone. groupid or courseid would share it.
const OWN_EVENT = new Set(["name", "description", "format", "eventtype", "timestart", "timeduration", "repeats", "visible", "sequence"]);

// Everything not listed here is sensitive, including functions a future Moodle or a plugin adds.
const ROUTINE = [
  /_view_/, /_viewed$/, /_log_/, /favourite/, /_mark_.*read$/, /_(un)?mute_conversations$/,
  /_prepare_/, /_for_editing$/, /_fetch$/, /_set_read_state$/, /_get_unused_draft_itemid$/, /^core_question_update_flag$/,
  /^core_completion_update_activity_completion_status_manually$/,
];

export function levelOf(fn: string, args: Args = {}): Level {
  if (BLOCKED.has(fn)) return "blocked";
  if (fn === "mod_quiz_process_attempt" && (truthy(args.finishattempt) || truthy(args.timeup))) return "page";
  if (fn === "core_calendar_create_calendar_events") {
    const events = Array.isArray(args.events) ? args.events : Object.values((args.events ?? {}) as object);
    return events.length && events.every((e: any) => e && (e.eventtype ?? "user") === "user" && Object.keys(e).every((k) => OWN_EVENT.has(k))) ? "routine" : "sensitive";
  }
  if (ROUTINE.some((r) => r.test(fn)) && fn in catalog) return "routine";
  // A few functions are labelled "read" by Moodle although they write; the list above has caught those.
  return catalog[fn]?.type === "read" && !NOT_READ.has(fn) ? "read" : "sensitive";
}

export type Decision = "run" | "ask" | "page" | "deny";

export function decide(level: Level, approval: Approval): Decision {
  if (level === "blocked") return "deny";
  if (level === "read") return "run";
  if (approval === "readonly") return "deny";
  if (level === "page") return "page";
  if (approval === "all") return "ask";
  return approval === "sensitive" && level === "sensitive" ? "ask" : "run";
}

function truthy(v: unknown): boolean {
  return !(v === undefined || v === null || v === false || v === 0 || v === "" || v === "0");
}
