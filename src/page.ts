import type { Lang } from "./env";

/** Placeholder look: plain, readable, right-to-left aware. The real design replaces STYLE and the markup. */
const STYLE = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;font:17px/1.55 system-ui,sans-serif}
main{max-width:36rem;margin:0 auto;padding:2rem 1.25rem 4rem}
h1{font-size:1.6rem;line-height:1.25;margin:0 0 .5rem}
h2{font-size:1.1rem;margin:2rem 0 .5rem}
label,legend{font-weight:600}
fieldset{border:0;padding:0;margin:1.5rem 0}
input[type=text],textarea{width:100%;font:inherit;padding:.7rem;border:1px solid GrayText;border-radius:6px}
.o{display:block;font-weight:400;padding:.35rem 0}
button,.b{display:inline-block;font:inherit;font-weight:600;padding:.75rem 1.25rem;border:1px solid;border-radius:6px;background:ButtonFace;color:ButtonText;text-decoration:none;cursor:pointer}
button[disabled]{opacity:.5}
.e{border:2px solid #c22;border-radius:6px;padding:.75rem 1rem;margin:1rem 0}
.n{color:GrayText;font-size:.95rem}
bdi{unicode-bidi:isolate}
summary{cursor:pointer;font-weight:600;padding:.5rem 0}
li{margin:.35rem 0;overflow-wrap:anywhere}
`;

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Text for the current language. */
export const say = (lang: Lang) => (he: string, en: string) => (lang === "he" ? he : en);

export function langOf(req: Request): Lang {
  const q = new URL(req.url).searchParams.get("lang");
  if (q === "he" || q === "en") return q;
  return /^\s*(he|iw)\b/i.test(req.headers.get("accept-language") ?? "") ? "he" : "en";
}

interface PageOptions { lang: Lang; title: string; body: string; script?: string; status?: number; formTo?: string }

export function page({ lang, title, body, script, status = 200, formTo }: PageOptions): Response {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><html lang="${lang}" dir="${lang === "he" ? "rtl" : "ltr"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Kampus</title><style nonce="${nonce}">${STYLE}</style></head>
<body><main>${body}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      // formTo: browsers also apply form-action to the redirect that follows a submitted form.
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'${formTo ? " " + formTo : ""}; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

export function problem(lang: Lang, title: string, text: string, status = 400): Response {
  return page({ lang, title, status, body: `<h1>${esc(title)}</h1><p>${esc(text)}</p>` });
}

/** For data placed inside an inline script. */
export const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));
