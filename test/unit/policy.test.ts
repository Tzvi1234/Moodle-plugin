import { describe, expect, it } from "vitest";
import { flatten } from "../../src/moodle/client";
import { decide, levelOf } from "../../src/moodle/policy";
import { normalizeSite, readLaunchLink } from "../../src/moodle/site";

describe("which functions need approval", () => {
  it.each([
    ["core_course_get_contents", {}, "read"],
    ["mod_assign_save_submission", {}, "sensitive"],
    ["core_message_send_instant_messages", {}, "sensitive"],
    ["mod_forum_delete_post", {}, "sensitive"],
    ["mod_forum_view_forum", {}, "routine"],
    ["core_course_set_favourite_courses", {}, "routine"], // Moodle labels it "read"
    ["tool_mobile_call_external_functions", {}, "blocked"],
    ["tool_mobile_get_autologin_key", {}, "blocked"],
    ["local_someplugin_wipe_everything", {}, "sensitive"],
    ["local_someplugin_view_and_delete", {}, "sensitive"],
    ["mod_quiz_process_attempt", { finishattempt: false }, "sensitive"],
    ["mod_quiz_process_attempt", { finishattempt: "true" }, "page"],
    ["mod_quiz_process_attempt", { timeup: 1 }, "page"],
    ["core_calendar_create_calendar_events", { events: [{ name: "x", eventtype: "user" }] }, "routine"],
    ["core_calendar_create_calendar_events", { events: [{ name: "x", eventtype: "course", courseid: 2 }] }, "sensitive"],
    ["core_calendar_create_calendar_events", { events: [{ name: "x", eventtype: "user", groupid: 2 }] }, "sensitive"],
    ["mod_lti_get_tool_launch_data", {}, "blocked"],
    ["tool_moodlenet_verify_webfinger", {}, "sensitive"],
    ["tool_mobile_get_content", {}, "sensitive"],
  ])("%s %j is %s", (fn, args, level) => expect(levelOf(fn, args)).toBe(level));

  it("follows the user's choice", () => {
    expect(decide("sensitive", "readonly")).toBe("deny");
    expect(decide("routine", "sensitive")).toBe("run");
    expect(decide("routine", "all")).toBe("ask");
    expect(decide("sensitive", "none")).toBe("run");
    expect(decide("page", "none")).toBe("page");
  });
});

describe("arguments sent to Moodle", () => {
  it("uses Moodle's nested format", () => {
    expect(flatten({ a: [{ b: 1, c: true }], d: "x", e: undefined })).toEqual([["a[0][b]", "1"], ["a[0][c]", "1"], ["d", "x"]]);
  });
  it.each([" wsfunction", "wsfunction", "wstoken", "moodlewsrestformat", "a.b", "a b", "finishattempt[0]"])("refuses the name %j", (k) => {
    expect(() => flatten({ [k]: "1" })).toThrow();
  });
  it("refuses odd nested names", () => expect(() => flatten({ a: { "x][y": 1 } })).toThrow());
});

describe("site address", () => {
  it.each([
    ["moodle.jct.ac.il", "https://moodle.jct.ac.il"],
    ["https://moodle.jct.ac.il/my/", "https://moodle.jct.ac.il"],
    ["http://uni.example.edu/moodle/course/view.php?id=4", "https://uni.example.edu/moodle"],
    ["https://uni.example.edu/moodle/login/index.php", "https://uni.example.edu/moodle"],
  ])("%s", (typed, root) => expect(normalizeSite(typed)).toBe(root));
  it.each(["localhost", "http://127.0.0.1", "169.254.169.254", "https://2130706433", "https://a.internal", "https://x.edu:8443", "https://u:p@x.edu", "ftp://x.edu", "", "https://[::1]"])("refuses %j", (t) => {
    expect(() => normalizeSite(t)).toThrow();
  });
});

describe("the link copied from Moodle", () => {
  // md5("https://m.example.edu" + "abc"), computed with md5sum
  const signature = "8631e7b80ca23c641beb923a3203c973", token = "0123456789abcdef0123456789abcdef";
  const link = (s: string) => "moodlemobile://token=" + btoa(`${s}:::${token}:::private`);
  it("gives the token when it belongs to this attempt", () => expect(readLaunchLink("  " + link(signature), ["https://m.example.edu"], "abc")).toEqual({ token }));
  it("survives percent-encoding", () => expect(readLaunchLink(encodeURIComponent(link(signature)).replace("%3A%2F%2F", "://").replace("%3D", "="), ["https://m.example.edu"], "abc")).toEqual({ token }));
  it("refuses a link from another attempt", () => expect(readLaunchLink(link(signature), ["https://m.example.edu"], "other")).toEqual({ problem: "wrong_link" }));
  it("refuses other text", () => expect(readLaunchLink("Click here to launch the app", ["https://m.example.edu"], "abc")).toEqual({ problem: "not_a_link" }));
});
