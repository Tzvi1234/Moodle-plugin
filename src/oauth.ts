import { resourceMetadata } from "./base";
import type { Approval, Connection, Env, Lang, Role } from "./env";
import { esc, js, langOf, page, problem, say, steps, stepScript } from "./page";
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
  Response.json(data, { status, headers: { ...CORS, "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers } });
const oauthError = (error: string, error_description: string, status = 400) => json({ error, error_description }, status);

export function protectedResource(base: string): Response {
  return json({
    resource: base + "/mcp", authorization_servers: [base], scopes_supported: ["moodle", "offline_access"],
    bearer_methods_supported: ["header"], resource_name: "Kampus",
  });
}

export function serverMetadata(base: string): Response {
  return json({
    issuer: base,
    authorization_endpoint: base + "/authorize",
    token_endpoint: base + "/token",
    registration_endpoint: base + "/register",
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
function audience(r: Pick<AuthRequest, "redirect" | "name">): { label: string; known: boolean } {
  const u = new URL(r.redirect);
  if (isLoopback(u)) return { label: `${r.name || "app"} (${u.hostname})`, known: true };
  const known = u.protocol === "https:" && KNOWN.find(([re]) => re.test(u.hostname))?.[1];
  return known ? { label: known, known: true } : { label: u.protocol === "https:" ? u.hostname : u.protocol + "//", known: false };
}

export async function authorize(req: Request, env: Env, base: string): Promise<Response> {
  const url = new URL(req.url), q = url.searchParams, lang = langOf(req), t = say(lang);
  const client = await open<Client>(env, "client", q.get("client_id"));
  const redirect = q.get("redirect_uri") ?? (client?.uris.length === 1 ? client.uris[0]! : "");
  // Until client and address are verified, errors stay on this page and are never redirected.
  if (!client || !redirectAllowed(client.uris, redirect)) {
    return problem(lang, t("הקישור לא תקין", "This link is not valid"), t("חוזרים לסוכן ה־AI ומנסים להתחבר שוב.", "Go back to your AI agent and try to connect again."));
  }
  // Anyone can register an address, so only a known agent is sent an error unseen. Others would make this a free redirect.
  const fail = (error: string) => !audience({ redirect, name: client.name }).known ? problem(lang, t("החיבור לא התחיל", "The connection did not start"), t("הבקשה מהסוכן לא תקינה: ", "The agent sent an invalid request: ") + error) : new Response(null, { status: 303, headers: { location: withParams(redirect, { error, state: q.get("state"), iss: base }), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  if (q.get("response_type") !== "code") return fail("unsupported_response_type");
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.get("code_challenge") ?? "")) return fail("invalid_request");
  const resource = q.get("resource") ?? base + "/mcp";
  if (!isOurs(resource, base)) return fail("invalid_target");
  const browser = browserId(req) ?? crypto.randomUUID();
  const request: AuthRequest = { browser: await sha256(browser), client: await sha256(q.get("client_id")!), name: client.name, redirect, state: q.get("state"), challenge: q.get("code_challenge")!, resource };
  q.set("lang", lang === "he" ? "en" : "he");
  const res = startPage(lang, await seal(env, "request", request, 3600), request, { otherLang: `?${q}` });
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

const isOurs = (resource: string, base: string) => [base, base + "/", base + "/mcp"].includes(resource);

/** The whole connection has this many steps: this page's three, then two on the link page. */
const STEPS = 5;

function startPage(lang: Lang, sealed: string, r: AuthRequest, { error, old, otherLang }: { error?: string; old?: FormData; otherLang?: string } = {}): Response {
  const t = say(lang), who = audience(r), agent = `<bdi>${esc(who.label)}</bdi>`;
  const radio = (name: string, value: string, label: string, note: string, first: boolean) => {
    const on = old ? old.get(name) === value : first;
    return `<label class="o"><input type="radio" name="${name}" value="${value}"${on ? " checked" : ""}><span>${esc(label)}${note ? ` <span class="n">${esc(note)}</span>` : ""}</span></label>`;
  };
  const list = steps(lang, [
    { room: "yellow", title: t("איפה המודל שלכם?", "Where is your Moodle?"), body: `<p>${t(`מחברים את המודל ל־${agent}. הוא יראה את הקורסים, המטלות והציונים שלכם, ויפעל בשמכם לפי מה שתאשרו.`, `You are connecting Moodle to ${agent}. It will see your courses, assignments and grades, and act for you as you allow.`)}</p>
${error ? `<div class="e" role="alert">${esc(error)}</div>` : ""}
<div class="pane"><div class="field"><label for="site">${t("כתובת המודל", "Moodle address")}</label>
<span class="box"><i class="ic site" aria-hidden="true"></i><input id="site" name="site" type="text" dir="ltr" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" required maxlength="300" placeholder="moodle.example.ac.il" value="${esc(old?.get("site") ?? "")}"></span></div>
<p class="chips" hidden><button type="button" data-site="moodle.jct.ac.il">${t("מכון לב", "JCT")}</button></p></div>
${who.known ? "" : `<div class="e"><label class="o"><input type="checkbox" name="trust" value="1" required><span>${t(`אנחנו לא מכירים את ${agent}. מסמנים רק אם הגעתם לכאן ממנו, ואתם סומכים עליו עם הגישה למודל.`, `Kampus does not recognise ${agent}. Tick only if you came from there and trust it with access to your Moodle.`)}</span></label></div>`}
${otherLang ? `<p><a href="${esc(otherLang)}" lang="${lang === "he" ? "en" : "he"}">${lang === "he" ? "English" : "עברית"}</a></p>` : ""}` },
    { room: "paper", title: t("מה התפקיד שלכם?", "What is your role?"), body: `<fieldset><legend hidden>${t("תפקיד", "Role")}</legend>
${radio("role", "student", t("סטודנט/ית", "Student"), "", true)}${radio("role", "grader", t("בודק/ת", "Grader"), "", false)}${radio("role", "teacher", t("מרצה", "Lecturer"), "", false)}</fieldset>` },
    { room: "ink", title: t("מתי הסוכן שואל אתכם קודם?", "When must the agent ask you first?"), body: `<fieldset><legend hidden>${t("אישור", "Approval")}</legend>
${radio("approval", "sensitive", t("לפני פעולות רגישות", "Before sensitive actions"), t("הגשה, בוחן, הודעה ומחיקה. מומלץ", "Submissions, quizzes, messages, deletions. Recommended"), true)}
${radio("approval", "all", t("לפני כל שינוי", "Before every change"), t("גם בדברים קטנים", "Small things too"), false)}
${radio("approval", "readonly", t("קריאה בלבד", "Read only"), t("לא יכול לשנות כלום", "The agent cannot change anything"), false)}
${radio("approval", "none", t("בלי לשאול", "Without asking"), t("סיום בוחן תמיד דורש לחיצה שלכם", "Finishing a quiz always needs your click"), false)}</fieldset>` },
  ], 1, STEPS, "turquoise");
  const body = `<form method="post" action="connect">
<input type="hidden" name="req" value="${sealed}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="tz" value="UTC">
${list}</form>`;
  return page({ lang, title: t("חיבור למודל", "Connect Moodle"), body, status: error ? 400 : 200, kind: "steps", script: `${stepScript(0)}
Q("[name=tz]").value=Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";const site=Q("#site");
Q(".chips").hidden=false;for(const c of document.querySelectorAll("[data-site]"))c.onclick=()=>{site.value=c.dataset.site;site.focus()};
Q("form").onsubmit=(e)=>{if(moving)return e.preventDefault();if(at<S.length-1){e.preventDefault();forward()}else{const b=Q(".next",S[at]);setTimeout(()=>{b.disabled=true;b.textContent=${js(t("בודק את המודל", "Checking Moodle"))}})}};
addEventListener("pageshow",(e)=>{if(e.persisted)location.reload()})` });
}

const pick = <T extends string>(v: unknown, list: T[]): T => (list.includes(v as T) ? (v as T) : list[0]!);

export async function connect(req: Request, env: Env): Promise<Response> {
  const form = await req.formData();
  const lang = pick(form.get("lang"), ["he", "en"] as Lang[]), t = say(lang);
  const request = await open<AuthRequest>(env, "request", String(form.get("req") ?? ""));
  if (!request) return expired(lang);
  if (!(await sameBrowser(req, request))) return otherBrowser(lang);
  if (!audience(request).known && form.get("trust") !== "1") return startPage(lang, String(form.get("req")), request, { old: form });
  let site: SiteInfo;
  try { site = await inspectSite(env, String(form.get("site") ?? "")); } catch (e) {
    if (!(e instanceof SiteError)) throw e;
    const text = {
      bad_url: t("הכתובת לא נראית כמו אתר מודל. מעתיקים אותה מהדפדפן כשהמודל פתוח.", "That does not look like a Moodle address. Copy it from your browser while you are in Moodle."),
      unreachable: t("האתר לא ענה. בודקים את הכתובת ומנסים שוב.", "The site did not answer. Check the address and try again."),
      not_moodle: t("לא מצאתי מודל בכתובת הזו.", "There is no Moodle at that address."),
      mobile_off: t("המוסד כיבה את הגישה לאפליקציית מודל, ולכן אי אפשר להתחבר.", "This institution has turned off Moodle app access, so connecting is not possible."),
    }[e.problem];
    return startPage(lang, String(form.get("req")), request, { error: text, old: form });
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
  const { lang } = flow, t = say(lang), ua = req.headers.get("user-agent") ?? "", agent = `<bdi>${esc(audience(flow.req).label)}</bdi>`;
  const launch = launchUrl(flow.site.root, flow.passport), outside = regularBrowser(launch, ua), inApp = isInApp(ua), phone = /iPhone|iPad|Android/.test(ua);
  const hold = /iPhone|iPad/.test(ua) ? t("לחיצה ארוכה על הקישור, ואז <b>״העתק קישור״</b>.", "Long-press the link, then <b>Copy Link</b>.")
    : /Android/.test(ua) ? t("לחיצה ארוכה על הקישור, ואז <b>״העתקת כתובת הקישור״</b>.", "Long-press the link, then <b>Copy link address</b>.")
      : t("קליק ימני על הקישור, ואז <b>״העתקת כתובת הקישור״</b>. במק: Control ולחיצה.", "Right-click the link, then <b>Copy link address</b>. On a Mac: Control-click.");
  const copy = (label: string) => `<button type="button" class="copy" data-url="${esc(launch)}" data-done="${t("הועתק", "Copied")}">${label}</button>`;
  const openLink = `<a class="b" id="open" href="${esc(inApp && outside ? outside : launch)}"${inApp && outside ? "" : ' target="_blank" rel="noopener noreferrer"'}>${t("לפתוח את המודל", "Open Moodle")}</a>`;
  const site = `<bdi>${esc(flow.site.name)}</bdi> (<bdi>${esc(new URL(flow.site.root).host)}</bdi>)`;
  // On a phone the Moodle app, or the app this page is in, catches a link that is tapped. A pasted address stays in the browser.
  const opening = phone
    ? `<p>${t(`מעתיקים את הכתובת ומדביקים אותה ${inApp ? "בדפדפן הרגיל" : "בלשונית חדשה"}, בכרום או בספארי. ככה האפליקציה של מודל לא קופצת.`, `Copy the address and paste it ${inApp ? "in your regular browser" : "in a new tab"}, in Chrome or Safari. That way the Moodle app does not open.`)}</p>
<div class="addr open"><bdi dir="ltr">${esc(launch.replace(/^https?:\/\//, "").replace(/\?.*/, ""))}…</bdi>${copy(t("העתקת הכתובת", "Copy the address"))}</div>
<p>${t("אם צריך, מתחברים כרגיל. את העמוד הזה משאירים פתוח.", "Log in as usual if asked. Keep this page open.")}</p>`
    : `<p>${t(`${site} נפתח בלשונית חדשה. אם צריך, מתחברים כרגיל, ומשאירים את העמוד הזה פתוח.`, `${site} opens in a new tab. Log in as usual if asked, and keep this page open.`)}</p><p class="open">${openLink}</p>`;
  const help = `<details><summary>${t("לא עובד?", "Not working?")}</summary><ul>
${phone ? `<li>${t("אפשר גם לפתוח מכאן:", "You can also open it from here:")} ${openLink}</li>` : ""}
<li>${t("הגעתם לעמוד הבית של המודל: אתם כבר מחוברים. חוזרים לכאן ופותחים שוב.", "You reached the Moodle home page: you are logged in now. Come back here and open it again.")}</li>
<li>${t("האפליקציה של מודל קופצת בכל זאת: מדביקים את הכתובת ב<b>חלון גלישה בסתר</b>. כשנשאלים אם לצאת לאפליקציה, בוחרים להישאר.", "The Moodle app still opens: paste the address in an <b>incognito or private window</b>. When asked whether to leave for the app, choose to stay.")}${phone ? "" : ` ${copy(t("העתקת כתובת המודל", "Copy the Moodle address"))}`}</li>
<li>${t("במחשב זה הכי פשוט, אפשר לעשות את החיבור גם שם.", "It is simplest on a computer. You can connect there too.")}</li></ul></details>`;
  const list = steps(lang, [
    { room: "turquoise", title: t("פותחים את המודל", "Open Moodle"), body: opening + help, next: t("פתחתי את המודל", "I opened Moodle") },
    { room: "paper", next: false, title: t("מעתיקים את הקישור", "Copy the link"), body: `${error ? `<div class="e" role="alert">${esc(error)}</div>` : ""}
<p>${t("במודל מופיע קישור כזה, ולא לוחצים עליו רגיל.", "Moodle shows a link like this. Do not click it normally.")} ${hold}</p>
<p class="n">${t("ככה זה נראה במודל:", "This is how it looks in Moodle:")}</p>
<div class="demo" aria-hidden="true"><p>${esc(new URL(flow.site.root).host)}</p><b>${t("לחצו כאן אם האפליקציה לא נפתחת אוטומטית", "Click here if the app does not open automatically")}</b><ul><li>${t("פתיחה בלשונית חדשה", "Open in new tab")}</li><li>${t("העתקת כתובת הקישור", "Copy link address")}</li></ul><i></i></div>
<div class="pane"><p class="go"><button type="button" id="paste" hidden>${t("להדביק ולסיים", "Paste and finish")}</button> <span id="state" role="status"></span></p>
<div class="field by-hand"><label for="link">${t("או מדביקים כאן:", "Or paste it here:")}</label>
<span class="box"><i class="ic link" aria-hidden="true"></i><textarea id="link" name="link" dir="ltr" rows="2" required maxlength="2000" autocomplete="off" spellcheck="false" placeholder="moodlemobile://token=..."></textarea></span></div>
<button class="send">${t("לחבר", "Connect")}</button></div>
<p class="n">${t(`${site} יתחבר ל־${agent}. אנחנו לא שומרים את המפתח: הוא מוצפן אצל הסוכן, עד 90 יום.`, `${site} will be connected to ${agent}. Kampus does not store the key: the agent keeps it encrypted, for up to 90 days.`)}</p>` },
  ], STEPS - 1, STEPS, "turquoise");
  const body = `<form id="form" method="post" action="finish"><input type="hidden" name="flow" value="${sealed}">
${list}</form>`;
  // The clipboard is looked at only after Moodle was opened from here, and leaves the page only if it holds
  // the complete link of this very attempt.
  const script = `${stepScript(error ? 1 : 0)}
const l=Q("#link"),f=Q("#form"),state=Q("#state"),paste=Q("#paste"),clip=navigator.clipboard&&navigator.clipboard.readText;
let opened=false,sent=false;
const mine=(s)=>{try{const p=atob(decodeURIComponent(s.split("://token=")[1])).split(":::");return ${js(linkSignatures(flow.site.roots, flow.passport))}.includes(p[0])&&/^[A-Za-z0-9]{32,}$/.test(p[1])}catch(e){return false}};
const take=(s)=>{s=s.trim();if(sent||moving||!mine(s))return false;l.value=s;f.requestSubmit(Q(".send"));return true};
f.onsubmit=(e)=>{if(moving||!l.value.trim()){e.preventDefault();return}sent=true;state.textContent=${js(t("מתחבר…", "Connecting…"))}};
addEventListener("copied",()=>{opened=true});
for(const a of document.querySelectorAll("#open"))a.onclick=()=>{opened=true;setTimeout(()=>go(1),500)};
l.oninput=()=>take(l.value);
if(clip){paste.hidden=false;paste.onclick=async()=>{try{const s=await navigator.clipboard.readText();if(take(s))return;l.value=s;state.textContent=${js(t("זה לא הקישור. מעתיקים את הכתובת שלו מתוך המודל.", "That is not the link. Copy its address from Moodle."))}}catch(e){l.focus()}}}
const look=async()=>{if(!opened||sent||document.visibilityState!=="visible")return;if(!at&&document.hasFocus())go(1);if(!clip)return;try{take(await navigator.clipboard.readText())}catch(e){}};
addEventListener("focus",look);document.addEventListener("visibilitychange",look);
addEventListener("pageshow",(e)=>{if(e.persisted){sent=false;state.textContent=""}});`;
  return page({ lang, title: t("חיבור למודל", "Connect Moodle"), body, script, status: error ? 400 : 200, kind: "steps" });
}

const otherBrowser = (lang: Lang) => problem(lang, say(lang)("צריך להתחיל מחדש", "Please start again"), say(lang)("החיבור התחיל בדפדפן אחר, או שהדפדפן חוסם עוגיות. חוזרים לסוכן ה־AI ולוחצים שוב על התחברות.", "This connection began in another browser, or cookies are blocked. Go back to your AI agent and press connect again."), 403);
const expired = (lang: Lang) => problem(lang, say(lang)("עבר יותר מדי זמן", "This took too long"), say(lang)("חוזרים לסוכן ה־AI ולוחצים שוב על התחברות.", "Go back to your AI agent and press connect again."));

export async function finish(req: Request, env: Env, base: string): Promise<Response> {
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
      : t("הקישור הזה מניסיון חיבור אחר. חוזרים שלב אחד, פותחים שוב את המודל ומעתיקים את הקישור החדש.", "That link belongs to another attempt. Go back one step, open Moodle again and copy the new link."));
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
  const to = withParams(flow.req.redirect, { code: await seal(env, "code", code, 60), state: flow.req.state, iss: base });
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
    lang: flow.lang, title: t("המודל מחובר", "Moodle is connected"), kind: "done",
    body: `<h1>${t("המודל אושר", "Moodle is approved")}</h1>
<p id="now" role="status">${t(`חוזרים ל־${agent} כדי לסיים.`, `Returning you to ${agent} to finish.`)}</p>
<p id="after" hidden>${t(`אם ${agent} כבר נפתח ומחובר, אפשר לסגור את החלון הזה, וגם את המודל.`, `If ${agent} has opened and is connected, you can close this window and the Moodle one.`)}</p>
<p id="manual"><a class="b" id="go" href="${esc(to)}" rel="noreferrer">${t("לחזור לסוכן", "Back to the agent")}</a></p>
<p class="n">${t("החיבור נשמר אצל הסוכן עד 90 יום, ולא צריך לעשות את זה שוב בכל שיחה.", "The agent keeps the connection for up to 90 days. There is no need to repeat this for every chat.")}</p>`,
    // The button is kept away while the page returns by itself. After a click it comes back: opening an app can be cancelled.
    script: `const $=(i)=>document.getElementById(i);$("manual").hidden=true;$("go").onclick=()=>{setTimeout(()=>{$("manual").hidden=true});setTimeout(()=>{$("manual").hidden=false},4000)};
setTimeout(()=>{location.href=$("go").href},1600);
setTimeout(()=>{$("now").hidden=true;$("after").hidden=false;$("manual").hidden=false},8000);`,
  });
}

function withParams(redirect: string, params: Record<string, string | null>): string {
  const u = new URL(redirect);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  return u.href;
}

// ---------- tokens ----------

export async function token(req: Request, env: Env, base: string): Promise<Response> {
  const form = new URLSearchParams(await req.text());
  const client = await open<Client>(env, "client", form.get("client_id"));
  if (!client) return oauthError("invalid_client", "Unknown client_id", 401);
  const clientHash = await sha256(form.get("client_id")!);
  const resource = form.get("resource");
  if (resource && !isOurs(resource, base)) return oauthError("invalid_target", "Unknown resource");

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

export function unauthorized(base: string): Response {
  return json({ error: "invalid_token", error_description: "Connect to Kampus first" }, 401, {
    "www-authenticate": `Bearer resource_metadata="${resourceMetadata(base)}", scope="moodle offline_access"`,
    "access-control-expose-headers": "WWW-Authenticate",
  });
}
