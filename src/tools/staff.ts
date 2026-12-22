import { z } from "zod";
import { htmlToText, textToHtml } from "../html";
import { findAssignment, readSubmission } from "../moodle/assign";
import { MoodleError } from "../moodle/client";
import { type Context, errorText, pool } from "./context";

const code = z.string().optional().describe("Only after the user agreed: the code from the approval_required answer");
const id = z.number().int().positive();

/** For graders and lecturers. Moodle itself refuses anyone without the matching permission. */
export function staffTools(c: Context): void {
  const { moodle } = c;
  const staff = ["grader" as const, "teacher" as const], teacher = ["teacher" as const];

  c.tool("list_submissions", {
    title: "List submissions", level: "read", roles: staff,
    input: { assignment_id: id, only: z.enum(["all", "needs_grading", "missing"]).default("all") },
    description: "Everyone in an assignment: who submitted, when, and who still needs a grade.",
  }, async ({ assignment_id, only }) => {
    const a = await findAssignment(moodle, assignment_id);
    const [people, subs, flags] = await Promise.all([
      moodle.call<any[]>("mod_assign_list_participants", { assignid: a.id, groupid: 0, filter: "", includeenrolments: false }),
      moodle.call("mod_assign_get_submissions", { assignmentids: [a.id] }),
      moodle.call("mod_assign_get_user_flags", { assignmentids: [a.id] }).catch(() => null),
    ]);
    const extension = new Map<number, number>((flags?.assignments?.[0]?.userflags ?? []).map((f: any) => [f.userid, Number(f.extensionduedate)]));
    const last = new Map<number, any>();
    for (const s of subs.assignments?.[0]?.submissions ?? []) if (!last.has(s.userid) || s.attemptnumber > last.get(s.userid).attemptnumber) last.set(s.userid, s);
    const rows = people.map((p) => {
      const s = last.get(p.id), due = extension.get(p.id) || a.due;
      return { user_id: p.id, name: p.fullname, submitted: !!p.submitted, when: s?.status === "submitted" ? c.when(s.timemodified) : null, late: s?.status === "submitted" && due > 0 && s.timemodified > due ? true : undefined, extension: c.when(extension.get(p.id)) ?? undefined, needs_grading: !!p.requiregrading, files: s ? readSubmission(s).files.length : 0 };
    });
    return { assignment: a.name, due: c.when(a.due), max_grade: a.maxGrade, total: rows.length, submitted: rows.filter((r) => r.submitted).length, students: rows.filter((r) => (only === "all" ? true : only === "missing" ? !r.submitted : r.needs_grading)) };
  });

  c.tool("get_submissions", {
    title: "Read submissions", level: "read", roles: staff, input: { assignment_id: id, user_ids: z.array(id).min(1).max(20) },
    description: "The submitted text, file URLs (open them with read_files), current grade and feedback for up to 20 students at once.",
  }, ({ assignment_id, user_ids }) => pool(user_ids, async (userid) => {
    try {
      const s = await moodle.call("mod_assign_get_submission_status", { assignid: assignment_id, userid });
      const sub = readSubmission(s.lastattempt?.submission ?? s.lastattempt?.teamsubmission);
      return { user_id: userid, status: sub.status, text: htmlToText(sub.text) || undefined, files: sub.files.map(({ name, url, size }) => ({ name, url, size })), grade: s.feedback ? htmlToText(s.feedback.gradefordisplay) : null, feedback: htmlToText(s.feedback?.plugins?.find((p: any) => p.type === "comments")?.editorfields?.[0]?.text) || undefined };
    } catch (e) { return { user_id: userid, error: errorText(e) }; }
  }));

  c.tool("grade_submissions", {
    title: "Grade submissions", level: "sensitive", roles: staff,
    input: { assignment_id: id, grades: z.array(z.object({ user_id: id, grade: z.number().min(0), comment: z.string().max(20_000).optional() })).min(1).max(20), approval_code: code },
    description: "Save grades and written feedback for up to 20 students. The students can see them, and earlier grades and comments are replaced.",
  }, async ({ approval_code, ...a }) => {
    const info = await findAssignment(moodle, a.assignment_id);
    if (info.maxGrade < 0) throw new MoodleError("scale", "This assignment is graded with a scale. Use call_function mod_assign_save_grade with the scale position");
    if (new Set(a.grades.map((g) => g.user_id)).size !== a.grades.length) throw new MoodleError("twice", "The same student appears twice");
    const over = a.grades.find((g) => g.grade > info.maxGrade);
    if (over) throw new MoodleError("toohigh", `${over.grade} is above the maximum of ${info.maxGrade}`);
    const names = new Map((await moodle.call<any[]>("mod_assign_list_participants", { assignid: info.id, groupid: 0, filter: "", includeenrolments: false })).map((p) => [p.id, p.fullname]));
    const unknown = a.grades.filter((g) => !names.has(g.user_id));
    if (unknown.length) throw new MoodleError("notfound", `Not in this assignment: ${unknown.map((g) => g.user_id).join(", ")}`);
    const ask = await c.gate("sensitive", "grade_submissions", a, { grade: info.name, out_of: info.maxGrade, grades: a.grades.map((g) => ({ student: names.get(g.user_id), grade: g.grade, comment: g.comment })) }, approval_code);
    if (ask) return ask;
    return pool(a.grades, async (g) => {
      try {
        // Without a new comment, send the existing one back so that it is not erased.
        const old = g.comment === undefined ? (await moodle.call("mod_assign_get_submission_status", { assignid: info.id, userid: g.user_id })).feedback?.plugins?.find((p: any) => p.type === "comments")?.editorfields?.[0]?.text ?? "" : textToHtml(g.comment);
        await moodle.call("mod_assign_save_grade", { assignmentid: info.id, userid: g.user_id, grade: g.grade, attemptnumber: -1, addattempt: false, workflowstate: "", applytoall: false, plugindata: { assignfeedbackcomments_editor: { text: old, format: 1 }, files_filemanager: 0 } });
        return { student: names.get(g.user_id), saved: true };
      } catch (e) { return { student: names.get(g.user_id), error: errorText(e) }; }
    }, 3);
  });

  c.tool("extend_deadline", {
    title: "Extend deadline", level: "sensitive", roles: teacher,
    input: { assignment_id: id, user_ids: z.array(id).min(1).max(100), until: z.iso.datetime({ offset: true }).describe("With offset, e.g. 2026-05-01T23:59:00+03:00"), approval_code: code },
    description: "Give students a personal extension for an assignment.",
  }, async ({ approval_code, ...a }) => {
    const info = await findAssignment(moodle, a.assignment_id), date = Math.floor(Date.parse(a.until) / 1000);
    const ask = await c.gate("sensitive", "extend_deadline", a, { extend: info.name, user_ids: a.user_ids, until: c.when(date) }, approval_code);
    if (ask) return ask;
    const warnings = await moodle.call<any[]>("mod_assign_save_user_extensions", { assignmentid: info.id, userids: a.user_ids, dates: a.user_ids.map(() => date) });
    if (warnings?.length) throw new MoodleError("notsaved", warnings.map((w) => w.message ?? w.item).join("; "));
    return { extended: a.user_ids.length, until: c.when(date) };
  });

  c.tool("list_participants", {
    title: "Participants", level: "read", roles: staff, input: { course_id: id, search: z.string().optional() },
    description: "People in a course with their roles, groups and last access.",
  }, async ({ course_id, search }) => (await moodle.call<any[]>("core_enrol_get_enrolled_users", { courseid: course_id }))
    .filter((u) => !search || `${u.fullname} ${u.email ?? ""}`.toLowerCase().includes(search.toLowerCase()))
    .map((u) => ({ user_id: u.id, name: u.fullname, email: u.email, roles: u.roles?.map((r: any) => r.shortname), groups: u.groups?.length ? u.groups.map((g: any) => g.name) : undefined, last_access: c.when(u.lastcourseaccess) })));

  c.tool("get_course_grades", {
    title: "Gradebook", level: "read", roles: teacher, input: { course_id: id, user_id: id.optional().describe("One student only") },
    description: "The gradebook of a course: every student and every graded item.",
  }, async ({ course_id, user_id }) => ((await moodle.call("gradereport_user_get_grade_items", { courseid: course_id, userid: user_id ?? 0 })).usergrades ?? []).map((u: any) => ({
    user_id: u.userid, name: u.userfullname, grades: Object.fromEntries((u.gradeitems ?? []).map((g: any) => [g.itemname || (g.itemtype === "course" ? "COURSE TOTAL" : `${g.itemtype} ${g.id}`), g.gradeformatted])),
  })));
}
