import { textToHtml } from "../html";
import { MoodleError, type Moodle } from "./client";

export interface Assignment {
  id: number; cmid: number; course: number; courseName: string; name: string; intro: string; due: number; cutoff: number; opens: number; maxGrade: number;
  acceptsText: boolean; acceptsFiles: boolean; maxFiles: number; drafts: boolean; statement?: string; attachments: { name: string; url: string }[];
}

export async function assignments(moodle: Moodle, courses?: number[]): Promise<Assignment[]> {
  const data = await moodle.call("mod_assign_get_assignments", courses?.length ? { courseids: courses } : {});
  return (data.courses ?? []).flatMap((c: any) => (c.assignments ?? []).map((a: any): Assignment => {
    const config = (plugin: string, name: string) => a.configs?.find((x: any) => x.subtype === "assignsubmission" && x.plugin === plugin && x.name === name)?.value;
    return {
      id: a.id, cmid: a.cmid, course: c.id, courseName: c.fullname, name: a.name, intro: a.intro ?? "",
      due: a.duedate, cutoff: a.cutoffdate, opens: a.allowsubmissionsfromdate, maxGrade: a.grade,
      acceptsText: config("onlinetext", "enabled") === "1", acceptsFiles: config("file", "enabled") === "1", maxFiles: Number(config("file", "maxfilesubmissions") ?? 0),
      drafts: !!a.submissiondrafts, ...(a.requiresubmissionstatement ? { statement: a.submissionstatement || "This submission is my own work." } : {}),
      attachments: (a.introattachments ?? []).map((f: any) => ({ name: f.filename, url: f.fileurl })),
    };
  }));
}

export async function findAssignment(moodle: Moodle, id: number, course?: number): Promise<Assignment> {
  const found = (await assignments(moodle, course ? [course] : undefined)).find((a) => a.id === id);
  if (!found) throw new MoodleError("notfound", `There is no assignment ${id}. Use the assignment_id from list_assignments, not the cmid.`);
  return found;
}

export interface Submission { status: string; text: string; files: { name: string; url: string; size: number; modified: number }[] }

export function readSubmission(sub: any): Submission {
  const plugin = (type: string) => sub?.plugins?.find((p: any) => p.type === type);
  return {
    status: sub?.status ?? "new",
    text: plugin("onlinetext")?.editorfields?.find((f: any) => f.name === "onlinetext")?.text ?? "",
    files: (plugin("file")?.fileareas ?? []).flatMap((a: any) => a.files ?? []).map((f: any) => ({ name: f.filename, url: f.fileurl, size: f.filesize, modified: f.timemodified })),
  };
}

export interface SubmitOptions {
  assign: number; course: number; text?: string; draft?: number; replaceFiles?: boolean; finalize: boolean; acceptStatement?: boolean;
}

/**
 * Saves a submission without losing what is already there. Moodle replaces the whole submission on
 * each save, so whatever the caller did not mention (text or earlier files) is read and sent again.
 */
export async function submitAssignment(moodle: Moodle, o: SubmitOptions): Promise<{ submitted: boolean; files: string[] }> {
  const a = await findAssignment(moodle, o.assign, o.course);
  if (o.text !== undefined && !a.acceptsText) throw new MoodleError("notext", "This assignment does not accept text, only files");
  if (o.draft && !a.acceptsFiles) throw new MoodleError("nofiles", "This assignment does not accept files, only text");
  if (a.drafts && o.finalize && a.statement && !o.acceptStatement) throw new MoodleError("statement", `The user must accept this statement first: ${a.statement}`);

  const { submission: old } = await mySubmission(moodle, a.id);
  if (o.text !== undefined || o.draft || o.replaceFiles) {
    const plugindata: Record<string, unknown> = {};
    if (a.acceptsText) plugindata.onlinetext_editor = { text: o.text !== undefined ? textToHtml(o.text) : old.text, format: 1, itemid: 0 };
    if (a.acceptsFiles) {
      let draft = o.draft ?? 0;
      if (!o.replaceFiles) {
        const fresh = new Set(draft ? await draftFiles(moodle, draft) : []);
        for (const f of old.files) {
          if (fresh.has(f.name)) continue; // a new file with the same name wins
          draft = await moodle.upload(f.name, await (await moodle.file(f.url)).blob(), draft);
        }
      }
      if (!draft) draft = Number((await moodle.call("core_files_get_unused_draft_itemid")).itemid);
      plugindata.files_filemanager = draft;
    }
    // Copying files takes time. If the user changed the submission meanwhile, saving would undo that.
    const { submission: current } = await mySubmission(moodle, a.id);
    if (JSON.stringify(current.files) !== JSON.stringify(old.files) || current.text !== old.text) {
      throw new MoodleError("changed", "The submission was changed on Moodle in the meantime, so nothing was saved. Look at it again and retry.");
    }
    const warnings = await moodle.call<any[]>("mod_assign_save_submission", { assignmentid: a.id, plugindata });
    if (warnings?.length) throw new MoodleError("notsaved", warnings.map((w) => w.message ?? w.item).join("; "));
  }
  if (a.drafts && o.finalize) {
    const warnings = await moodle.call<any[]>("mod_assign_submit_for_grading", { assignmentid: a.id, acceptsubmissionstatement: !!o.acceptStatement });
    if (warnings?.length) throw new MoodleError("notsubmitted", warnings.map((w) => w.message ?? w.item).join("; "));
  }
  // Report what Moodle now holds, not what we meant to send.
  const { submission: saved } = await mySubmission(moodle, a.id);
  return { submitted: saved.status === "submitted", files: saved.files.map((f) => f.name) };
}

/** The user's current submission and the due date that applies to them, extension included. */
export async function mySubmission(moodle: Moodle, assignid: number): Promise<{ submission: Submission; extension: number }> {
  const last = (await moodle.call("mod_assign_get_submission_status", { assignid })).lastattempt;
  return { submission: readSubmission(last?.submission ?? last?.teamsubmission), extension: Number(last?.extensionduedate ?? 0) };
}

export async function draftFiles(moodle: Moodle, itemid: number): Promise<string[]> {
  const data = await moodle.call("core_files_get_files", { contextid: -1, contextlevel: "user", instanceid: (await moodle.call("core_webservice_get_site_info")).userid, component: "user", filearea: "draft", itemid, filepath: "/", filename: "" });
  return (data.files ?? []).filter((f: any) => !f.isdir).map((f: any) => f.filename);
}
