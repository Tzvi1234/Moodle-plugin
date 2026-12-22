import type { Approval, Connection, Env, Lang, Role } from "./env";
import { esc, js, langOf, page, problem, say } from "./page";
import { now, open, seal, sha256 } from "./seal";
import { Moodle, MoodleError } from "./moodle/client";
import { count } from "./stats";
import { inspectSite, launchUrl, linkSignatures, readLaunchLink, SiteError, type SiteInfo } from "./moodle/site";

/**
 * OAuth 2.1 for public clients (authorization code + PKCE), with nothing stored on the server:
 * client ids, requests, codes and tokens are all sealed values. The price is that a single token
 * cannot be revoked here; codes live one minute and are useless without the client's PKCE verifier.
 */
const ACCESS_TTL = 3600;
const CONNECTION_TTL = 90 * 86400;
const ROLES: Role[] = ["student", "grader", "teacher"];
const APPROVALS: Approval[] = ["sensitive", "all", "readonly", "none"];

interface Client { name: string; uris: string[] }
interface AuthRequest { browser: string; client: string; name: string; redirect: string; state: string | null; challenge: string; resource: string }
interface Flow { req: AuthRequest; site: SiteInfo; passport: string; role: Role; approval: Approval; lang: Lang; tz: string }
interface Code { conn: Connection; client: string; redirect: string; challenge: string }
interface Tokens { conn: Connection; client: string }

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { ...CORS, "cache-control": "no-store", ...headers } });
const oauthError = (error: string, error_description: string, status = 400) => json({ error, error_description }, status);

export function protectedResource(origin: string): Response {
  return json({
    resource: origin + "/mcp", authorization_servers: [origin], scopes_supported: ["moodle", "offline_access"],
    bearer_methods_supported: ["header"], resource_name: "Kampus",
  });
}

export function serverMetadata(origin: string): Response {
  return json({
    issuer: origin,
    authorization_endpoint: origin + "/authorize",
    token_endpoint: origin + "/token",
    registration_endpoint: origin + "/register",
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["moodle", "offline_access"],
    authorization_response_iss_parameter_supported: true,
  });
}

// ---------- registration ----------

const isLoopback = (u: URL) => u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);

function goodRedirect(text: unknown): text is string {
  if (typeof text !== "string" || text.length > 500) return false;
  let u: URL;
  try { u = new URL(text); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  // The host is also written into a Content-Security-Policy header, where ";" would be a separator.
  if (u.protocol === "https:") return /^[a-z0-9.-]+$/i.test(u.hostname);
  if (isLoopback(u)) return true;
  // Desktop apps use their own scheme, such as cursor://
  return /^[a-z][a-z0-9.+-]*:\/\//i.test(text) && !/^(https?|javascript|data|vbscript|file|blob|about|ftp|wss?|view-source|moodlemobile):/i.test(text);
}

export async function register(req: Request, env: Env): Promise<Response> {
  const text = await req.text();
  if (text.length > 20_000) return oauthError("invalid_client_metadata", "Too large");
  let body: any;
  try { body = JSON.parse(text); } catch { return oauthError("invalid_client_metadata", "Expected JSON"); }
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(goodRedirect)) {
    return oauthError("invalid_redirect_uri", "redirect_uris must be 1-10 https, loopback or app-scheme addresses");
  }
  const name = String(body.client_name ?? "").replace(/[\p{C}]/gu, "").slice(0, 60);
  const client: Client = { name, uris };
  return json({
    client_id: await seal(env, "client", client, null), client_id_issued_at: now(), client_name: name, redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
  }, 201);
}

function redirectAllowed(uris: string[], wanted: string): boolean {
  if (uris.includes(wanted)) return true;
  // Command-line apps pick a free port each time (RFC 8252, 7.3).
  try {
    const w = new URL(wanted);
    if (!isLoopback(w)) return false;
    return uris.some((x) => { const u = new URL(x); return isLoopback(u) && u.hostname === w.hostname && u.pathname === w.pathname && u.search === w.search; });
  } catch { return false; }
}

// ---------- the connect pages ----------

const KNOWN: [RegExp, string][] = [
  [/(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/, "Claude"], [/(^|\.)(chatgpt\.com|openai\.com)$/, "ChatGPT"],
  [/(^|\.)(grok\.com|x\.ai)$/, "Grok"], [/(^|\.)meta\.ai$/, "Meta Muse"], [/(^|\.)manus\.im$/, "Manus"],
];

/** Who receives the access. The name an app gives itself proves nothing, so the address decides. */
function audience(r: AuthRequest): { label: string; known: boolean } {
  const u = new URL(r.redirect);
  if (isLoopback(u)) return { label: `${r.name || "app"} (${u.hostname})`, known: true };
  const known = u.protocol === "https:" && KNOWN.find(([re]) => re.test(u.hostname))?.[1];
  return known ? { label: known, known: true } : { label: u.protocol === "https:" ? u.hostname : u.protocol + "//", known: false };
}

export async function authorize(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url), q = url.searchParams, lang = langOf(req), t = say(lang);
  const client = await open<Client>(env, "client", q.get("client_id"));
  const redirect = q.get("redirect_uri") ?? (client?.uris.length === 1 ? client.uris[0]! : "");
  // Until client and address are verified, errors stay on this page and are never redirected.
  if (!client || !redirectAllowed(client.uris, redirect)) {
    return problem(lang, t("הקישור לא תקין", "This link is not valid"), t("חזור לסוכן ה-AI ונסה להתחבר שוב.", "Go back to your AI agent and try to connect again."));
  }
  const fail = (error: string) => new Response(null, { status: 303, headers: { location: withParams(redirect, { error, state: q.get("state"), iss: url.origin }), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  if (q.get("response_type") !== "code") return fail("unsupported_response_type");
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.get("code_challenge") ?? "")) return fail("invalid_request");
  const resource = q.get("resource") ?? url.origin + "/mcp";
  if (!isOurs(resource, url.origin)) return fail("invalid_target");
  const browser = browserId(req) ?? crypto.randomUUID();
  const request: AuthRequest = { browser: await sha256(browser), client: await sha256(q.get("client_id")!), name: client.name, redirect, state: q.get("state"), challenge: q.get("code_challenge")!, resource };
  const res = startPage(lang, await seal(env, "request", request, 3600), request);
  res.headers.append("set-cookie", `${COOKIE}=${browser}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=7200`);
  return res;
}

/**
 * Ties the forms to the browser that saw the consent page. Without it, an attacker could start a
 * connection to their own app and have a victim's browser continue from the middle.
 */
const COOKIE = "__Host-kampus";
const browserId = (req: Request) => new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f-]{36})(?:;|$)`).exec(req.headers.get("cookie") ?? "")?.[1] ?? null;
async function sameBrowser(req: Request, r: AuthRequest): Promise<boolean> {
  const id = browserId(req);
  return !!id && (await sha256(id)) === r.browser;
}

const isOurs = (resource: string, origin: string) => [origin, origin + "/", origin + "/mcp"].includes(resource);

function startPage(lang: Lang, sealed: string, r: AuthRequest, error?: string, old?: FormData): Response {
  const t = say(lang), who = audience(r);
  const radio = (name: string, value: string, label: string, note: string, first: boolean) => {
    const on = old ? old.get(name) === value : first;
    return `<label class="o"><input type="radio" name="${name}" value="${value}"${on ? " checked" : ""}> ${esc(label)}${note ? ` <span class="n">${esc(note)}</span>` : ""}</label>`;
  };
  const body = `
<h1>${t(`חיבור המודל שלך ל-<bdi>${esc(who.label)}</bdi>`, `Connect your Moodle to <bdi>${esc(who.label)}</bdi>`)}</h1>
<p>${t("הסוכן יוכל לראות את הקורסים, המטלות והציונים שלך, ולבצע פעולות לפי מה שתבחר כאן.", "The agent will see your courses, assignments and grades, and act as you allow here.")}</p>
${error ? `<div class="e" role="alert">${esc(error)}</div>` : ""}
<form method="post" action="/connect">
<input type="hidden" name="req" value="${sealed}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="tz" value="UTC">
<label for="site">${t("כתובת המודל של המוסד", "Your institution's Moodle address")}</label>
<input id="site" name="site" type="text" dir="ltr" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" required maxlength="300" placeholder="moodle.example.ac.il" value="${esc(old?.get("site") ?? "")}">
<fieldset><legend>${t("מה התפקיד שלך?", "What is your role?")}</legend>
${radio("role", "student", t("סטודנט/ית", "Student"), "", true)}${radio("role", "grader", t("בודק/ת", "Grader"), "", false)}${radio("role", "teacher", t("מרצה", "Lecturer"), "", false)}</fieldset>
<fieldset><legend>${t("מתי הסוכן צריך לבקש אישור?", "When must the agent ask you first?")}</legend>
${radio("approval", "sensitive", t("רק בפעולות רגישות", "Only for sensitive actions"), t("הגשות, בחנים, הודעות ומחיקות (מומלץ)", "submissions, quizzes, messages, deletions (recommended)"), true)}
${radio("approval", "all", t("בכל שינוי", "For every change"), "", false)}
${radio("approval", "readonly", t("קריאה בלבד", "Read only"), t("הסוכן לא יוכל לשנות כלום", "the agent cannot change anything"), false)}
${radio("approval", "none", t("בלי אישורים", "Never"), t("הסוכן יפעל לבד. סיום בוחן תמיד דורש לחיצה שלך", "the agent acts alone; finishing a quiz always needs your click"), false)}</fieldset>
${who.known ? "" : `<div class="e"><label class="o"><input type="checkbox" name="trust" value="1" required> ${t(`אני לא מזהה את <bdi>${esc(who.label)}</bdi>. סמן רק אם הגעת לכאן ממנו ואתה סומך עליו עם הגישה למודל שלך.`, `Kampus does not recognise <bdi>${esc(who.label)}</bdi>. Tick only if you came from there and trust it with access to your Moodle.`)}</label></div>`}
<button>${t("המשך", "Continue")}</button>
<p class="n">${t("הטוקן מוצפן אצל הסוכן ולא נשמר ב-Kampus. החיבור מסתיים אחרי 90 יום.", "Your key is kept encrypted by the agent and is not stored by Kampus. The connection ends after 90 days.")}</p>
</form>`;
  return page({ lang, title: t("חיבור למודל", "Connect Moodle"), body, status: error ? 400 : 200, script: `document.querySelector("[name=tz]").value=Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC"` });
}

const pick = <T extends string>(v: unknown, list: T[]): T => (list.includes(v as T) ? (v as T) : list[0]!);

export async function connect(req: Request, env: Env): Promise<Response> {
  const form = await req.formData();
  const lang = pick(form.get("lang"), ["he", "en"] as Lang[]), t = say(lang);
  const request = await open<AuthRequest>(env, "request", String(form.get("req") ?? ""));
  if (!request) return expired(lang);
  if (!(await sameBrowser(req, request))) return otherBrowser(lang);
  if (!audience(request).known && form.get("trust") !== "1") return startPage(lang, String(form.get("req")), request, undefined, form);
  let site: SiteInfo;
  try { site = await inspectSite(env, String(form.get("site") ?? "")); } catch (e) {
    if (!(e instanceof SiteError)) throw e;
    const text = {
      bad_url: t("הכתובת לא נראית כמו אתר מודל. העתק אותה מהדפדפן כשאתה במודל.", "That does not look like a Moodle address. Copy it from your browser while you are in Moodle."),
      unreachable: t("האתר לא ענה. בדוק את הכתובת ונסה שוב.", "The site did not answer. Check the address and try again."),
      not_moodle: t("לא מצאתי מודל בכתובת הזו.", "There is no Moodle at that address."),
      mobile_off: t("המוסד כיבה את הגישה לאפליקציית מודל, ולכן אי אפשר להתחבר.", "This institution has turned off Moodle app access, so connecting is not possible."),
    }[e.problem];
    return startPage(lang, String(form.get("req")), request, text, form);
  }
  let tz = String(form.get("tz") ?? "UTC");
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { tz = "UTC"; }
  const flow: Flow = {
    req: request, site, passport: crypto.randomUUID().replaceAll("-", ""), lang, tz,
    role: pick(form.get("role"), ROLES), approval: pick(form.get("approval"), APPROVALS),
  };
  return linkPage(req, await seal(env, "flow", flow, 1800), flow);
}

function linkPage(req: Request, sealed: string, flow: Flow, error?: string): Response {
  const { lang } = flow, t = say(lang), agent = req.headers.get("user-agent") ?? "";
  const launch = launchUrl(flow.site.root, flow.passport), outside = regularBrowser(launch, agent), inApp = isInApp(agent);
  const copy = /iPhone|iPad/.test(agent) ? t("לחיצה ארוכה על הקישור, ואז <b>״העתק קישור״</b>.", "Long-press the link, then <b>Copy Link</b>.")
    : /Android/.test(agent) ? t("לחיצה ארוכה על הקישור, ואז <b>״העתקת כתובת הקישור״</b>.", "Long-press the link, then <b>Copy link address</b>.")
      : t("קליק ימני על הקישור, ואז <b>״העתקת כתובת הקישור״</b>. במק: Control ולחיצה.", "Right-click the link, then <b>Copy link address</b>. On a Mac: Control-click.");
  const body = `
<h1>${t("עכשיו מביאים את המפתח מהמודל", "Now get your key from Moodle")}</h1>
<p>${t("המודל", "Moodle")}: <b><bdi>${esc(flow.site.name)}</bdi></b> (<bdi>${esc(new URL(flow.site.root).host)}</bdi>)<br>${t("מי יקבל גישה", "Who will get access")}: <b><bdi>${esc(audience(flow.req).label)}</bdi></b></p>
${error ? `<div class="e" role="alert">${esc(error)}</div>` : ""}
<ol>
<li>${inApp ? `${t("הדפדפן של האפליקציה הזו לא מאפשר להעתיק קישורים, אז המודל ייפתח בדפדפן הרגיל. אל תסגור את העמוד הזה.", "This app's browser cannot copy links, so Moodle will open in your regular browser. Keep this page open.")}<br>` : ""}<a class="b" id="open" href="${esc(inApp && outside ? outside : launch)}"${inApp && outside ? "" : ' target="_blank" rel="noopener noreferrer"'}>${t("פתח את המודל", "Open Moodle")}</a><br>${t("אם צריך, התחבר כרגיל.", "Log in as usual if asked.")}</li>
<li>${t("יופיע עמוד עם קישור כזה. לא לוחצים עליו רגיל, כי הוא מיועד לאפליקציה:", "A page with a link like this appears. Do not click it normally, it is meant for the app:")}<br><span class="k">${t("לחצו כאן אם האפליקציה לא נפתחת אוטומטית", "Click here if the app does not open automatically")}</span></li>
<li>${copy} ${t("המפתח מסתתר בתוך הקישור, אז לא מעתיקים את הטקסט שלו. אם קופצת שאלה אם לפתוח את Moodle, לוחצים ביטול.", "The key is hidden inside the link, so do not copy its text. If you are asked whether to open Moodle, press Cancel.")}</li>
<li>${t("חזור לכאן. אם הדפדפן ישאל, אשר לו לקרוא את מה שהעתקת, והשאר יקרה לבד. אם לא קורה כלום, לחץ על ״הדבק״.", "Come back here. If the browser asks, allow it to read what you copied and the rest happens by itself. If nothing happens, press “Paste”.")}</li>
</ol>
<form id="form" method="post" action="/finish"><input type="hidden" name="flow" value="${sealed}">
<label for="link">${t("הקישור שהעתקת", "The link you copied")}</label>
<textarea id="link" name="link" dir="ltr" rows="3" required maxlength="2000" autocomplete="off" spellcheck="false" placeholder="moodlemobile://token=..."></textarea>
<p><button type="button" id="paste" hidden>${t("הדבק", "Paste")}</button> <button>${t("חבר", "Connect")}</button> <span id="state" role="status"></span></p></form>
<h2>${t("לא רואים את הקישור?", "Do you not see the link?")}</h2>
<ul>
<li>${t("הגעת לעמוד הבית של המודל או לעמוד אחר: אתה כבר מחובר, אז חזור לכאן ולחץ שוב על ״פתח את המודל״.", "You reached the Moodle home page or another page: you are logged in now, so come back here and press “Open Moodle” again.")}</li>
${outside ? `<li>${t("העמוד נפתח בתוך אפליקציה (וואטסאפ, אינסטגרם) ואי אפשר להעתיק:", "This opened inside an app (WhatsApp, Instagram) and you cannot copy:")} <a href="${esc(outside)}">${t("פתח את המודל בדפדפן הרגיל", "open Moodle in your regular browser")}</a>. ${t("אם זה לא עובד,", "If that does not work,")} <button type="button" class="address" data-url="${esc(launch)}">${t("העתק את כתובת המודל", "copy the Moodle address")}</button> ${t("והדבק אותה בדפדפן. אחרי שהעתקת שם את הקישור, חזור לכאן והדבק אותו.", "and paste it in your browser. After copying the link there, return here and paste it.")}</li>
` : ""}<li>${t("אפליקציית מודל קופצת כל פעם: העתק את כתובת המודל, פתח <b>חלון גלישה בסתר</b> והדבק אותה שם. כשנשאל אם לצאת לאפליקציה, בוחרים להישאר, ואז מעתיקים את הקישור.", "The Moodle app keeps opening: copy the Moodle address, open an <b>incognito or private window</b> and paste it there. When asked whether to leave for the app, choose to stay, then copy the link.")} <button type="button" class="address" data-url="${esc(launch)}">${t("העתק את כתובת המודל", "Copy the Moodle address")}</button><br>${t("אפשר גם לעשות את החיבור במחשב, שם זה הכי פשוט.", "You can also connect on a computer, where it is simplest.")}</li>
</ul>`;
  // The clipboard is looked at only after Moodle was opened from here, and leaves the page only if it holds
  // the complete link of this very attempt.
  const script = `const $=(i)=>document.getElementById(i),l=$("link"),f=$("form"),clip=navigator.clipboard&&navigator.clipboard.readText;
let opened=false,sent=false;
const mine=(s)=>{try{const p=atob(decodeURIComponent(s.split("://token=")[1])).split(":::");return ${js(linkSignatures(flow.site.roots, flow.passport))}.includes(p[0])&&/^[A-Za-z0-9]{32,}$/.test(p[1])}catch(e){return false}};
const take=(s)=>{s=s.trim();if(sent||!mine(s))return false;l.value=s;f.requestSubmit();return true};
f.onsubmit=()=>{sent=true;$("state").textContent=${js(t("מתחבר…", "Connecting…"))}};
for(const a of document.querySelectorAll(".address"))a.onclick=async()=>{opened=true;try{await navigator.clipboard.writeText(a.dataset.url);a.textContent=${js(t("הועתק", "Copied"))}}catch(e){prompt("",a.dataset.url)}};
$("open").onclick=()=>{opened=true};
l.oninput=()=>take(l.value);
if(clip){$("paste").hidden=false;$("paste").onclick=async()=>{try{const s=await navigator.clipboard.readText();if(!take(s))l.value=s}catch(e){l.focus()}}}
const look=async()=>{if(!clip||!opened||sent||document.visibilityState!=="visible")return;try{take(await navigator.clipboard.readText())}catch(e){}};
addEventListener("focus",look);document.addEventListener("visibilitychange",look);
addEventListener("pageshow",(e)=>{if(e.persisted){sent=false;$("state").textContent=""}});`;
  return page({ lang, title: t("חיבור למודל", "Connect Moodle"), body, script, status: error ? 400 : 200 });
}

const otherBrowser = (lang: Lang) => problem(lang, say(lang)("צריך להתחיל מחדש", "Please start again"), say(lang)("החיבור התחיל בדפדפן אחר, או שהדפדפן חוסם עוגיות. חזור לסוכן ה-AI ולחץ שוב על התחברות.", "This connection began in another browser, or cookies are blocked. Go back to your AI agent and press connect again."), 403);
const expired = (lang: Lang) => problem(lang, say(lang)("עבר יותר מדי זמן", "This took too long"), say(lang)("חזור לסוכן ה-AI ולחץ שוב על התחברות.", "Go back to your AI agent and press connect again."));

export async function finish(req: Request, env: Env): Promise<Response> {
  const form = await req.formData();
  const sealed = String(form.get("flow") ?? "");
  const flow = await open<Flow>(env, "flow", sealed);
  if (!flow) return expired(langOf(req));
  if (!(await sameBrowser(req, flow.req))) return otherBrowser(flow.lang);
  const t = say(flow.lang);
  const link = readLaunchLink(String(form.get("link") ?? ""), flow.site.roots, flow.passport);
  if ("problem" in link) {
    const typed = String(form.get("link") ?? "").trim();
    return linkPage(req, sealed, flow, /^https?:/i.test(typed)
      ? t("זו הכתובת של העמוד. צריך את הכתובת של הקישור שבתוך העמוד.", "That is the address of the page. You need the address of the link inside the page.")
      : link.problem === "not_a_link"
      ? t("זה לא הקישור הנכון. אולי הועתק הטקסט שלו. צריך את הכתובת של הקישור, ובדרך כלל היא מתחילה ב-moodlemobile://token=", "That is not the right link. Perhaps its text was copied. Copy the address of the link itself; it usually starts with moodlemobile://token=")
      : t("הקישור הזה מניסיון חיבור אחר. לחץ שוב על ״פתח את המודל״ והעתק את הקישור החדש.", "That link belongs to another attempt. Press “Open Moodle” again and copy the new link."));
  }
  let userid: number;
  try {
    const moodle = new Moodle({ site: flow.site.root, token: link.token, lang: flow.lang }, (fn) => count(env, fn));
    userid = Number((await moodle.call("core_webservice_get_site_info")).userid);
  } catch (e) {
    if (!(e instanceof MoodleError)) throw e;
    return linkPage(req, sealed, flow, t("המודל לא קיבל את המפתח: ", "Moodle did not accept the key: ") + e.message);
  }
  const conn: Connection = {
    site: flow.site.root, token: link.token, userid, role: flow.role, approval: flow.approval, lang: flow.lang, tz: flow.tz,
    ends: now() + CONNECTION_TTL,
  };
  const code: Code = { conn, client: flow.req.client, redirect: flow.req.redirect, challenge: flow.req.challenge };
  const to = withParams(flow.req.redirect, { code: await seal(env, "code", code, 60), state: flow.req.state, iss: new URL(req.url).origin });
  return donePage(flow, to);
}

/** Apps such as WhatsApp open links in a browser of their own, where a link cannot be copied. */
export const isInApp = (agent: string) => /\bwv\b|WhatsApp|FBAN|FBAV|FB_IAB|Instagram/.test(agent) || (/iPhone|iPad/.test(agent) && !/Safari\//.test(agent));

/** An address that leaves such an app for the phone's own browser. The clipboard is shared, so the user can paste on return. */
export function regularBrowser(url: string, agent: string): string | null {
  if (!url.startsWith("https://")) return null;
  if (/Android/.test(agent)) return `intent://${url.slice(8)}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;S.browser_fallback_url=${encodeURIComponent(url)};end`;
  return /iPhone|iPad/.test(agent) ? `x-safari-${url}` : null;
}

/** Says that it worked, then returns to the agent by itself. The agent receives the connection only on that return. */
function donePage(flow: Flow, to: string): Response {
  const t = say(flow.lang), agent = `<bdi>${esc(audience(flow.req).label)}</bdi>`;
  return page({
    lang: flow.lang, title: t("המודל מחובר", "Moodle is connected"),
    body: `<h1>${t("המודל אושר", "Moodle is approved")} ✓</h1>
<p id="now" role="status">${t(`מחזירים אותך ל-${agent} כדי לסיים.`, `Returning you to ${agent} to finish.`)}</p>
<p id="after" hidden>${t(`אם ${agent} כבר נפתח ומחובר, אפשר לסגור את החלון הזה, וגם את המודל.`, `If ${agent} has opened and is connected, you can close this window and the Moodle one.`)}</p>
<p id="manual"><a class="b" id="go" href="${esc(to)}" rel="noreferrer">${t("חזרה לסוכן", "Back to the agent")}</a></p>
<p class="n">${t("החיבור נשמר אצל הסוכן עד 90 יום, ולא צריך לעשות את זה שוב בכל שיחה.", "The agent keeps the connection for up to 90 days. There is no need to repeat this for every chat.")}</p>`,
    // The return address works once, so the button is kept away while the page returns by itself.
    script: `const $=(i)=>document.getElementById(i);$("manual").hidden=true;$("go").onclick=()=>{setTimeout(()=>{$("manual").hidden=true})};
setTimeout(()=>{location.href=$("go").href},900);
setTimeout(()=>{$("now").hidden=true;$("after").hidden=false;$("manual").hidden=false},8000);`,
  });
}

function withParams(redirect: string, params: Record<string, string | null>): string {
  const u = new URL(redirect);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  return u.href;
}

// ---------- tokens ----------

export async function token(req: Request, env: Env): Promise<Response> {
  const form = new URLSearchParams(await req.text());
  const client = await open<Client>(env, "client", form.get("client_id"));
  if (!client) return oauthError("invalid_client", "Unknown client_id", 401);
  const clientHash = await sha256(form.get("client_id")!);
  const resource = form.get("resource");
  if (resource && !isOurs(resource, new URL(req.url).origin)) return oauthError("invalid_target", "Unknown resource");

  if (form.get("grant_type") === "authorization_code") {
    const code = await open<Code>(env, "code", form.get("code"));
    const verifier = form.get("code_verifier") ?? "";
    if (!code || code.client !== clientHash || (form.has("redirect_uri") && form.get("redirect_uri") !== code.redirect)
      || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || (await sha256(verifier)) !== code.challenge) {
      return oauthError("invalid_grant", "The code is wrong or has expired");
    }
    return issue(env, { conn: code.conn, client: clientHash });
  }
  if (form.get("grant_type") === "refresh_token") {
    const old = await open<Tokens>(env, "refresh", form.get("refresh_token"));
    if (!old || old.client !== clientHash || old.conn.ends <= now()) return oauthError("invalid_grant", "The connection has ended. Connect again.");
    // A dead Moodle key must end the connection here, so that the client offers to connect again.
    try { await new Moodle(old.conn, (fn) => count(env, fn)).call("core_webservice_get_site_info"); } catch (e) {
      if (e instanceof MoodleError && e.expired) return oauthError("invalid_grant", "Moodle no longer accepts this key. Connect again.");
    }
    return issue(env, old);
  }
  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}

async function issue(env: Env, tokens: Tokens): Promise<Response> {
  const left = tokens.conn.ends - now(), ttl = Math.min(ACCESS_TTL, left);
  return json({
    access_token: await seal(env, "access", tokens, ttl), token_type: "Bearer", expires_in: ttl,
    refresh_token: await seal(env, "refresh", tokens, left), scope: "moodle offline_access",
  });
}

export async function authenticate(req: Request, env: Env): Promise<Connection | null> {
  const match = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.headers.get("authorization") ?? "");
  const tokens = match && await open<Tokens>(env, "access", match[1]);
  return tokens && tokens.conn.ends > now() ? tokens.conn : null;
}

export function unauthorized(origin: string): Response {
  return json({ error: "invalid_token", error_description: "Connect to Kampus first" }, 401, {
    "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="moodle offline_access"`,
    "access-control-expose-headers": "WWW-Authenticate",
  });
}
