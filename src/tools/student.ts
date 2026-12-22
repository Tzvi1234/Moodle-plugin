import { z } from "zod";
import { finishLink, uploadLink } from "../files";
import { htmlToText } from "../html";
import { draftFiles, findAssignment, mySubmission, submitAssignment } from "../moodle/assign";
import { MoodleError } from "../moodle/client";
import { readQuestion } from "../moodle/quiz";
import type { Context } from "./context";

const code = z.string().optional().describe("Only after the user agreed: the code from the approval_required answer");
const MAX_INLINE = 5_000_000;

export function studentTools(c: Context): void {
  const { moodle, conn } = c;
  const roles = ["student" as const];

  // ---------- submissions ----------

  c.tool("create_upload_link", {
    title: "Upload link", level: "routine", roles,
    input: { assignment_id: z.number().int().positive().optional().describe("For the user: a page where they choose files and submit this assignment themselves") },
    description: "Two uses. With assignment_id: a page for the user, when the files are on their device. Without: an address where YOU can put a file you have, if you can run HTTP requests: POST the raw bytes to <link>/file?name=<file name> and get a draft_id for submit_assignment (add &draft_id= to put more files together).",
  }, async ({ assignment_id }) => {
    if (!assignment_id) return { post_files_to: (await uploadLink(c.env, c.origin, conn)) + "/file?name=FILE_NAME", valid_minutes: 60 };
    const a = await findAssignment(moodle, assignment_id);
    if (!a.acceptsFiles) throw new MoodleError("nofiles", "This assignment accepts text only. Use submit_assignment");
    return { give_user_this_link: await uploadLink(c.env, c.origin, conn, { assign: a.id, course: a.course, name: a.name, ...(a.statement ? { statement: a.statement } : {}) }), valid_minutes: 60 };
  });

  c.tool("submit_assignment", {
    title: "Submit assignment", level: "sensitive", roles,
    input: {
      assignment_id: z.number().int().positive(),
      text: z.string().max(200_000).optional().describe("Online text answer"),
      files: z.array(z.object({ name: z.string().min(1).max(200), text: z.string().optional().describe("Content of a text file"), base64: z.string().optional().describe("Content of any other file") })).max(20).optional().describe("Small files you hold (5 MB together). For bigger ones use create_upload_link"),
      draft_id: z.number().int().positive().optional().describe("Files already sent through create_upload_link"),
      replace_files: z.boolean().default(false).describe("true removes files submitted earlier; otherwise they are kept"),
      final: z.boolean().default(true).describe("false saves a draft where the assignment allows drafts"),
      accept_statement: z.boolean().default(false).describe("true only if the user accepted the assignment's statement"),
      approval_code: code,
    },
    description: "Submit the user's work: text, files or both. If the files are on the user's device, use create_upload_link instead.",
  }, async ({ approval_code, ...a }) => {
    const info = await findAssignment(moodle, a.assignment_id);
    if (a.files?.length && a.draft_id) throw new MoodleError("both", "Use either files or draft_id");
    if (a.text === undefined && !a.files?.length && !a.draft_id && !(info.drafts && a.final)) throw new MoodleError("missing", "Nothing to submit: give text, files or draft_id");
    const ready = (a.files ?? []).map((f) => {
      const name = f.name.replace(/[\\/\p{C}]/gu, "_");
      if ((f.text === undefined) === (f.base64 === undefined)) throw new MoodleError("badfile", `${name}: give either text or base64`);
      let bytes: Uint8Array<ArrayBuffer>;
      if (f.text !== undefined) bytes = new Uint8Array(new TextEncoder().encode(f.text));
      else try { bytes = Uint8Array.from(atob(f.base64!.replace(/\s/g, "")), (x) => x.charCodeAt(0)); } catch { throw new MoodleError("badfile", `${name}: the base64 is damaged`); }
      return { name, bytes };
    });
    if (ready.reduce((s, f) => s + f.bytes.length, 0) > MAX_INLINE) throw new MoodleError("toolarge", "The files are larger than 5 MB together. Use create_upload_link");
    if (new Set(ready.map((f) => f.name)).size !== ready.length) throw new MoodleError("badfile", "Two files have the same name");
    if (a.replace_files && !info.acceptsFiles) throw new MoodleError("nofiles", "This assignment does not accept files");
    const [{ submission: earlier, extension }, incoming] = await Promise.all([mySubmission(moodle, info.id), a.draft_id ? draftFiles(moodle, a.draft_id) : ready.map((f) => f.name)]);
    if (a.draft_id && !incoming.length) throw new MoodleError("nofiles", "That draft_id holds no files");
    const due = extension || info.due, before = earlier.files.map((f) => f.name);
    const removed = before.filter((n) => a.replace_files || incoming.includes(n));
    const ask = await c.gate("sensitive", "submit_assignment", a, {
      submit: info.name, course: info.courseName, due: c.when(due), late: due > 0 && due < c.now() ? true : undefined,
      text: a.text, replaces_earlier_text: a.text !== undefined && !!earlier.text || undefined,
      files: incoming, earlier_files_kept: before.filter((n) => !removed.includes(n)), earlier_files_removed_or_replaced: removed,
      result: info.drafts && !a.final ? "saved as a draft" : "submitted to the teacher", statement_to_accept: info.statement,
    }, approval_code);
    if (ask) return ask;
    let draft = a.draft_id;
    for (const f of ready) draft = await moodle.upload(f.name, f.bytes, draft ?? 0);
    const done = await submitAssignment(moodle, { assign: info.id, course: info.course, text: a.text, draft, replaceFiles: a.replace_files, finalize: a.final, acceptStatement: a.accept_statement });
    return { status: done.submitted ? "submitted" : "saved as draft", files_on_moodle: done.files };
  });

  // ---------- quizzes ----------

  const quizOf = async (quizId: number) => {
    const q = ((await moodle.call("mod_quiz_get_quizzes_by_courses")).quizzes ?? []).find((x: any) => x.id === quizId);
    if (!q) throw new MoodleError("notfound", `There is no quiz ${quizId}. Use the quiz_id from list_quizzes, not the cmid.`);
    return q;
  };
  const attemptsOf = async (quizId: number) => (await moodle.call("mod_quiz_get_user_attempts", { quizid: quizId, status: "all" })).attempts as any[] ?? [];
  const showAttempt = (x: any) => ({ attempt_id: x.id, number: x.attempt, state: x.state, started: c.when(x.timestart), finished: c.when(x.timefinish), points: x.sumgrades ?? undefined });
  const pageOf = async (attempt: number, page: number, password?: string) => moodle.call("mod_quiz_get_attempt_data", { attemptid: attempt, page, preflightdata: preflight(password) });
  const password = z.string().optional().describe("Only if the quiz asks for one");

  c.tool("get_quiz", {
    title: "Quiz details", level: "read", input: { quiz_id: z.number().int().positive() }, roles,
    description: "Rules, best grade and past attempts of one quiz.",
  }, async ({ quiz_id }) => {
    const [q, attempts, best, access] = await Promise.all([
      quizOf(quiz_id), attemptsOf(quiz_id),
      moodle.call("mod_quiz_get_user_best_grade", { quizid: quiz_id }).catch(() => null), moodle.call("mod_quiz_get_quiz_access_information", { quizid: quiz_id }).catch(() => null),
    ]);
    return { quiz_id, name: q.name, about: htmlToText(q.intro), opens: c.when(q.timeopen), closes: c.when(q.timeclose), graded: q.grade > 0, max_grade: q.grade, best_grade: best?.hasgrade ? best.grade : null, rules: access?.accessrules, blocked_because: access?.preventaccessreasons?.length ? access.preventaccessreasons : undefined, attempts: attempts.map(showAttempt) };
  });

  c.tool("review_quiz", {
    title: "Quiz results", level: "read", input: { attempt_id: z.number().int().positive() }, roles,
    description: "Questions, the user's answers, marks and feedback of a finished attempt, as far as the teacher allows. Good for studying mistakes.",
  }, async ({ attempt_id }) => {
    const r = await moodle.call("mod_quiz_get_attempt_review", { attemptid: attempt_id });
    return { grade: r.grade, attempt: showAttempt(r.attempt), feedback: r.additionaldata?.map((d: any) => `${htmlToText(d.title)}: ${htmlToText(d.content)}`), questions: (r.questions ?? []).map((q: any) => readQuestion(q).question) };
  });

  c.tool("start_quiz", {
    title: "Start quiz", level: "sensitive", roles, input: { quiz_id: z.number().int().positive(), password, approval_code: code },
    description: "Start an attempt, or continue one that is open. This may start a clock and use up one of a limited number of attempts. AI answers in a graded quiz may break the institution's rules: tell the user that before asking for approval.",
  }, async ({ approval_code, ...a }) => {
    const q = await quizOf(a.quiz_id);
    let attempt = (await attemptsOf(a.quiz_id)).find((x) => ["inprogress", "overdue"].includes(x.state));
    if (!attempt) {
      const ask = await c.gate("sensitive", "start_quiz", a, {
        start_quiz: q.name, minutes: q.timelimit ? q.timelimit / 60 : "no limit", attempts_allowed: q.attempts || "unlimited",
        warning: q.grade > 0 ? "This quiz counts for a grade. Using AI answers may be a disciplinary offence." : undefined,
      }, approval_code);
      if (ask) return ask;
      const r = await moodle.call("mod_quiz_start_attempt", { quizid: a.quiz_id, preflightdata: preflight(a.password) });
      if (!r.attempt?.id) throw new MoodleError("notstarted", (r.warnings ?? []).map((w: any) => w.message).join("; ") || "The quiz did not start");
      attempt = r.attempt;
    }
    return { attempt_id: attempt.id, pages: String(attempt.layout).split(",").filter((x) => x === "0").length, ends: c.when(Math.min(...[q.timelimit && attempt.timestart + q.timelimit, q.timeclose].filter((x) => x > 0))), next: "Read the questions with get_quiz_page" };
  });

  c.tool("get_quiz_page", {
    title: "Quiz questions", level: "read", roles, input: { attempt_id: z.number().int().positive(), page: z.number().int().min(0).default(0), password },
    description: "The questions on one page of an open attempt. Each has fields to answer with save_quiz_answers.",
  }, async ({ attempt_id, page, password: pw }) => {
    const d = await pageOf(attempt_id, page, pw);
    return { page, next_page: d.nextpage === -1 ? null : d.nextpage, questions: d.questions.map((q: any) => readQuestion(q).question) };
  });

  c.tool("save_quiz_answers", {
    title: "Save quiz answers", level: "sensitive", roles,
    input: {
      attempt_id: z.number().int().positive(), page: z.number().int().min(0).describe("The page these fields came from"),
      answers: z.array(z.object({ field: z.string().describe("Field name from get_quiz_page, e.g. q12:1_answer"), value: z.string().describe("For choice and select fields: the option's value, not its label") })).min(1).max(200),
      password, approval_code: code,
    },
    description: "Save answers in an open attempt, without finishing it. They can still be changed.",
  }, async ({ approval_code, ...a }) => {
    const data: { name: string; value: string }[] = [], shown: Record<string, string>[] = [];
    const answers = new Map(a.answers.map((x) => [x.field, x.value]));
    if (answers.size !== a.answers.length) throw new MoodleError("badfield", "The same field appears twice");
    for (const raw of (await pageOf(a.attempt_id, a.page, a.password)).questions) {
      const { question, hidden } = readQuestion(raw);
      const touched = question.fields.filter((f) => answers.has(f.name));
      if (!touched.length) continue;
      data.push(...hidden);
      for (const f of question.fields) {
        const value = answers.get(f.name) ?? f.current;
        if (answers.has(f.name) && f.options && !f.options.some((o) => o.value === value)) throw new MoodleError("badanswer", `${f.name} accepts only: ${f.options.map((o) => o.value).join(", ")}`);
        // Moodle expects every field of a question together, or it clears the missing ones.
        if (value !== undefined) data.push({ name: f.name, value });
        answers.delete(f.name);
      }
      for (const f of touched) {
        const v = a.answers.find((x) => x.field === f.name)!.value;
        shown.push({ question: question.number, ...(f.label ? { part: f.label } : {}), answer: f.options?.find((o) => o.value === v)?.label || v });
      }
    }
    if (answers.size) throw new MoodleError("badfield", `Not on page ${a.page}: ${[...answers.keys()].join(", ")}`);
    const ask = await c.gate("sensitive", "save_quiz_answers", a, { save_answers: shown }, approval_code);
    if (ask) return ask;
    const r = await moodle.call("mod_quiz_process_attempt", { attemptid: a.attempt_id, data, finishattempt: false, preflightdata: preflight(a.password) });
    return { saved: shown.length, state: r.state };
  });

  c.tool("finish_quiz", {
    title: "Finish quiz", level: "page", roles, input: { attempt_id: z.number().int().positive(), quiz_id: z.number().int().positive(), password },
    description: "Get the page where the user reviews and submits the whole attempt with a click. You cannot submit it: give them the link, and do not open it yourself.",
  }, async ({ attempt_id, quiz_id, password: pw }) => {
    const [q, s] = await Promise.all([quizOf(quiz_id), moodle.call("mod_quiz_get_attempt_summary", { attemptid: attempt_id, preflightdata: preflight(pw) })]);
    const total = s.questions.length, missing = s.questions.filter((x: any) => ["todo", "gaveup", "invalid"].includes(x.state));
    const answered = conn.lang === "he" ? `${total - missing.length} מתוך ${total} שאלות נענו` : `${total - missing.length} of ${total} questions answered`;
    return { give_user_this_link: await finishLink(c.env, c.origin, conn, { attempt: attempt_id, quiz: q.name, graded: q.grade > 0, answered }), answered: total - missing.length, total, unanswered: missing.map((x: any) => x.questionnumber ?? x.number ?? x.slot), valid_minutes: 60 };
  });
}

const preflight = (password?: string) => (password ? [{ name: "quizpassword", value: password }] : []);
