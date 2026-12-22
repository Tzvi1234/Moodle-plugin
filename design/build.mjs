#!/usr/bin/env node
// Builds the design directions. Needs the studio's design system checked out:
//   node design/build.mjs <path to the design system>/skills/htz-design <output folder>
import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), [skill, out] = process.argv.slice(2);
if (!skill || !out) { console.error("usage: node build.mjs <htz-design skill folder> <output folder>"); process.exit(1); }
const read = (f) => fs.readFileSync(path.join(here, f), "utf8");
const agents = [["Claude", "claude"], ["ChatGPT", "chatgpt"], ["Muse", "muse"], ["Grok", "grok"], ["Manus", "manus"]].map(([name, f]) => ({ name, svg: read(`logos/${f}.svg`).replace(/<title>.*?<\/title>/, "").replace("<svg ", '<svg aria-hidden="true" ') }));
const ag = (a) => `<span class="k-ag">${a.svg}</span>`;
const opt = (key, list, one) => `<div class="hz-options${one ? " hz-options--one" : ""}">${list.map(([ic, v, s]) => `<button type="button" aria-pressed="false" data-pick="${key}" data-v="${v}"><span class="hz-plate" data-ic="${ic}"></span><span>${v}${s ? `<small>${s}</small>` : ""}</span></button>`).join("")}</div>`;
const next = (text = "הבא", more = "data-next") => `<button class="k-btn" type="button" ${more}>${text}</button>`;
const steps = [
  `<h2 tabindex="-1">לאיזה סוכן מתחברים?</h2><div class="k-agents">${agents.map((a) => `<button type="button" data-pick="agent" data-v="${a.name}">${ag(a)}<span dir="ltr">${a.name}</span></button>`).join("")}<button type="button" data-pick="agent" data-v="הסוכן"><span class="k-ag" data-ic="bot"></span><span>סוכן אחר</span></button></div>${next("הבא", "data-next disabled")}`,
  `<h2 tabindex="-1">מדביקים כתובת אחת אצל <span data-agent-name dir="ltr"></span></h2><p id="where"></p><div class="k-addr"><p id="addr">https://htz-studios.com/apps/kampus/mcp</p><button type="button" class="k-copy" id="copyA">העתקה</button></div>${next()}`,
  `<h2 tabindex="-1">איפה המודל שלכם?</h2><form class="k-site" id="siteF" novalidate><div class="hz-line"><span class="hz-plate" data-ic="book"></span><label for="site">כתובת המודל</label><input id="site" name="site" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" placeholder=" "></div><div class="hz-pick"><button type="button" data-site="moodle.jct.ac.il">מכון לב</button></div><button class="k-btn" type="submit">הבא</button></form>`,
  `<h2 tabindex="-1">מה התפקיד שלכם?</h2>${opt("role", [["book", "סטודנט/ית"], ["edit", "בודק/ת"], ["user", "מרצה"]], 1)}${next()}`,
  `<h2 tabindex="-1">מתי הסוכן שואל אתכם קודם?</h2>${opt("ask", [["bell", "בפעולות רגישות", "הגשה, בוחן, הודעה ומחיקה. מומלץ"], ["check", "בכל שינוי", "גם בדברים קטנים"], ["eye", "רק קורא", "לא יכול לשנות כלום"], ["flow", "אף פעם", "סיום בוחן תמיד דורש לחיצה שלכם"]])}${next()}`,
  `<h2 tabindex="-1">פותחים את המודל</h2><p id="openP"></p><div class="k-addr" id="openA"><p>moodle.jct.ac.il/admin/tool/mobile/launch.php</p><button type="button" class="k-copy" id="copyM">העתקה</button></div><button type="button" class="k-btn k-btn--line" id="openM">לפתוח את המודל</button>${next()}`,
  `<h2 tabindex="-1">מעתיקים את הקישור</h2><p id="keyP"></p><div class="k-demo" aria-hidden="true"><p>moodle.jct.ac.il</p><b>לחצו כאן אם האפליקציה לא נפתחת אוטומטית</b><ul><li>פתיחה בכרטיסייה חדשה</li><li>העתקת כתובת הקישור</li></ul><i></i></div>${next("להדביק ולסיים", 'id="paste"')}`,
  `<h2 tabindex="-1">המודל מחובר</h2><p>חוזרים אל <span data-agent-name dir="ltr"></span> ושואלים מה יש להגיש השבוע. החיבור נשמר עד 90 יום.</p><button type="button" class="k-btn" data-shut>לחזור לסוכן</button>`,
];
const flow = (grounds, extra = "", inner = () => "") => `<div class="k-flow" id="flow" role="dialog" aria-modal="true" aria-label="חיבור המודל לסוכן" hidden>
<div class="k-top"><button type="button" data-prev aria-label="חזרה" hidden><i data-ic="ar"></i></button><p class="k-count"><b></b><i></i></p><button type="button" data-shut aria-label="סגירה"><i data-ic="x"></i></button></div>
<div class="k-stage">${steps.map((s, i) => `<section class="k-step" data-n="${i}" data-ground="${grounds[i]}" hidden><div class="k-in">${s}</div>${inner(i)}</section>`).join("\n")}</div>${extra}</div>`;
const chat = `<div class="hz-chat"><p class="hz-chat-h"><span class="hz-plate hz-plate--tq" data-ic="bot"></span><span>הסוכן שלכם<small>שיחה לדוגמה</small></span></p><div class="hz-log" id="log" role="log"></div></div>`;
const asks = `<div class="hz-pick" id="asks"><button type="button">מה יש לי להגיש?</button><button type="button">לסכם את המצגת</button><button type="button">להגיש תרגיל</button></div>`;
const faq = `<div class="hz-faq"><details open><summary>זה עובד עם המודל שלי?</summary><p>עם כל מודל שהגישה מהאפליקציה פתוחה בו. בודקים את זה מיד אחרי שמקלידים את הכתובת.</p></details><details><summary>הסוכן יכול להגיש בלי שארצה?</summary><p>לא, אלא אם בחרתם שלא ישאל אף פעם. סיום של בוחן הוא תמיד לחיצה שלכם, בעמוד נפרד.</p></details><details><summary>אתם שומרים את הסיסמה?</summary><p>לא. מתחברים באתר של המודל עצמו. המפתח מוצפן אצל הסוכן, והחיבור נגמר אחרי 90 יום לכל היותר.</p></details><details><summary>זה של המוסד?</summary><p>לא. Kampus הוא פרויקט עצמאי של H.T.Z Studios, ואינו קשור ל־Moodle או למוסד הלימודים.</p></details></div>`;
const control = (cls = "") => `<ul class="hz-icons ${cls}"><li><span class="hz-plate" data-ic="bell"></span><p><b>שואל לפני שהוא מגיש</b><br>גם לפני הודעה, בוחן ומחיקה.</p></li><li><span class="hz-plate" data-ic="eye"></span><p><b>אפשר לתת רק לקרוא</b><br>רואה הכול, לא משנה כלום.</p></li><li><span class="hz-plate" data-ic="sign"></span><p><b>בוחן מסיימים רק אתם</b><br>בלחיצה שלכם, תמיד.</p></li></ul>`;
const bot = (pose, dir = "", cls = "hz-bot--fade") => { const [w, h] = { bust: [773, 977], headset: [861, 1109], phone: [856, 1113], book: [895, 1067] }[pose]; return `<span class="hz-bot ${cls}" data-pose="${pose}"><img src="assets/htz/robot/${dir}${pose}.webp" width="${w}" height="${h}" alt=""></span>`; };
const menu = `<nav class="hz-menu" id="menu" aria-label="ראשי" hidden><ul><li><a href="#top" aria-current="page"><i data-ic="home"></i><span>בית</span></a></li><li><a href="#agents"><i data-ic="bot"></i><span>סוכנים</span></a></li><li><a href="#ask"><i data-ic="chat"></i><span>מה שואלים</span></a></li><li><a href="#control"><i data-ic="gear"></i><span>מה מותר לו</span></a></li><li><a href="#faq"><i data-ic="ask"></i><span>שאלות</span></a></li></ul></nav>
<div class="hz-menu hz-menu--w" id="a11yMenu" hidden><div role="group" aria-label="נגישות">${[["fz", "גודל טקסט"], ["contrast", "ניגודיות גבוהה"], ["links", "הדגשת קישורים"], ["still", "עצירת תנועה"], ["font", "גופן פשוט"], ["reset", "איפוס"]].map(([k, t]) => `<button type="button" data-a11y="${k}"><i data-ic="ax-${k}"></i><span>${t}</span></button>`).join("")}</div></div>`;
for (const id of ["gate", "card", "line"]) {
  const d = (await import(path.join(here, id, "page.mjs"))).default({ agents, ag, flow, chat, asks, faq, control, bot }), to = path.join(out, id);
  fs.mkdirSync(path.join(to, "assets"), { recursive: true });
  fs.cpSync(path.join(skill, "assets"), path.join(to, "assets/htz"), { recursive: true });
  fs.copyFileSync(path.join(here, "shared/flow.css"), path.join(to, "flow.css")); fs.copyFileSync(path.join(here, "shared/flow.js"), path.join(to, "flow.js"));
  for (const f of ["look.css", "motion.js", "mark.svg"]) fs.copyFileSync(path.join(here, id, f), path.join(to, f));
  const mark = read(`${id}/mark.svg`).replace("<svg ", '<svg aria-hidden="true" ');
  fs.writeFileSync(path.join(to, "index.html"), `<!DOCTYPE html>
<html lang="he" dir="rtl" data-theme="${d.theme}">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${d.title}</title>
<meta name="claude:search" content="${d.about}">
<meta name="description" content="מחברים את המודל לסוכן ה־AI ושואלים על קורסים, מטלות וציונים בשיחה רגילה.">
<link rel="icon" href="mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="assets/htz/css/htz.css"><link rel="stylesheet" href="flow.css"><link rel="stylesheet" href="look.css">
<script src="assets/htz/js/htz.js" defer></script><script src="motion.js" defer></script><script src="flow.js" defer></script>
</head>
<body>
<div class="hz-sky"></div><span id="top"></span>
<header class="hz-bar"><a class="hz-chip hz-chip--logo" href="#top" aria-label="Kampus, לתחילת הדף"><span class="k-name" dir="ltr">${mark}Kampus</span></a><div class="hz-bar-e"><div class="hz-chip"><button type="button" data-pour="#a11yMenu" aria-expanded="false" aria-controls="a11yMenu" aria-label="נגישות"><i data-ic="a11y"></i></button><button type="button" data-pour="#menu" aria-expanded="false" aria-controls="menu" aria-label="תפריט"><span class="hz-burger"><i></i><i></i><i></i></span></button></div></div></header>
${menu}
<main>${d.main.replaceAll("{{mark}}", mark)}</main>
<footer class="hz-foot"><div class="k-by"><span class="k-name" dir="ltr">${mark}Kampus</span><a class="hz-by" href="https://htz-studios.com"><span>נבנה ב־</span><span class="hz-logo" role="img" aria-label="H.T.Z Studios"></span></a></div><p class="k-foot">השמות והלוגואים של הסוכנים ושל Moodle שייכים לבעליהם. Kampus אינו קשור אליהם.</p></footer>
${d.dock === false ? "" : `<div class="hz-dock"><button type="button" class="hz-slide" data-connect=""><i></i><span>לחבר את הסוכן</span><span class="hz-chev"></span></button></div>`}
${d.flow.replaceAll("{{mark}}", mark)}
</body>
</html>
`);
  execFileSync("node", [path.join(skill, "scripts/inline.mjs"), path.join(to, "index.html"), path.join(out, `${id}.html`)], { stdio: "inherit" });
}
