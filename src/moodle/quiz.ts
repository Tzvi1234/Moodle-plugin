import { parse, type HTMLElement } from "node-html-parser";
import { nodeText } from "../html";

export interface Field { name: string; kind: "choice" | "checkbox" | "select" | "text"; options?: { value: string; label: string }[]; current?: string; label?: string }
export interface Question { slot: number; number: string; type: string; status?: string; marks?: string; text: string; fields: Field[] }

/**
 * Moodle's quiz API returns each question as an HTML form. This turns it into text plus the fields
 * that can be answered; `hidden` are the bookkeeping values Moodle needs back with every save.
 */
export function readQuestion(q: any): { question: Question; hidden: { name: string; value: string }[] } {
  const root = parse(String(q.html ?? ""));
  const hidden: { name: string; value: string }[] = [];
  const fields = new Map<string, Field>();
  const labelOf = (el: HTMLElement): string => {
    const ids = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
    const id = el.getAttribute("id");
    const found = ids.map((i) => root.querySelector(`[id="${i}"]`)).filter((x) => x) as HTMLElement[];
    const label = found.length ? found : id ? root.querySelectorAll("label").filter((l) => l.getAttribute("for") === id) : [];
    return label.map(nodeText).join(" ").replace(/\s+/g, " ").trim();
  };

  for (const el of root.querySelectorAll("input, select, textarea")) {
    const name = el.getAttribute("name"), type = (el.getAttribute("type") ?? "text").toLowerCase(), value = el.getAttribute("value") ?? "";
    if (!name || !/^q\d+:\d+_/.test(name) || /_:flagged$/.test(name)) continue;
    if (el.tagName === "INPUT" && type === "hidden") {
      // A hidden twin of a radio or checkbox is only the "nothing chosen" default.
      if (/_:sequencecheck$/.test(name) || /(_answerformat|:itemid)$/.test(name)) hidden.push({ name, value });
      continue;
    }
    if (el.tagName === "INPUT" && ["submit", "button", "file"].includes(type)) continue;
    if (el.tagName === "INPUT" && type === "radio") {
      const f = fields.get(name) ?? { name, kind: "choice" as const, options: [] };
      if (value !== "-1") f.options!.push({ value, label: labelOf(el) });
      if (el.hasAttribute("checked") && value !== "-1") f.current = value;
      fields.set(name, f);
    } else if (el.tagName === "INPUT" && type === "checkbox") {
      fields.set(name, { name, kind: "checkbox", label: labelOf(el), options: [{ value: "1", label: "ticked" }, { value: "0", label: "not ticked" }], ...(el.hasAttribute("checked") ? { current: "1" } : {}) });
    } else if (el.tagName === "SELECT") {
      const row = el.closest("tr")?.querySelector("td.text");
      const chosen = el.querySelector("option[selected]")?.getAttribute("value");
      fields.set(name, {
        name, kind: "select", label: row ? nodeText(row) : labelOf(el),
        options: el.querySelectorAll("option").map((o) => ({ value: o.getAttribute("value") ?? o.text, label: o.text.trim() })),
        ...(chosen ? { current: chosen } : {}),
      });
    } else {
      const current = el.tagName === "TEXTAREA" ? el.text : value;
      fields.set(name, { name, kind: "text", ...(current ? { current } : {}) });
    }
  }
  const body = root.querySelector(".formulation") ?? root;
  const text = root.querySelector(".qtext") ?? body;
  const feedback = root.querySelector(".outcome");
  // In fill-in types the blanks sit inside the text, so keep a visible marker for each.
  for (const el of text.querySelectorAll("input, select, textarea")) if (fields.has(el.getAttribute("name") ?? "")) el.replaceWith(` [${el.getAttribute("name")}] `);
  return {
    hidden,
    question: {
      slot: Number(q.slot), number: String(q.questionnumber ?? q.number ?? q.slot), type: String(q.type),
      ...(q.status ? { status: String(q.status) } : {}),
      ...(q.mark !== undefined && q.mark !== "" ? { marks: `${q.mark} / ${q.maxmark}` } : q.maxmark ? { marks: `out of ${q.maxmark}` } : {}),
      text: nodeText(text) + (feedback ? `\n[feedback] ${nodeText(feedback)}` : ""),
      fields: [...fields.values()],
    },
  };
}
