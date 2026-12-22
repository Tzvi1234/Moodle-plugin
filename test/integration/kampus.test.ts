import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Agent, agent, approve, authorizeUrl, connectAccount, consent, copyLaunchLink, hidden, pkce, REDIRECT, register, returnAddress, seed, startKampus, unescape } from "./harness";

const PORT = Number(process.env.KAMPUS_PORT ?? 8788);
let k: Awaited<ReturnType<typeof startKampus>>, student: Agent, teacher: Agent, tokens: Awaited<ReturnType<typeof connectAccount>>;

beforeAll(async () => {
  k = await startKampus(PORT);
  tokens = await connectAccount(k.url, "student");
  student = await agent(k.url, tokens.access_token);
  teacher = await agent(k.url, (await connectAccount(k.url, "teacher", { role: "teacher" })).access_token);
}, 60_000);
afterAll(() => k?.stop());

const files = async (a: Agent) => ((await a.call("get_course", { course_id: seed.course })) as any[]).flatMap((s) => s.items).flatMap((i) => i.files ?? []) as { name: string; url: string }[];
const assignment = async (a: Agent, name: string) => ((await a.call("list_assignments")) as any[]).find((x) => x.name.startsWith(name))!.assignment_id as number;
const quiz = async (name: string) => ((await student.call("list_quizzes")) as any[]).find((x) => x.name === name)!;

describe("connecting", () => {
  it("tells an agent without a token where to connect", async () => {
    const r = await fetch(k.url + "/mcp", { method: "POST", body: "{}" });
    expect(r.status).toBe(401);
    const meta = /resource_metadata="([^"]+)"/.exec(r.headers.get("www-authenticate")!)![1]!;
    const resource = (await (await fetch(meta)).json()) as any;
    expect(resource.resource).toBe(k.url + "/mcp");
    const server = (await (await fetch(resource.authorization_servers[0] + "/.well-known/oauth-authorization-server")).json()) as any;
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("refreshes, and only for the client that connected", async () => {
    const refresh = (client_id: string) => fetch(k.url + "/token", { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id }) });
    const ok = await refresh(tokens.client);
    expect(ok.status).toBe(200);
    expect(await (await agent(k.url, ((await ok.json()) as any).access_token)).call("list_courses")).toHaveLength(2);
    expect((await refresh(await register(k.url))).status).toBe(400);
  });

  it("does not accept a refresh token as an access token", async () => {
    expect((await fetch(k.url + "/mcp", { method: "POST", headers: { authorization: `Bearer ${tokens.refresh_token}` } })).status).toBe(401);
  });

  it("refuses a code without the right verifier", async () => {
    const client = await register(k.url), { challenge } = pkce();
    const { html: start, headers } = await consent(k.url, client, challenge);
    const second = await (await fetch(k.url + "/connect", { method: "POST", headers, body: new URLSearchParams({ req: hidden(start, "req"), site: seed.wwwroot }) })).text();
    const link = await copyLaunchLink(unescape(/href="([^"]*launch[^"]*)"/.exec(second)![1]!), "student");
    const done = await fetch(k.url + "/finish", { method: "POST", headers, redirect: "manual", body: new URLSearchParams({ flow: hidden(second, "flow"), link }) });
    const code = new URL(returnAddress(await done.text())).searchParams.get("code")!;
    const r = await fetch(k.url + "/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: client, code, code_verifier: pkce().verifier, redirect_uri: REDIRECT }) });
    expect(r.status).toBe(400);
  });

  it("never redirects to an address the client did not register", async () => {
    const r = await fetch(authorizeUrl(k.url, await register(k.url), pkce().challenge, "https://evil.example/cb"), { redirect: "manual" });
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
  });

  it("warns about an unknown receiver and requires the user to trust it", async () => {
    const to = "https://evil.example/cb", { html, headers } = await consent(k.url, await register(k.url, to), pkce().challenge, to);
    expect(html).toContain("evil.example");
    const next = await (await fetch(k.url + "/connect", { method: "POST", headers, body: new URLSearchParams({ req: hidden(html, "req"), site: seed.wwwroot }) })).text();
    expect(next).not.toContain("launch.php");
  });

  it("cannot be continued in a browser that did not see the consent page", async () => {
    const to = "https://evil.example/cb", { html, headers } = await consent(k.url, await register(k.url, to), pkce().challenge, to);
    const body = () => new URLSearchParams({ req: hidden(html, "req"), site: seed.wwwroot, trust: "1", approval: "none", lang: "en" });
    expect((await fetch(k.url + "/connect", { method: "POST", body: body() })).status).toBe(403);
    const other = await consent(k.url, await register(k.url), pkce().challenge);
    expect((await fetch(k.url + "/connect", { method: "POST", headers: other.headers, body: body() })).status).toBe(403);
    // Even for the right browser, the second page names who receives access.
    expect(await (await fetch(k.url + "/connect", { method: "POST", headers, body: body() })).text()).toContain("evil.example");
  });

  it.each(["javascript://x/%0aalert(1)", "data:text/html,x", "http://evil.example/cb"])("refuses to register %s", async (uri) => {
    expect((await fetch(k.url + "/register", { method: "POST", body: JSON.stringify({ redirect_uris: [uri] }) })).status).toBe(400);
  });
});

describe("reading", () => {
  it("gives an overview without leaking credentials", async () => {
    const o = await student.call("overview");
    expect(o.user.name).toBe("Dana Levi");
    expect(o.courses.map((c: any) => c.name).sort()).toEqual(["Calculus 1", "Physics 1"]);
    expect(o.deadlines.map((d: any) => d.what).join()).toContain("Homework 1");
    const info = JSON.stringify(await student.call("call_function", { function: "core_webservice_get_site_info" }));
    expect(info).not.toContain("userprivateaccesskey");
  });

  it("reads PDF, Word and PowerPoint", async () => {
    const urls = (await files(student)).filter((f) => f.name.startsWith("notes")).map((f) => f.url);
    const text = await student.call("read_files", { urls });
    expect(text).toContain("Limits and derivatives lecture");
    expect(text).toContain("סיכום & נגזרות\nSecond paragraph");
    expect(text).toMatch(/\[slide 1\]\nSlide text 1[\s\S]*\[slide 2\]\nSlide text 2/);
  });

  it("does not send the token to other addresses", async () => {
    for (const url of ["https://evil.example/pluginfile.php/1/x.txt", seed.wwwroot + "/webservice/pluginfile.php/../../login/index.php", seed.wwwroot + ".evil.example/pluginfile.php/1/a"]) {
      expect(await student.call("read_files", { urls: [url] })).toContain("not a file on this Moodle site");
    }
  });

  it("offers direct downloads with their original name", async () => {
    const f = (await files(student)).find((x) => x.name === "תרגיל 2.txt")!;
    const { files: [link] } = await student.call("get_download_links", { urls: [f.url] });
    const r = await fetch(link.link);
    expect(await r.text()).toContain("derivative of x^2");
    expect(decodeURIComponent(r.headers.get("content-disposition")!)).toContain("תרגיל 2.txt");
    expect((await fetch(link.link.slice(0, -3) + "abc")).status).toBe(410);
  });

  it("lists a whole course on one page", async () => {
    const { page } = await student.call("get_download_links", { course_id: seed.course });
    expect(page.files).toBe(5);
    expect(await (await fetch(page.link)).text()).toContain("notes.pdf");
  });

  it("finds and calls functions that have no tool", async () => {
    const found = await student.call("find_functions", { query: "glossary entries search" });
    expect(found[0].function).toContain("mod_glossary");
    const many = await student.call("read_many", { calls: [{ function: "core_course_get_contents", arguments: { courseid: seed.course } }, { function: "core_badges_get_user_badges" }] });
    expect(many.map((x: any) => x.error)).toEqual([undefined, undefined]);
  });

  it("shows forums", async () => {
    const [forum] = ((await student.call("read_forum", { course_id: seed.course })) as any[]).filter((f) => f.name === "Questions forum");
    const [d] = await student.call("read_forum", { forum_id: forum.forum_id });
    expect(await student.call("read_forum", { discussion_id: d.discussion_id })).toMatchObject([{ by: "Tal Mor", text: "Chapters 1 to 4." }]);
  });
});

describe("approvals", () => {
  it("binds an approval to the exact request", async () => {
    const [d] = await student.call("read_forum", { forum_id: 1 }), args = { reply_to_post_id: d.first_post_id, subject: "Re", text: "Thanks" };
    const ask = await student.call("post_to_forum", args);
    expect(ask.status).toBe("approval_required");
    await expect(student.call("post_to_forum", { ...args, text: "Something else", approval_code: ask.approval_code })).rejects.toThrow(/different request/);
    expect(await student.call("read_forum", { discussion_id: d.discussion_id })).toHaveLength(1);
    await student.call("post_to_forum", { ...args, approval_code: ask.approval_code });
    expect(await student.call("read_forum", { discussion_id: d.discussion_id })).toHaveLength(2);
  });

  it("cannot be bypassed through call_function", async () => {
    const run = (fn: string, args: object) => student.call("call_function", { function: fn, arguments: args });
    await expect(run("core_course_get_contents", { courseid: seed.course, wsfunction: "mod_quiz_process_attempt" })).rejects.toThrow(/Reserved/);
    await expect(run("core_course_get_contents", { courseid: seed.course, " wsfunction": "mod_quiz_process_attempt" })).rejects.toThrow(/Invalid argument/);
    await expect(run("tool_mobile_call_external_functions", { requests: [] })).rejects.toThrow(/does not allow/);
    await expect(run("mod_quiz_process_attempt", { attemptid: 1, finishattempt: 1 })).rejects.toThrow(/Only the user/);
    await expect(student.call("read_many", { calls: [{ function: "mod_forum_delete_post", arguments: { postid: 1 } }] })).rejects.toThrow(/Not a reading function/);
  });

  it("offers a read-only connection nothing that writes", async () => {
    const ro = await agent(k.url, (await connectAccount(k.url, "student", { approval: "readonly" })).access_token);
    const names = (await ro.tools()).map((t) => t.name);
    expect(names).toContain("get_grades");
    expect(names).not.toContain("submit_assignment");
    await expect(ro.call("call_function", { function: "core_message_send_instant_messages", arguments: {} })).rejects.toThrow(/read only/);
  });

  it("adds a personal event without asking", async () => {
    const e = await student.call("add_calendar_event", { name: "Study", start: "2027-01-10T18:00:00+02:00" });
    expect(e.when).toBe("2027-01-10 18:00 (Sun, Asia/Jerusalem)");
    expect(((await student.call("get_calendar", { from: "2027-01-10", to: "2027-01-10" })) as any[]).map((x) => x.name)).toEqual(["Study"]);
  });
});

describe("submitting and grading", () => {
  it("keeps earlier work when adding to a submission", async () => {
    const id = await assignment(student, "Homework 1");
    expect(await approve(student, "submit_assignment", { assignment_id: id, text: "x = 2 < 3", files: [{ name: "a.txt", text: "first" }] })).toEqual({ status: "submitted", files_on_moodle: ["a.txt"] });
    // An agent that has a file puts it in place itself, then asks in the chat.
    const { post_files_to } = await student.call("create_upload_link");
    const { draft_id } = (await (await fetch(post_files_to.replace("FILE_NAME", encodeURIComponent("פתרון.pdf")), { method: "POST", body: "%PDF-1.4 x" })).json()) as any;
    const second = await approve(student, "submit_assignment", { assignment_id: id, draft_id });
    expect(second.files_on_moodle.sort()).toEqual(["a.txt", "פתרון.pdf"]);
    const [a] = await student.call("get_assignment", { assignment_ids: [id] });
    expect(a.my_submission.text).toBe("x = 2 < 3");
    expect(await student.call("read_files", { urls: [a.my_submission.files.find((f: any) => f.name === "a.txt").url] })).toContain("first");
    expect((await approve(student, "submit_assignment", { assignment_id: id, files: [{ name: "b.txt", text: "only" }], replace_files: true })).files_on_moodle).toEqual(["b.txt"]);
  });

  it("says what happens to earlier files, and does it", async () => {
    const id = await assignment(student, "Homework 1"), again = { assignment_id: id, files: [{ name: "b.txt", text: "new" }, { name: "c.txt", text: "c" }] };
    expect((await student.call("submit_assignment", again)).about_to).toMatchObject({ files: ["b.txt", "c.txt"], earlier_files_kept: [], earlier_files_removed_or_replaced: ["b.txt"] });
    await approve(student, "submit_assignment", again);
    expect((await approve(student, "submit_assignment", { assignment_id: id, text: "Only text now", replace_files: true })).files_on_moodle).toEqual([]);
    await approve(student, "submit_assignment", { assignment_id: id, files: [{ name: "b.txt", text: "only" }] });
  });

  it("refuses ambiguous requests", async () => {
    const id = await assignment(teacher, "Homework 1");
    await expect(teacher.call("grade_submissions", { assignment_id: id, grades: [{ user_id: 3, grade: 80 }, { user_id: 3, grade: 95 }] })).rejects.toThrow(/twice/);
    await expect(student.call("submit_assignment", { assignment_id: id, files: [{ name: "a", text: "1" }, { name: "a", text: "2" }] })).rejects.toThrow(/same name/);
  });

  it("lets the user submit from the upload page", async () => {
    const id = await assignment(student, "Homework 2");
    const { give_user_this_link: link } = await student.call("create_upload_link", { assignment_id: id });
    expect(await (await fetch(link)).text()).toContain("Homework 2 (draft)");
    const { draft_id } = (await (await fetch(link + "/file?name=hw.txt", { method: "POST", body: "answer" })).json()) as any;
    expect((await fetch(link + "/submit", { method: "POST", body: JSON.stringify({ draft_id }) })).status).toBe(200);
    const [a] = await student.call("get_assignment", { assignment_ids: [id] });
    expect(a.my_submission).toMatchObject({ status: "submitted", files: [{ name: "hw.txt" }] });
  });

  it("does not let an agent's upload address submit", async () => {
    const { post_files_to } = await student.call("create_upload_link");
    expect((await fetch(post_files_to.split("/file")[0] + "/submit", { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("lets the lecturer see, grade and extend", async () => {
    const id = await assignment(teacher, "Homework 1");
    const list = await teacher.call("list_submissions", { assignment_id: id });
    expect(list).toMatchObject({ total: 2, submitted: 1 });
    const dana = list.students.find((s: any) => s.name === "Dana Levi"), noam = list.students.find((s: any) => s.name === "Noam Katz");
    const [sub] = await teacher.call("get_submissions", { assignment_id: id, user_ids: [dana.user_id] });
    expect(sub.files[0].name).toBe("b.txt");
    await approve(teacher, "grade_submissions", { assignment_id: id, grades: [{ user_id: dana.user_id, grade: 91, comment: "Well done" }] });
    const [a] = await student.call("get_assignment", { assignment_ids: [id] });
    expect(a.feedback).toMatchObject({ grade: expect.stringContaining("91"), comments: "Well done" });
    expect(await approve(teacher, "extend_deadline", { assignment_id: id, user_ids: [noam.user_id], until: "2027-06-01T23:59:00+03:00" })).toMatchObject({ extended: 1 });
    expect((await teacher.call("list_submissions", { assignment_id: id })).students.find((s: any) => s.name === "Noam Katz").extension).toContain("2027-06-01");
    expect(JSON.stringify(await teacher.call("get_course_grades", { course_id: seed.course }))).toContain("91");
    expect((await teacher.call("list_participants", { course_id: seed.course })) as any[]).toHaveLength(3);
  });

  it("gives each role its own tools", async () => {
    const names = async (a: Agent) => (await a.tools()).map((t) => t.name);
    expect(await names(student)).not.toContain("grade_submissions");
    expect(await names(teacher)).not.toContain("start_quiz");
  });
});

describe("quizzes", () => {
  it("answers every question type and leaves the final click to the user", async () => {
    const q = await quiz("Practice quiz");
    expect(q.graded).toBe(false);
    const { attempt_id, pages } = await approve(student, "start_quiz", { quiz_id: q.quiz_id });
    expect(pages).toBe(2);
    const byType: any = {};
    for (const page of [0, 1]) for (const x of (await student.call("get_quiz_page", { attempt_id, page })).questions) byType[x.type] = { ...x, page };
    const pick = (type: string, label: string, i = 0) => ({ field: byType[type].fields[i].name, value: byType[type].fields[i].options.find((o: any) => o.label.includes(label)).value });
    const match = byType.match.fields.map((f: any) => ({ field: f.name, value: f.options.find((o: any) => o.label === (f.label === "Dog" || f.label === "Cat" ? "Mammal" : "Amphibian") || o.label.toLowerCase() === ({ frog: "amphibian", cat: "mammal", newt: "amphibian" } as any)[String(f.label).toLowerCase()])!.value }));
    const text = (type: string, value: string) => ({ field: byType[type].fields[0].name, value });
    const answers = [pick("truefalse", "True"), pick("multichoice", "One"), text("shortanswer", "frog"), text("numerical", "3.14"), ...match, text("essay", "My essay")];
    for (const page of [0, 1]) {
      const here = answers.filter((a) => Object.values<any>(byType).some((x) => x.page === page && x.fields.some((f: any) => f.name === a.field)));
      await approve(student, "save_quiz_answers", { attempt_id, page, answers: here });
    }
    expect((await student.call("get_quiz_page", { attempt_id, page: 1 })).questions.find((x: any) => x.type === "essay").fields[0].current).toContain("My essay");
    const end = await student.call("finish_quiz", { attempt_id, quiz_id: q.quiz_id });
    expect(end).toMatchObject({ answered: 6, total: 6, unanswered: [] });
    await fetch(end.give_user_this_link); // opening the page submits nothing
    expect((await student.call("get_quiz", { quiz_id: q.quiz_id })).attempts.at(-1).state).toBe("inprogress");
    expect((await fetch(end.give_user_this_link, { method: "POST" })).status).toBe(200);
    const review = await student.call("review_quiz", { attempt_id });
    expect(review.attempt.state).toBe("finished");
    const marks = Object.fromEntries(review.questions.map((x: any) => [x.type, x.marks]));
    expect(marks).toMatchObject({ truefalse: "1.00 / 1", multichoice: "1.00 / 1", shortanswer: "1.00 / 1", numerical: "1.00 / 1", match: "1.00 / 1" });
  });

  it("warns before a graded quiz", async () => {
    const ask = await student.call("start_quiz", { quiz_id: (await quiz("Graded quiz")).quiz_id });
    expect(ask.about_to.warning).toMatch(/grade/);
  });
});

it("logs no tokens or addresses", () => {
  expect(k.log()).not.toContain(seed.tokens.student);
  expect(k.log()).not.toContain("tool failed");
});
