import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type Agent, agent, approve, authorizeUrl, connectAccount, copyLaunchLink, pkce, register, seed, startKampus } from "./harness";

// Playwright is not a dependency of this project; the test uses the one on the machine.
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)("playwright") as any;
let k: Awaited<ReturnType<typeof startKampus>>, browser: any, page: any, student: Agent;
const problems: string[] = [];

beforeAll(async () => {
  k = await startKampus(Number(process.env.KAMPUS_PORT ?? 8788) + 1);
  browser = await chromium.launch();
  page = await (await browser.newContext({ locale: "he-IL", timezoneId: "Asia/Jerusalem", acceptDownloads: true, viewport: { width: 390, height: 844 } })).newPage();
  page.setDefaultTimeout(8000);
  // A mistake in a form is answered with status 400, which browsers also log.
  page.on("console", (m: any) => m.type() === "error" && !/status of 400/.test(m.text()) && problems.push(m.text()));
  page.on("pageerror", (e: any) => problems.push(String(e)));
  student = await agent(k.url, (await connectAccount(k.url, "student2", { lang: "he" })).access_token);
}, 60_000);
afterAll(async () => { await browser?.close(); k?.stop(); });

/** Answers the three questions of the first page, in order. */
async function answer() {
  await page.fill("#site", seed.wwwroot);
  for (const n of [0, 1, 2]) await page.click(`.step:nth-of-type(${n + 1}) .next`);
  await page.waitForSelector("#link", { state: "attached" });
}

it("explains how to connect and copies the address", async () => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: k.url });
  await page.goto(k.url);
  await page.click("#c");
  await page.waitForSelector("text=הועתק");
  expect(await page.evaluate("navigator.clipboard.readText()")).toBe(k.url + "/mcp");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/home.png", fullPage: true });
  await page.click("text=English");
  expect(await page.getAttribute("html", "dir")).toBe("ltr");
});

it("connects in Hebrew, by copying the link", async () => {
  // Like a command-line agent: the port differs from the registered one.
  const app = createServer((_, res) => res.end("back in the agent")).listen(0);
  const redirect = `http://localhost:${(app.address() as AddressInfo).port}/callback`;
  await page.goto(authorizeUrl(k.url, await register(k.url), pkce().challenge, redirect));
  expect(await page.getAttribute("html", "dir")).toBe("rtl");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/connect.png", fullPage: true });
  await answer();
  const [moodle] = await Promise.all([page.waitForEvent("popup"), page.click("#open")]);
  // Requests of Moodle's login page that end after a very fast login would undo it.
  await moodle.waitForLoadState("networkidle");
  await moodle.fill("#username", "student2");
  await moodle.fill("#password", "student2");
  await moodle.click("#loginbtn");
  await moodle.waitForSelector("#launchapp", { timeout: 40_000 }).catch(() => { throw new Error("no link at " + moodle.url()); });
  const link = await moodle.getAttribute("#launchapp", "href");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/link.png", fullPage: true });
  // Copying the link's text by mistake sends nothing by itself.
  const foreign = "moodlemobile://token=" + btoa(`${"0".repeat(32)}:::${"a".repeat(32)}`);
  await page.evaluate("navigator.clipboard.writeText('Click here')");
  await page.evaluate("dispatchEvent(new Event('focus'))");
  await page.waitForTimeout(300);
  expect(await page.inputValue("#link")).toBe("");
  // Nor does a key that belongs to something else, or half a link.
  await page.evaluate(`navigator.clipboard.writeText(${JSON.stringify(foreign)})`);
  await page.evaluate("dispatchEvent(new Event('focus'))");
  await page.fill("#link", link.slice(0, 60));
  await page.waitForTimeout(300);
  expect(await page.inputValue("#link")).toBe(link.slice(0, 60));
  // Copying the link and coming back is enough: it connects.
  await page.evaluate(`navigator.clipboard.writeText(${JSON.stringify(link)})`);
  await Promise.all([page.waitForSelector("text=המודל אושר"), page.evaluate("dispatchEvent(new Event('focus'))")]);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/done.png", fullPage: true });
  await page.waitForSelector("text=back in the agent");
  expect(page.url()).toMatch(/\/callback\?code=/);
  app.close();
});

it("explains a wrong link, and connects when the right one is pasted", async () => {
  const app = createServer((_, res) => res.end("back in the agent")).listen(0);
  const redirect = `http://localhost:${(app.address() as AddressInfo).port}/callback`;
  await page.goto(authorizeUrl(k.url, await register(k.url), pkce().challenge, redirect));
  await answer();
  const launch = await page.getAttribute("#open", "href");
  await page.click(".step:nth-of-type(1) .next");
  for (const [wrong, says] of [["לחצו כאן", "אולי הועתק הטקסט"], [launch, "זו הכתובת של העמוד"]]) {
    await page.fill("#link", wrong);
    await page.click(".send");
    await page.waitForSelector(`text=${says}`);
  }
  await page.fill("#link", await copyLaunchLink(await page.getAttribute("#open", "href"), "student2"));
  await page.waitForSelector("text=back in the agent");
  app.close();
});

it("downloads a course as a valid ZIP", async () => {
  const { page: p } = await student.call("get_download_links", { course_id: seed.course });
  await page.goto(p.link);
  const [d] = await Promise.all([page.waitForEvent("download"), page.click("#all")]);
  const zip = unzipSync(readFileSync(await d.path()));
  expect(Object.keys(zip)).toHaveLength(5);
  const name = Object.keys(zip).find((n) => n.endsWith("תרגיל 2.txt"))!;
  expect(strFromU8(zip[name]!)).toContain("derivative");
});

it("submits files from the user's device", async () => {
  const id = ((await student.call("list_assignments")) as any[]).find((a) => a.name.startsWith("Homework 2")).assignment_id;
  await page.goto((await student.call("create_upload_link", { assignment_id: id })).give_user_this_link);
  await page.setInputFiles("#f", [{ name: "א.txt", mimeType: "text/plain", buffer: Buffer.from("1") }, { name: "b.txt", mimeType: "text/plain", buffer: Buffer.from("2") }]);
  await page.click("#go");
  await page.waitForSelector("text=הוגש בהצלחה");
  const [a] = await student.call("get_assignment", { assignment_ids: [id] });
  expect(a.my_submission.files.map((f: any) => f.name).sort()).toEqual(["b.txt", "א.txt"]);
});

it("finishes a quiz with the user's click", async () => {
  const q = ((await student.call("list_quizzes")) as any[]).find((x) => x.name === "Graded quiz");
  const { attempt_id } = await approve(student, "start_quiz", { quiz_id: q.quiz_id });
  await page.goto((await student.call("finish_quiz", { attempt_id, quiz_id: q.quiz_id })).give_user_this_link);
  expect(await page.textContent("main")).toContain("0 מתוך 6 שאלות נענו");
  await page.click("button");
  await page.waitForSelector("text=הבוחן הוגש");
  expect((await student.call("get_quiz", { quiz_id: q.quiz_id })).attempts[0].state).toMatch(/finished|submitted/);
});

it("breaks no browser rule on the way", () => expect(problems).toEqual([]));
