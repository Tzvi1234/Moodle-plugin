import { strToU8, zipSync } from "fflate";
import { afterEach, expect, it, vi } from "vitest";
import { extract } from "../../src/extract";
import { htmlToText } from "../../src/html";
import { redact } from "../../src/moodle/client";
import { inspectSite, readLaunchLink } from "../../src/moodle/site";
import { readCapped } from "../../src/read";
import { createHash } from "node:crypto";

afterEach(() => vi.unstubAllGlobals());

it("does not accept another Moodle's link for a fake site", async () => {
  const config = { wwwroot: "https://real.example.edu", httpswwwroot: "https://fake.example.com", enablewebservices: 1, enablemobilewebservice: 1 };
  vi.stubGlobal("fetch", async () => Response.json([{ data: config }]));
  const site = await inspectSite({ KAMPUS_KEY: "" }, "fake.example.com");
  const signature = createHash("md5").update("https://real.example.edu" + "pass").digest("hex");
  expect(readLaunchLink("moodlemobile://token=" + btoa(`${signature}:::${"a".repeat(32)}`), site.roots, "pass")).toEqual({ problem: "wrong_link" });
});

it("still accepts a site that spells its root with http", async () => {
  vi.stubGlobal("fetch", async () => Response.json([{ data: { wwwroot: "http://m.example.edu", httpswwwroot: "https://m.example.edu", enablewebservices: 1, enablemobilewebservice: 1 } }]));
  expect((await inspectSite({ KAMPUS_KEY: "" }, "m.example.edu")).roots).toEqual(["http://m.example.edu", "https://m.example.edu"]);
});

it("handles files built to waste time", async () => {
  const start = Date.now();
  await extract("a.docx", "", zipSync({ "word/document.xml": strToU8("<".repeat(3_000_000)) }));
  await extract("b.docx", "", zipSync({ "word/document.xml": strToU8("<w:tab ".repeat(400_000)) }));
  expect(htmlToText("<div>".repeat(300_000) + "end")).toContain("end");
  htmlToText("<div>".repeat(19_000));
  expect(Date.now() - start).toBeLessThan(4000);
});

it("stops reading at the limit when no length is declared", async () => {
  const body = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1000)); } });
  expect(await readCapped(new Response(body), 5000)).toBeNull();
});

it("hides activity secrets", () => {
  expect(redact({ ltis: [{ name: "x", password: "s", resourcekey: "k", servicesalt: "z" }] }, "t")).toEqual({ ltis: [{ name: "x" }] });
});
