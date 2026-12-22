import { parse, type HTMLElement, NodeType } from "node-html-parser";

const BLOCK = new Set(["P", "DIV", "LI", "TR", "H1", "H2", "H3", "H4", "H5", "H6", "BR", "UL", "OL", "TABLE", "SECTION", "BLOCKQUOTE", "PRE", "FIELDSET"]);
const MAX_PARSED = 100_000;
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT"]);

/** Readable text of an HTML fragment, keeping links and image descriptions. */
export function htmlToText(html: unknown): string {
  if (typeof html !== "string" || !html) return "";
  if (!/[<&]/.test(html)) return html.trim();
  // Parsing deeply nested markup is slow, so very large pages get a plain linear pass.
  if (html.length <= MAX_PARSED) try { return nodeText(parse(html)); } catch { /* nested too deep */ }
  return html.replace(/<[^<>]*>/g, "\n").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s*\n\s*/g, "\n").trim();
}

export function nodeText(root: HTMLElement): string {
  let out = "";
  const walk = (el: HTMLElement) => {
    for (const n of el.childNodes) {
      if (n.nodeType === NodeType.TEXT_NODE) { out += n.text.replace(/\s+/g, " "); continue; }
      const e = n as HTMLElement;
      if (!e.tagName || SKIP.has(e.tagName) || /\b(accesshide|visually-hidden|sr-only)\b/.test(e.getAttribute("class") ?? "")) continue;
      if (e.tagName === "IMG") { out += `[image: ${e.getAttribute("alt") || "no description"} ${e.getAttribute("src") ?? ""}]`; continue; }
      const block = BLOCK.has(e.tagName);
      if (block) out += "\n";
      if (e.tagName === "LI") out += "- ";
      const start = out.length;
      walk(e);
      const href = e.tagName === "A" && e.getAttribute("href");
      if (href && /^https?:/.test(href) && out.slice(start).trim() !== href) out += ` (${href})`;
      if (e.tagName === "TD" || e.tagName === "TH") out += " | ";
      if (block) out += "\n";
    }
  };
  walk(root);
  return out.replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const textToHtml = (text: string) =>
  text.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`).join("");
