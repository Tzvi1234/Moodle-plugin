import type { Env, Lang } from "./env";

/** The plain look: readable, right-to-left aware, one step at a time. DESIGN_URL adds a stylesheet on top of it. */
const STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;font:17px/1.55 system-ui,sans-serif;background:#fff;color:#15191d}
main,.top{max-width:36rem;margin:0 auto;padding:1.5rem 1.25rem}
.top{display:flex;align-items:center;gap:1rem}
.logo{font-weight:700}
.back{order:-1}
.count{display:flex;align-items:center;gap:.6rem;margin:0;margin-inline-start:auto}
.count progress{width:6rem}
h1{font-size:1.7rem;line-height:1.2;margin:0 0 .75rem}h1:focus{outline:0}
h2{font-size:1.1rem;margin:2rem 0 .5rem}
label,legend{font-weight:600}
fieldset{border:0;padding:0;margin:1rem 0}
input[type=text],textarea{width:100%;font:inherit;padding:.7rem;border:1px solid #767676;border-radius:6px}
.o{display:block;font-weight:600;padding:.5rem 0;cursor:pointer}.o .n{display:block;font-weight:400}
button,.b{display:inline-block;font:inherit;font-weight:600;padding:.75rem 1.25rem;border:1px solid;border-radius:6px;background:#eee;color:inherit;text-decoration:none;cursor:pointer}
button[disabled]{opacity:.5}
.e{border:2px solid #b22e18;border-radius:6px;padding:.75rem 1rem;margin:1rem 0}
.n{color:#5a5f66;font-size:.95rem}
.addr{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;margin:1rem 0}.addr bdi{overflow-wrap:anywhere}
.demo b{color:#0645ad;text-decoration:underline;font-weight:400}.demo>i,.demo>p{display:none}
bdi{unicode-bidi:isolate}
body:not(.live) :is(.next[type=button],.copy){display:none}
summary{cursor:pointer;font-weight:600;padding:.5rem 0}
li{margin:.35rem 0;overflow-wrap:anywhere}
`;

const LOGO = `<svg aria-hidden="true" viewBox="0 0 64 64" width="26" height="26" fill="none" stroke-width="13"><path d="M14 5v54" stroke="currentColor"/><path d="M27 32A25 25 0 0 0 52 5" stroke="currentColor"/><path d="M27 32A25 25 0 0 1 52 59" stroke="#E8543C"/></svg>`;

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Text for the current language. */
export const say = (lang: Lang) => (he: string, en: string) => (lang === "he" ? he : en);

/** Hebrew unless asked otherwise. Many of our users keep their browser in English, so its language says little. */
export function langOf(req: Request): Lang {
  return new URL(req.url).searchParams.get("lang") === "en" ? "en" : "he";
}

/** Set once per process from the configuration: where the stylesheet, fonts and pictures of the design are. */
let design: { css: string; origin: string } | null = null;
export function useDesign(env: Env): void {
  design = env.DESIGN_URL ? { css: env.DESIGN_URL.replace(/\/+$/, "") + "/app.css", origin: new URL(env.DESIGN_URL).origin } : null;
}

interface PageOptions { lang: Lang; title: string; body: string; script?: string; status?: number; kind?: string }

export function page({ lang, title, body, script, status = 200, kind = "plain" }: PageOptions): Response {
  const nonce = crypto.randomUUID(), from = design ? " " + design.origin : "";
  const html = `<!doctype html><html lang="${lang}" dir="${lang === "he" ? "rtl" : "ltr"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Kampus</title><style nonce="${nonce}">${STYLE}</style>${design ? `<link rel="stylesheet" href="${esc(design.css)}">` : ""}</head>
<body class="${kind}"><header class="top"><span class="logo" dir="ltr">${LOGO} Kampus</span></header><main>${body}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'${from}; script-src 'nonce-${nonce}'; connect-src 'self';${design ? ` font-src${from}; img-src${from};` : ""} form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

/** One question of the connection. `next` is the text of the button, or false where the step has its own way on. */
export interface Step { title: string; body: string; room: string; next?: string | false }

/** All steps are in the page, so without scripts it is one ordinary form. */
export function steps(lang: Lang, list: Step[], first: number, total: number, after: string): string {
  const t = say(lang);
  return list.map((s, i) => `<section class="step" data-room="${s.room}"><div class="in"><h1 tabindex="-1">${s.title}</h1>
${s.body}
${s.next === false ? "" : `<p class="go"><button${i < list.length - 1 ? ' type="button"' : ""} class="next">${s.next ?? t("הבא", "Next")}</button></p>`}</div><span class="door" data-room="${list[i + 1]?.room ?? after}" aria-hidden="true"></span></section>`).join("\n")
    + `<template id="bar"><button type="button" class="back" aria-label="${t("חזרה", "Back")}">${lang === "he" ? "→" : "←"}</button><p class="count"><b></b><progress max="${total}" aria-label="${t("התקדמות", "Progress")}"></progress></p></template><template id="at">${first}</template>`;
}

/** Shows one step at a time. The next room is seen through a door, and the page walks through it. */
export const stepScript = (start: number) => `
const S=[...document.querySelectorAll(".step")],Q=(s,n)=>(n||document).querySelector(s),first=+Q("#at").innerHTML,top_=Q(".top"),calm=matchMedia("(prefers-reduced-motion:reduce)").matches||!S[0].animate;
top_.append(Q("#bar").content);const back=Q(".back"),bar=Q("progress");let at=${start},moving=false;document.body.classList.add("live");
const inputs=(s)=>[...s.querySelectorAll("input,textarea")],far=()=>{const i=S.findIndex((s)=>!inputs(s).every((x)=>x.validity.valid));return i<0?S.length-1:i};
// The browser's own Back goes one question back. Answers may be gone after a reload, so never past an unanswered one.
if(history.state&&history.state.at>=0)at=Math.min(history.state.at,far());history.replaceState({at,d:(history.state||{}).d||0},"");
const label=()=>{Q(".count b").textContent=(first+at)+"/"+bar.max;bar.value=first+at;back.style.visibility=at?"":"hidden";document.body.dataset.room=S[at].dataset.room};
const shape=(n)=>{const b=n&&n.getBoundingClientRect(),r=b&&b.width/2;return b&&b.width?"inset("+Math.max(0,b.top)+"px "+(innerWidth-b.right)+"px "+Math.max(0,innerHeight-b.bottom)+"px "+b.left+"px round "+r+"px "+r+"px 0px 0px)":"inset(100% 50% 0px 50% round 200px 200px 0px 0px)"},open_="inset(0px 0px 0px 0px round 0px 0px 0px 0px)";
async function go(n,how="push"){if(moving||n===at||!S[n])return;const d=history.state.d;if(how==="push")history.pushState({at:n,d:d+1},"");if(how==="stay")history.replaceState({at:n,d},"");
const a=S[at],b=S[n],on=n>at;moving=true;const door=on?shape(Q(".door",a)):null;b.hidden=false;b.scrollTop=0;at=n;
if(!calm&&getComputedStyle(b).position==="fixed"){const e={duration:on?850:560,easing:"cubic-bezier(.65,0,.35,1)",fill:"both"},ends=on?[b,door,open_]:[a,open_,shape(Q(".door",b))];ends[0].style.zIndex=2;
const run=[ends[0].animate([{clipPath:ends[1]},{clipPath:ends[2]}],e),Q(".in",on?b:a).animate(on?[{transform:"scale(.75)",opacity:0},{transform:"none",opacity:1}]:[{transform:"none",opacity:1},{transform:"scale(.75)",opacity:0}],e)];
label();await Promise.all(run.map((x)=>x.finished)).catch(()=>{});a.hidden=true;run.forEach((x)=>x.cancel());ends[0].style.zIndex=""}else{a.hidden=true;label()}
moving=false;Q("h1",b).focus({preventScroll:true})}
const ready=()=>inputs(S[at]).every((x)=>x.reportValidity());
const forward=()=>{if(!moving&&ready())go(at+1)};
addEventListener("popstate",(e)=>{const n=Math.min(e.state?e.state.at:0,far()),then=()=>moving?setTimeout(then,60):go(n,"pop");then()});
S.forEach((s,i)=>{s.hidden=i!==at;const n=Q(".next[type=button]",s);if(n)n.onclick=forward});back.onclick=()=>{if(moving)return;history.state.d?history.back():go(at-1,"stay")};label();
for(const c of document.querySelectorAll(".copy"))c.onclick=async()=>{const u=c.dataset.url;try{await navigator.clipboard.writeText(u);c.textContent=c.dataset.done}catch(e){prompt("",u)}dispatchEvent(new Event("copied"))};
`;

export function problem(lang: Lang, title: string, text: string, status = 400): Response {
  return page({ lang, title, status, body: `<h1>${esc(title)}</h1><p>${esc(text)}</p>` });
}

/** For data placed inside an inline script. */
export const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));
