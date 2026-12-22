import { unzipSync, strFromU8 } from "fflate";
import { htmlToText } from "./html";

export const MAX_FILE = 25 * 1024 * 1024;
const MAX_UNPACKED = 15 * 1024 * 1024;

export type Extracted = { kind: "text"; text: string } | { kind: "image"; mime: string } | { kind: "none"; reason: string };

/** Pulls the text out of a study file. Office files are zips of XML; PDFs go through pdf.js. */
export async function extract(name: string, mime: string, bytes: Uint8Array): Promise<Extracted> {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  try {
    if (ext === "pdf" || mime === "application/pdf") {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const { text } = await extractText(await getDocumentProxy(bytes.slice()), { mergePages: false });
      const pages = text.map((t, i) => `[page ${i + 1}]\n${t.trim()}`);
      return text.some((t) => t.trim()) ? { kind: "text", text: pages.join("\n\n") } : { kind: "none", reason: "The PDF has no text layer (probably a scan)" };
    }
    if (ext === "docx") return { kind: "text", text: ooxml(unzip(bytes, /^word\/document\.xml$/)["word/document.xml"]) };
    if (ext === "pptx") {
      const slides = unzip(bytes, /^ppt\/slides\/slide\d+\.xml$/);
      const order = Object.keys(slides).sort((a, b) => num(a) - num(b));
      return { kind: "text", text: order.map((k) => `[slide ${num(k)}]\n${ooxml(slides[k])}`).join("\n\n") };
    }
    if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) return { kind: "image", mime };
    if (ext === "html" || ext === "htm" || mime.startsWith("text/html")) return { kind: "text", text: htmlToText(decode(bytes)) };
    const TEXT = /^(txt|md|csv|tsv|json|xml|tex|py|java|c|h|cpp|hpp|cs|js|ts|m|r|sql|sh|asm|s|hs|ml|pl|v|vhd|ipynb|yaml|yml|ini|log|srt|vtt)$/;
    if (TEXT.test(ext) || mime.startsWith("text/")) return { kind: "text", text: decode(bytes) };
  } catch (e) {
    return { kind: "none", reason: `The file could not be read (${e instanceof Error ? e.message : "damaged"})` };
  }
  return { kind: "none", reason: `Text cannot be extracted from .${ext || "?"} files` };
}

const num = (s: string) => Number(/(\d+)\.xml$/.exec(s)?.[1] ?? 0);

function unzip(bytes: Uint8Array, want: RegExp): Record<string, Uint8Array> {
  let total = 0;
  return unzipSync(bytes, {
    filter: (f) => {
      if (!want.test(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_UNPACKED) throw new Error("too large when unpacked");
      return true;
    },
  });
}

function ooxml(data: Uint8Array | undefined): string {
  if (!data) throw new Error("not a valid Office file");
  return strFromU8(data)
    .replace(/<(?:w:tab|w:br|a:br)\b[^<>]*>/g, (m) => (m.includes("tab") ? "\t" : "\n"))
    .replace(/<\/(?:w:p|a:p)>/g, "\n").replace(/<\/w:tc>/g, " | ")
    .replace(/<[^<>]+>/g, "") // excluding "<" keeps this linear on hostile files
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10))).replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n").trim();
}

function decode(bytes: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1255").decode(bytes); }
}
