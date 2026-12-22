import { z } from "zod";
import { bundleLink, courseFiles, fileLink } from "../files";
import { extract, MAX_FILE } from "../extract";
import { htmlToText, textToHtml } from "../html";
import { assignments, readSubmission } from "../moodle/assign";
import { MoodleError } from "../moodle/client";
import { readCapped } from "../read";
import { type Context, errorText, pool } from "./context";

const id = (d: string) => z.number().int().positive().describe(d);
const code = z.string().optional().describe("Only after the user agreed: the code from the approval_required answer");
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

/** Reading, files, messages, forums and calendar: useful to every role. */
export function studyTools(c: Context): void {
  const { moodle, conn } = c;
  const courses = async () => (await moodle.call<any[]>("core_enrol_get_users_courses", { userid: conn.userid })).filter((x) => x.visible !== 0);
  const courseList = async () => (await courses()).map((x) => ({
    course_id: x.id, name: x.fullname, short_name: x.shortname, progress: x.progress ?? undefined, starts: c.when(x.startdate), ends: c.when(x.enddate), last_access: c.when(x.lastaccess),
  }));
  const deadlines = async (days: number, back: number) => {
    // Moodle gives at most 50 at a time.
    const events: any[] = [], range = { timesortfrom: c.now() - back * 86400, timesortto: c.now() + days * 86400, limitnum: 50 };
    for (let page = 0; page < 10; page++) {
      const got = (await moodle.call("core_calendar_get_action_events_by_timesort", { ...range, ...(events.length ? { aftereventid: events.at(-1).id } : {}) })).events ?? [];
      events.push(...got);
      if (got.length < 50) break;
    }
    return events.map((e: any) => ({
      what: e.name, type: e.modulename, course: e.course?.fullname, when: c.when(e.timesort), overdue: !!e.overdue || undefined, action: e.action?.name, cmid: e.instance, url: e.url,
    }));
  };
  const assignmentList = async (ids?: number[]) => (await assignments(moodle, ids)).sort((a, b) => (a.due || Infinity) - (b.due || Infinity)).map((a) => ({
    assignment_id: a.id, cmid: a.cmid, course_id: a.course, course: a.courseName, name: a.name, due: c.when(a.due), max_grade: a.maxGrade, accepts: [a.acceptsText && "text", a.acceptsFiles && "files"].filter(Boolean),
  }));
  const gradeOverview = async () => {
    const names = new Map((await courses()).map((x) => [x.id, x.fullname]));
    return ((await moodle.call("gradereport_overview_get_course_grades", { userid: conn.userid })).grades ?? []).map((g: any) => ({ course_id: g.courseid, course: names.get(g.courseid), grade: g.grade }));
  };

  c.tool("overview", {
    title: "Overview", level: "read", input: {},
    description: "Start here. One call returns the user's profile, courses, deadlines for the next 30 days (and overdue ones), course grades and unread counts.",
  }, async () => {
    const [info, list, due, grades, notes, messages] = await Promise.allSettled([
      moodle.call("core_webservice_get_site_info"), courseList(), deadlines(30, 14), gradeOverview(),
      moodle.call("message_popup_get_unread_popup_notification_count", { useridto: conn.userid }),
      moodle.call("core_message_get_unread_conversations_count", { useridto: conn.userid }),
    ]);
    if (info.status === "rejected") throw info.reason;
    const val = (r: PromiseSettledResult<unknown>) => (r.status === "fulfilled" ? r.value : { unavailable: errorText(r.reason) });
    const i = info.value;
    return {
      now: c.when(c.now()), user: { name: i.fullname, user_id: i.userid, username: i.username }, site: { name: i.sitename, url: moodle.site, moodle: i.release },
      connection: { role: conn.role, approval: conn.approval, ends: c.when(conn.ends) },
      courses: val(list), deadlines: val(due), grades: val(grades), unread_notifications: val(notes), unread_conversations: val(messages),
    };
  });

  c.tool("list_courses", { title: "List courses", level: "read", input: {}, description: "The user's courses, with the course_id other tools need." }, courseList);

  c.tool("get_course", {
    title: "Course content", level: "read",
    input: { course_id: id("From list_courses"), search: z.string().optional().describe("Return only items whose name or section contains this text") },
    description: "Everything in a course by section: files (with URLs for read_files), assignments, quizzes, forums, links and pages. Each item has a cmid (its page on the site) and an instance (the id its own functions use).",
  }, async ({ course_id, search }) => {
    const want = search?.toLowerCase();
    const sections = await moodle.call<any[]>("core_course_get_contents", { courseid: course_id });
    return sections.map((s) => ({
      section: s.name, summary: cut(htmlToText(s.summary), 1000) || undefined,
      items: (s.modules ?? []).filter((m: any) => !want || `${s.name} ${m.name}`.toLowerCase().includes(want)).map((m: any) => ({
        name: m.name, type: m.modname, cmid: m.id, instance: m.instance, url: m.url,
        available: m.uservisible === false ? htmlToText(m.availabilityinfo) || false : undefined,
        dates: m.dates?.length ? m.dates.map((d: any) => `${d.label} ${c.when(d.timestamp)}`) : undefined,
        done: m.completiondata?.state !== undefined ? m.completiondata.state > 0 : undefined,
        about: cut(htmlToText(m.description), 1500) || undefined,
        files: m.contents?.length ? m.contents.map((f: any) => ({ name: f.filename, size: f.filesize || undefined, url: f.fileurl })) : undefined,
      })),
    })).filter((s) => s.items.length || (!want && s.summary));
  });

  c.tool("get_deadlines", {
    title: "Deadlines", level: "read",
    input: { days_ahead: z.number().int().min(1).max(365).default(30), days_back: z.number().int().min(0).max(90).default(14) },
    description: "What is due and still needs doing, across all courses, sorted by date.",
  }, ({ days_ahead, days_back }) => deadlines(days_ahead, days_back));

  c.tool("list_assignments", {
    title: "List assignments", level: "read", input: { course_id: id("Limit to one course").optional() },
    description: "All assignments with due dates and the assignment_id the assignment tools need. For status, grade and feedback use get_assignment.",
  }, ({ course_id }) => assignmentList(course_id ? [course_id] : undefined));

  c.tool("get_assignment", {
    title: "Assignment details", level: "read", input: { assignment_ids: z.array(z.number().int().positive()).min(1).max(10) },
    description: "Full instructions, attached files, and the user's own submission status, files, grade and feedback, for up to 10 assignments at once.",
  }, async ({ assignment_ids }) => {
    const all = await assignments(moodle);
    return pool(assignment_ids, async (one) => {
      const a = all.find((x) => x.id === one);
      if (!a) return { assignment_id: one, error: "Not found. Use the assignment_id from list_assignments, not the cmid." };
      const s = await moodle.call("mod_assign_get_submission_status", { assignid: one }).catch((e) => ({ error: errorText(e) }));
      const last = s.lastattempt, sub = readSubmission(last?.submission ?? last?.teamsubmission);
      return {
        assignment_id: a.id, cmid: a.cmid, course: a.courseName, name: a.name, instructions: htmlToText(a.intro), attachments: a.attachments,
        opens: c.when(a.opens), due: c.when(last?.extensionduedate || a.due), closes: c.when(a.cutoff), max_grade: a.maxGrade,
        accepts: { text: a.acceptsText, files: a.acceptsFiles, max_files: a.maxFiles || undefined }, needs_final_submit: a.drafts, statement: a.statement,
        my_submission: s.error ? s : last ? { status: sub.status, can_edit: last.canedit, text: htmlToText(sub.text) || undefined, files: sub.files.map(({ name, url, size }) => ({ name, url, size })), grading: last.gradingstatus } : undefined,
        feedback: s.feedback ? { grade: htmlToText(s.feedback.gradefordisplay), graded: c.when(s.feedback.gradeddate), comments: htmlToText(s.feedback.plugins?.find((p: any) => p.type === "comments")?.editorfields?.[0]?.text) || undefined } : undefined,
      };
    });
  });

  c.tool("get_grades", {
    title: "Grades", level: "read", input: { course_id: id("Leave out for the final grade of every course").optional() },
    description: "The user's grades: one line per course, or every graded item with feedback for one course.",
  }, async ({ course_id }) => {
    if (!course_id) return gradeOverview();
    const data = await moodle.call("gradereport_user_get_grade_items", { courseid: course_id, userid: conn.userid });
    return (data.usergrades?.[0]?.gradeitems ?? []).map((g: any) => ({
      item: g.itemname || (g.itemtype === "course" ? "COURSE TOTAL" : g.itemtype), type: g.itemmodule ?? g.itemtype, grade: g.gradeformatted, range: `${g.grademin}-${g.grademax}`,
      percent: g.percentageformatted, weight: g.weightformatted, feedback: htmlToText(g.feedback) || undefined,
    }));
  });

  c.tool("list_quizzes", {
    title: "List quizzes", level: "read", input: { course_id: id("Limit to one course").optional() },
    description: "Quizzes with dates, limits and whether they count for a grade. Gives the quiz_id the quiz tools need.",
  }, async ({ course_id }) => ((await moodle.call("mod_quiz_get_quizzes_by_courses", course_id ? { courseids: [course_id] } : {})).quizzes ?? []).map((q: any) => ({
    quiz_id: q.id, cmid: q.coursemodule, course_id: q.course, name: q.name, about: cut(htmlToText(q.intro), 800) || undefined, opens: c.when(q.timeopen), closes: c.when(q.timeclose),
    minutes: q.timelimit ? q.timelimit / 60 : undefined, attempts_allowed: q.attempts || "unlimited", max_grade: q.grade, graded: q.grade > 0,
  })));

  // ---------- files ----------

  c.tool("read_files", {
    title: "Read files", level: "read",
    input: {
      urls: z.array(z.string()).min(1).max(10).describe("File URLs from get_course, get_assignment or other answers"),
      offset: z.number().int().min(0).default(0).describe("Continue a long file from this character. Use with one URL"),
    },
    description: "Read the text of course files (PDF, Word, PowerPoint, text, code) and see images. For files that cannot be read as text, returns a download link.",
  }, async ({ urls, offset }) => {
    const each = Math.floor(58_000 / urls.length);
    const content: any[] = [];
    for (const url of urls) {
      const name = nameOf(url);
      try {
        const res = await moodle.file(url);
        const bytes = await readCapped(res, MAX_FILE);
        const got = !bytes ? { kind: "none" as const, reason: "Larger than 25 MB" } : await extract(name, (res.headers.get("content-type") ?? "").split(";")[0]!, bytes);
        if (got.kind === "text") {
          const part = got.text.slice(offset, offset + each), end = offset + part.length;
          content.push({ type: "text", text: `=== ${name} ===\n${part}${end < got.text.length ? `\n[cut at ${end} of ${got.text.length} characters: call again with this URL and offset ${end}]` : ""}` });
        } else if (got.kind === "image" && bytes!.length <= 3_000_000) {
          content.push({ type: "text", text: `=== ${name} ===` }, { type: "image", mimeType: got.mime, data: Buffer.from(bytes!).toString("base64") });
        } else {
          content.push({ type: "text", text: `=== ${name} ===\n${got.kind === "none" ? got.reason : "Large image"}. Download link (15 minutes): ${await fileLink(c.env, c.origin, conn, url, name)}` });
        }
      } catch (e) { content.push({ type: "text", text: `=== ${name} ===\nNot available: ${errorText(e)}` }); }
    }
    return { content };
  });

  c.tool("get_download_links", {
    title: "Download files", level: "read",
    input: {
      urls: z.array(z.string()).max(20).optional().describe("Specific files. Each gets a direct link, valid 15 minutes"),
      course_id: id("All files of a course: one page with a list and a ZIP button, valid 1 hour").optional(),
      cmids: z.array(z.number().int()).max(200).optional().describe("With course_id: only these items"),
    },
    description: "Links the user opens to save original files. If you can fetch URLs yourself, you may use the direct links too. Links work without a login until they expire, so give them only to the user.",
  }, async ({ urls, course_id, cmids }) => {
    const out: Record<string, unknown> = {};
    if (urls?.length) out.files = await Promise.all(urls.map(async (u) => (moodle.ownsFile(u) ? { name: nameOf(u), link: await fileLink(c.env, c.origin, conn, u, nameOf(u)) } : { url: u, error: "Not a file on this Moodle site" })));
    if (course_id) {
      const files = await courseFiles(moodle, course_id, cmids), name = (await courses()).find((x) => x.id === course_id)?.fullname ?? `Course ${course_id}`;
      out.page = files.length ? { link: await bundleLink(c.env, c.origin, conn, course_id, name, cmids), files: files.length, bytes: files.reduce((s, f) => s + f.size, 0) } : { error: "No files there" };
    }
    if (!Object.keys(out).length) throw new MoodleError("missing", "Give urls or course_id");
    return out;
  });

  // ---------- people and discussions ----------

  c.tool("get_notifications", {
    title: "Notifications", level: "read", input: { limit: z.number().int().min(1).max(50).default(20) },
    description: "Recent Moodle notifications, newest first.",
  }, async ({ limit }) => ((await moodle.call("message_popup_get_popup_notifications", { useridto: conn.userid, newestfirst: true, limit })).notifications ?? []).map((n: any) => ({
    id: n.id, subject: n.subject, text: cut(htmlToText(n.fullmessagehtml || n.fullmessage), 1500), when: c.when(n.timecreated), read: n.read, url: n.contexturl,
  })));

  c.tool("get_messages", {
    title: "Messages", level: "read", input: { conversation_id: id("Leave out to list conversations").optional(), limit: z.number().int().min(1).max(100).default(20) },
    description: "List private conversations, or read one.",
  }, async ({ conversation_id, limit }) => {
    if (!conversation_id) {
      return ((await moodle.call("core_message_get_conversations", { userid: conn.userid, limitnum: limit })).conversations ?? []).map((x: any) => ({
        conversation_id: x.id, with: x.name || x.members?.map((m: any) => m.fullname).join(", "), user_ids: x.members?.map((m: any) => m.id), unread: x.unreadcount ?? 0,
        last: x.messages?.[0] && { text: cut(htmlToText(x.messages[0].text), 200), when: c.when(x.messages[0].timecreated) },
      }));
    }
    const data = await moodle.call("core_message_get_conversation_messages", { currentuserid: conn.userid, convid: conversation_id, limitnum: limit, newest: true });
    const names = new Map((data.members ?? []).map((m: any) => [m.id, m.fullname]));
    return (data.messages ?? []).map((m: any) => ({ from: m.useridfrom === conn.userid ? "me" : names.get(m.useridfrom) ?? m.useridfrom, text: htmlToText(m.text), when: c.when(m.timecreated) }));
  });

  c.tool("send_message", {
    title: "Send message", level: "sensitive",
    input: { text: z.string().min(1).max(4000), to_user_id: id("Someone's user id (search with call_function core_message_message_search_users)").optional(), conversation_id: id("Reply in this conversation").optional(), approval_code: code },
    description: "Send a private Moodle message as the user.",
  }, async ({ approval_code, ...a }) => {
    if (!a.to_user_id === !a.conversation_id) throw new MoodleError("missing", "Give either to_user_id or conversation_id");
    let to = `conversation ${a.conversation_id}`;
    if (a.to_user_id) to = (await moodle.call<any[]>("core_user_get_users_by_field", { field: "id", values: [a.to_user_id] }))[0]?.fullname ?? `user ${a.to_user_id}`;
    const ask = await c.gate("sensitive", "send_message", a, { send_message_to: to, text: a.text }, approval_code);
    if (ask) return ask;
    if (a.conversation_id) { await moodle.call("core_message_send_messages_to_conversation", { conversationid: a.conversation_id, messages: [{ text: textToHtml(a.text), textformat: 1 }] }); return { sent: true }; }
    const [r] = await moodle.call<any[]>("core_message_send_instant_messages", { messages: [{ touserid: a.to_user_id, text: textToHtml(a.text), textformat: 1 }] });
    if (!r || r.msgid === -1) throw new MoodleError("notsent", r?.errormessage || "The message was not sent");
    return { sent: true };
  });

  c.tool("read_forum", {
    title: "Forums", level: "read",
    input: { course_id: id("List this course's forums").optional(), forum_id: id("List this forum's discussions").optional(), discussion_id: id("Read this discussion").optional(), page: z.number().int().min(0).default(0) },
    description: "Forums and announcements. Give exactly one id: course_id, then forum_id, then discussion_id.",
  }, async (a) => {
    if (a.discussion_id) {
      return ((await moodle.call("mod_forum_get_discussion_posts", { discussionid: a.discussion_id, sortby: "created", sortdirection: "ASC" })).posts ?? []).map((p: any) => ({
        post_id: p.id, reply_to: p.parentid ?? undefined, by: p.author?.fullname, when: c.when(p.timecreated), subject: p.subject, text: htmlToText(p.message), files: p.attachments?.length ? p.attachments.map((f: any) => ({ name: f.filename, url: f.url ?? f.fileurl })) : undefined,
      }));
    }
    if (a.forum_id) {
      return ((await moodle.call("mod_forum_get_forum_discussions", { forumid: a.forum_id, page: a.page, perpage: 20 })).discussions ?? []).map((d: any) => ({
        discussion_id: d.discussion, first_post_id: d.id, subject: d.name, by: d.userfullname, when: c.when(d.timemodified), replies: d.numreplies, pinned: d.pinned || undefined, preview: cut(htmlToText(d.message), 500),
      }));
    }
    if (!a.course_id) throw new MoodleError("missing", "Give course_id, forum_id or discussion_id");
    return (await moodle.call<any[]>("mod_forum_get_forums_by_courses", { courseids: [a.course_id] })).map((f) => ({ forum_id: f.id, name: f.name, type: f.type === "news" ? "announcements" : f.type, discussions: f.numdiscussions, about: cut(htmlToText(f.intro), 500) || undefined }));
  });

  c.tool("post_to_forum", {
    title: "Post to forum", level: "sensitive",
    input: { forum_id: id("Start a new discussion here").optional(), reply_to_post_id: id("Or reply to this post").optional(), subject: z.string().min(1).max(250), text: z.string().min(1).max(20_000), approval_code: code },
    description: "Post publicly in a course forum as the user.",
  }, async ({ approval_code, ...a }) => {
    if (!a.forum_id === !a.reply_to_post_id) throw new MoodleError("missing", "Give either forum_id or reply_to_post_id");
    const ask = await c.gate("sensitive", "post_to_forum", a, { post_publicly: a.reply_to_post_id ? `reply to post ${a.reply_to_post_id}` : `new discussion in forum ${a.forum_id}`, subject: a.subject, text: a.text }, approval_code);
    if (ask) return ask;
    const message = textToHtml(a.text);
    return a.forum_id ? moodle.call("mod_forum_add_discussion", { forumid: a.forum_id, subject: a.subject, message }) : moodle.call("mod_forum_add_discussion_post", { postid: a.reply_to_post_id, subject: a.subject, message }).then((r) => ({ post_id: r.postid }));
  });

  // ---------- calendar and progress ----------

  c.tool("get_calendar", {
    title: "Calendar", level: "read", input: { from: z.iso.date().describe("YYYY-MM-DD"), to: z.iso.date().describe("YYYY-MM-DD, included") },
    description: "All calendar events between two dates, including the user's own.",
  }, async ({ from, to }) => {
    // A day of slack on both sides covers every time zone; the answer shows local times.
    const start = Date.parse(from) / 1000 - 86400, end = Date.parse(to) / 1000 + 2 * 86400;
    const ids = (await courses()).map((x) => x.id);
    const data = await moodle.call("core_calendar_get_calendar_events", { events: { courseids: ids }, options: { userevents: true, siteevents: true, timestart: start, timeend: end } });
    return (data.events ?? []).map((e: any) => ({ event_id: e.id, name: e.name, type: e.eventtype, course_id: e.courseid || undefined, when: c.when(e.timestart), minutes: e.timeduration ? e.timeduration / 60 : undefined, about: cut(htmlToText(e.description), 500) || undefined }))
      .filter((e: any) => e.when && e.when.slice(0, 10) >= from && e.when.slice(0, 10) <= to);
  });

  c.tool("add_calendar_event", {
    title: "Add calendar event", level: "routine",
    input: { name: z.string().min(1).max(250), start: z.iso.datetime({ offset: true }).describe("With offset, e.g. 2026-05-01T18:00:00+03:00"), minutes: z.number().int().min(0).max(100_000).default(0), description: z.string().max(5000).default(""), approval_code: code },
    description: "Add an event to the user's own Moodle calendar. Only they see it.",
  }, async ({ approval_code, ...a }) => {
    const ask = await c.gate("routine", "add_calendar_event", a, { add_to_calendar: a.name, start: a.start }, approval_code);
    if (ask) return ask;
    const r = await moodle.call("core_calendar_create_calendar_events", { events: [{ name: a.name, description: textToHtml(a.description), format: 1, eventtype: "user", timestart: Math.floor(Date.parse(a.start) / 1000), timeduration: a.minutes * 60 }] });
    if (!r.events?.length) throw new MoodleError("notadded", r.warnings?.[0]?.message ?? "Moodle did not add the event");
    return { event_id: r.events[0].id, when: c.when(r.events[0].timestart) };
  });

  c.tool("mark_done", {
    title: "Mark activity done", level: "routine", input: { cmid: id("The item's cmid from get_course"), done: z.boolean().default(true), approval_code: code },
    description: "Tick or untick manual completion of a course item.",
  }, async ({ approval_code, ...a }) => (await c.gate("routine", "mark_done", a, { mark_item: a.cmid, done: a.done }, approval_code))
    ?? moodle.call("core_completion_update_activity_completion_status_manually", { cmid: a.cmid, completed: a.done }).then((r) => ({ done: !!r.status && a.done })));

}

function nameOf(url: string): string {
  try { return decodeURIComponent(new URL(url).pathname.split("/").pop() || "file"); } catch { return "file"; }
}
