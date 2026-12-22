import { expect, it } from "vitest";
import { langOf } from "../../src/page";

const lang = (query: string, header?: string) => langOf(new Request("https://kampus.test/authorize" + query, { headers: header ? { "accept-language": header } : {} }));

it("speaks Hebrew also to a browser that is set to English", () => {
  expect(lang("", "en-US,en;q=0.9")).toBe("he");
  expect(lang("")).toBe("he");
  expect(lang("?lang=other")).toBe("he");
});

it("speaks English when asked to", () => {
  expect(lang("?lang=en", "he-IL")).toBe("en");
  expect(lang("?lang=he", "en-US")).toBe("he");
});
