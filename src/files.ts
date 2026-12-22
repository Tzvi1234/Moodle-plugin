import type { Connection, Env, Lang } from "./env";
import { MAX_FILE } from "./extract";
import { Moodle, MoodleError } from "./moodle/client";
import { submitAssignment } from "./moodle/assign";
import { esc, js, langOf, page, problem, say } from "./page";
import { open, seal } from "./seal";
import { count } from "./stats";

/**
 * Links a person (or an agent that can fetch) opens outside the conversation. Each is a sealed,
 * short-lived permission for one thing. Files stream through; nothing is kept.
 */
type Access = Pick<Connection, "site" | "token" | "lang">;
interface FileLink { a: Access; url: string; name: string }
interface BundleLink { a: Access; course: number; cmids?: number[]; title: string }
interface UploadLink { a: Access; user?: { assign: number; course: number; name: string; statement?: string } }
interface FinishLink { a: Access; attempt: number; quiz: string; graded: boolean; answered: string }

const FILE_TTL = 15 * 60, PAGE_TTL = 60 * 60;
const access = (c: Access): Access => ({ site: c.site, token: c.token, lang: c.lang });

export const fileLink = async (env: Env, origin: string, c: Access, url: string, name: string) =>
  `${origin}/f/${await seal(env, "file", { a: access(c), url, name } satisfies FileLink, FILE_TTL)}`;
export const bundleLink = async (env: Env, origin: string, c: Access, course: number, title: string, cmids?: number[]) =>
  `${origin}/d/${await seal(env, "bundle", { a: access(c), course, title, ...(cmids ? { cmids } : {}) } satisfies BundleLink, PAGE_TTL)}`;
/** With `user`: a page for a person that also submits. Without: an address where an agent can only put files. */
export const uploadLink = async (env: Env, origin: string, c: Access, user?: UploadLink["user"]) =>
  `${origin}/u/${await seal(env, "upload", { a: access(c), ...(user ? { user } : {}) } satisfies UploadLink, PAGE_TTL)}`;
export const finishLink = async (env: Env, origin: string, c: Access, x: Omit<FinishLink, "a">) =>
  `${origin}/q/${await seal(env, "finish", { a: access(c), ...x } satisfies FinishLink, PAGE_TTL)}`;

const gone = (lang: Lang) => problem(lang, say(lang)("הקישור פג", "This link has expired"), say(lang)("בקש מהסוכן קישור חדש.", "Ask your agent for a new one."), 410);
const moodleOf = (env: Env, a: Access) => new Moodle(a, (fn) => count(env, fn));

export interface CourseFile { cmid: number; module: string; section: string; name: string; path: string; size: number; url: string }

export async function courseFiles(moodle: Moodle, course: number, cmids?: number[]): Promise<CourseFile[]> {
  const sections = await moodle.call<any[]>("core_course_get_contents", { courseid: course });
  const out: CourseFile[] = [];
  for (const s of sections) for (const m of s.modules ?? []) {
    if (cmids && !cmids.includes(m.id)) continue;
    for (const f of m.contents ?? []) {
      // type "url" entries point at other sites; a page's index.html is its body, not a file.
      if (f.type !== "file" || !moodle.ownsFile(f.fileurl) || (m.modname === "page" && f.filename === "index.html")) continue;
      out.push({ cmid: m.id, module: m.name, section: s.name, name: f.filename, path: f.filepath ?? "/", size: Number(f.filesize ?? 0), url: f.fileurl });
    }
  }
  return out;
}

export async function download(req: Request, env: Env, sealed: string): Promise<Response> {
  const link = await open<FileLink>(env, "file", sealed);
  if (!link) return gone(langOf(req));
  let res: Response;
  try { res = await moodleOf(env, link.a).file(link.url); } catch (e) { return failed(link.a.lang, e); }
  const headers = new Headers({
    // Always a download, never shown here: a file from a course must not run as a page of this site.
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="${link.name.replace(/[^\x20-\x7e]|["\\%]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(link.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16))}`,
    "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "referrer-policy": "no-referrer",
  });
  const size = res.headers.get("content-length");
  if (size && !res.headers.get("content-encoding")) headers.set("content-length", size);
  if (req.method === "HEAD") { await res.body?.cancel(); return new Response(null, { headers }); }
  return new Response(res.body, { headers });
}

export async function bundlePage(req: Request, env: Env, sealed: string): Promise<Response> {
  const link = await open<BundleLink>(env, "bundle", sealed);
  if (!link) return gone(langOf(req));
  const { lang } = link.a, t = say(lang);
  let files: CourseFile[];
  try { files = await courseFiles(moodleOf(env, link.a), link.course, link.cmids); } catch (e) { return failed(lang, e); }
  const origin = new URL(req.url).origin;
  const items = await Promise.all(files.map(async (f) => ({ ...f, href: await fileLink(env, origin, link.a, f.url, f.name) })));
  const total = files.reduce((s, f) => s + f.size, 0);
  const zipNames = uniquePaths(files);
  const body = `<h1><bdi>${esc(link.title)}</bdi></h1>
<p>${t(`${files.length} קבצים, ${size(total)}`, `${files.length} files, ${size(total)}`)}</p>
${files.length > 1 && total < 500e6 ? `<p><button id="all">${t("הורד הכול כ-ZIP", "Download all as ZIP")}</button> <span id="s" role="status"></span></p>` : ""}
<ul>${items.map((f) => `<li><a href="${esc(f.href)}"><bdi>${esc(f.name)}</bdi></a> <span class="n"><bdi>${esc(f.section)}</bdi> · ${size(f.size)}</span></li>`).join("")}</ul>`;
  const script = `const F=${js(items.map((f, i) => [f.href, zipNames[i]]))};${ZIP}
const b=document.getElementById("all"),s=document.getElementById("s");
if(b)b.onclick=async()=>{b.disabled=true;try{const parts=[];let i=0;for(const [u,n] of F){s.textContent=(++i)+" / "+F.length;const r=await fetch(u);if(!r.ok)throw 0;parts.push([n,new Uint8Array(await r.arrayBuffer())])}
const a=document.createElement("a");a.href=URL.createObjectURL(zip(parts));a.download=${js(link.title.replace(/[\\/:*?"<>|]/g, " ").trim() + ".zip")};a.click();s.textContent=""}catch(e){s.textContent=${js(t("משהו נכשל. נסה להוריד את הקבצים אחד אחד.", "Something failed. Try the files one by one."))}}b.disabled=false}`;
  return page({ lang, title: link.title, body, script });
}

/** The browser builds the ZIP (stored, not compressed), so the server does no heavy work. */
const ZIP = `const T=new Uint32Array(256).map((_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n});
function crc(d){let c=-1;for(let i=0;i<d.length;i++)c=T[(c^d[i])&255]^(c>>>8);return(c^-1)>>>0}
function zip(files){const out=[],dir=[];let at=0,dl=0;for(const [name,d] of files){const n=new TextEncoder().encode(name),c=crc(d),h=(cd)=>{const b=new DataView(new ArrayBuffer(cd?46:30));let p=0;const w=v=>{b.setUint16(p,v,true);p+=2},l=v=>{b.setUint32(p,v,true);p+=4};l(cd?0x02014b50:0x04034b50);if(cd)w(20);w(20);w(0x800);w(0);w(0);w(33);l(c);l(d.length);l(d.length);w(n.length);w(0);if(cd){w(0);w(0);w(0);l(0);l(at)}return b.buffer};
dir.push(h(1),n);dl+=46+n.length;out.push(h(0),n,d);at+=30+n.length+d.length}
const e=new DataView(new ArrayBuffer(22));e.setUint32(0,0x06054b50,true);e.setUint16(8,files.length,true);e.setUint16(10,files.length,true);e.setUint32(12,dl,true);e.setUint32(16,at,true);return new Blob([...out,...dir,e.buffer],{type:"application/zip"})}`;

function uniquePaths(files: CourseFile[]): string[] {
  const seen = new Set<string>();
  const clean = (s: string) => s.replace(/[\\/:*?"<>|\p{C}]/gu, " ").replace(/^[\s.]+|[\s.]+$/g, "") || "_";
  return files.map((f) => {
    const base = `${clean(f.section)}/${clean(f.name)}`;
    let name = base;
    for (let i = 2; seen.has(name.toLowerCase()); i++) name = base.replace(/(\.[^./]*)?$/, ` (${i})$1`);
    seen.add(name.toLowerCase());
    return name;
  });
}

const size = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

function failed(lang: Lang, e: unknown): Response {
  if (!(e instanceof MoodleError)) throw e;
  return problem(lang, say(lang)("המודל לא אישר את הבקשה", "Moodle refused the request"), e.message, 502);
}

// ---------- uploads ----------

export async function uploadPage(req: Request, env: Env, sealed: string): Promise<Response> {
  const link = await open<UploadLink>(env, "upload", sealed);
  if (!link) return gone(langOf(req));
  const { lang } = link.a, t = say(lang), u = link.user;
  if (!u) return problem(lang, t("כתובת לסוכנים", "An address for agents"), t("לכאן סוכן מעלה קבצים בעצמו. בקש ממנו קישור להגשה.", "Agents send files here themselves. Ask yours for a submission link."), 405);
  const body = `<h1>${t("הגשת מטלה", "Submit assignment")}</h1><p><b><bdi>${esc(u.name)}</bdi></b></p>
<label for="f">${t("בחר קבצים (עד 25MB לקובץ)", "Choose files (up to 25 MB each)")}</label><p><input id="f" type="file" multiple></p>
${u.statement ? `<label class="o"><input id="a" type="checkbox"> <bdi>${esc(u.statement)}</bdi></label>` : ""}
<p><button id="go">${t("הגש", "Submit")}</button></p><p id="s" role="status"></p>`;
  const script = `const g=document.getElementById("go"),f=document.getElementById("f"),a=document.getElementById("a"),s=document.getElementById("s"),base=location.pathname;
g.onclick=async()=>{if(!f.files.length||(a&&!a.checked)){s.textContent=${js(t("צריך לבחור קובץ ולאשר את ההצהרה, אם יש.", "Choose a file, and accept the statement if there is one."))};return}
g.disabled=true;try{let d=0;for(const x of f.files){s.textContent=x.name;const r=await fetch(base+"/file?draft_id="+d+"&name="+encodeURIComponent(x.name),{method:"POST",body:x});const j=await r.json();if(!r.ok)throw new Error(j.error);d=j.draft_id}
const r=await fetch(base+"/submit",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({draft_id:d,statement:!!a})}),j=await r.json();if(!r.ok)throw new Error(j.error);
s.textContent=j.message;f.disabled=true}catch(e){s.textContent=e.message;g.disabled=false}}`;
  return page({ lang, title: t("הגשת מטלה", "Submit assignment"), body, script });
}

export async function uploadAction(req: Request, env: Env, sealed: string, action: string): Promise<Response> {
  const link = await open<UploadLink>(env, "upload", sealed);
  if (!link) return Response.json({ error: "This link has expired" }, { status: 410 });
  const t = say(link.a.lang), moodle = moodleOf(env, link.a);
  try {
    if (action === "file") {
      const q = new URL(req.url).searchParams;
      const name = (q.get("name") ?? "").replace(/[\\/\p{C}]/gu, "_").slice(0, 200);
      const declared = Number(req.headers.get("content-length") ?? 0);
      if (!name) return Response.json({ error: "Add ?name=<file name>" }, { status: 400 });
      if (declared > MAX_FILE) return Response.json({ error: "The file is larger than 25 MB" }, { status: 413 });
      const content = await req.blob();
      if (!content.size || content.size > MAX_FILE) return Response.json({ error: "The file is empty or larger than 25 MB" }, { status: 413 });
      return Response.json({ draft_id: await moodle.upload(name, content, Number(q.get("draft_id")) || 0), name });
    }
    if (action === "submit" && link.user) {
      const body = await req.json() as any;
      const done = await submitAssignment(moodle, { assign: link.user.assign, course: link.user.course, draft: Number(body?.draft_id) || undefined, finalize: true, acceptStatement: body?.statement === true });
      return Response.json({ message: done.submitted ? t("הוגש בהצלחה. אפשר לסגור את העמוד.", "Submitted. You can close this page.") : t("נשמר כטיוטה, עוד לא הוגש.", "Saved as a draft, not submitted yet.") });
    }
  } catch (e) {
    if (e instanceof MoodleError) return Response.json({ error: e.message }, { status: 502 });
    throw e;
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}

// ---------- finishing a quiz ----------

export async function finishPage(req: Request, env: Env, sealed: string): Promise<Response> {
  const link = await open<FinishLink>(env, "finish", sealed);
  if (!link) return gone(langOf(req));
  const { lang } = link.a, t = say(lang);
  if (req.method === "POST") {
    try { await moodleOf(env, link.a).call("mod_quiz_process_attempt", { attemptid: link.attempt, finishattempt: true }); } catch (e) { return failed(lang, e); }
    return page({ lang, title: t("הבוחן הוגש", "Quiz submitted"), body: `<h1>${t("הבוחן הוגש", "Quiz submitted")}</h1><p>${t("אפשר לחזור לסוכן ולבקש את התוצאות.", "Go back to your agent and ask for the results.")}</p>` });
  }
  const body = `<h1>${t("להגיש את הבוחן?", "Submit this quiz?")}</h1><p><b><bdi>${esc(link.quiz)}</bdi></b></p><p>${esc(link.answered)}</p>
${link.graded ? `<div class="e">${t("לבוחן הזה יש ציון. בדוק שהתשובות שלך ושהשימוש ב-AI מותר בקורס. האחריות עליך.", "This quiz is graded. Make sure the answers are yours and that using AI is allowed in this course. You are responsible for it.")}</div>` : ""}
<p>${t("אחרי ההגשה אי אפשר לשנות תשובות.", "Answers cannot be changed after submitting.")}</p><form method="post"><button>${t("הגש את הבוחן", "Submit the quiz")}</button></form>`;
  return page({ lang, title: t("הגשת בוחן", "Submit quiz"), body });
}
