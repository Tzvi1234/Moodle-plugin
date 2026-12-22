const row = (k, t, v = "") => `<div data-row="${k}"><dt>${t}</dt><dd>${v}</dd></div>`;
const card = (rows, bot, cls = "") => `<div class="c-card ${cls}"><div class="c-head"><span class="c-slot"></span><span class="k-name" dir="ltr">{{mark}}Kampus</span></div><div class="c-pic">${bot}</div><p class="c-who">סוכן AI</p><dl>${rows}</dl><span class="c-stamp" aria-hidden="true">מחובר</span></div>`;
export default ({ agents, ag, flow, chat, asks, faq, control, bot }) => ({
  theme: "color", title: "Kampus · כיוון 2, הכרטיס",
  about: "Design direction for Kampus, which connects a Moodle site to an AI agent. A colourful Hebrew landing page where the agent receives a student card on a strap, with a clickable connection that prints each answer on the card.",
  main: `<section class="hz-sec c-hero"><div class="hz-stack"><h1 class="hz-hero"><span>הסוכן שלכם</span><br><span>מקבל</span><br><span class="big">כרטיס סטודנט.</span></h1><p class="hz-lead" data-in>איתו הוא נכנס למודל: קורסים, מטלות, ציונים והגשות.</p></div>
<div class="c-hang" id="hang" aria-hidden="true"><span class="c-strap"></span>${card(row("agent", "סוכן", "Claude") + row("site", "מודל", "moodle.jct.ac.il") + row("role", "תפקיד", "סטודנטית") + row("ask", "שואל קודם", "בפעולות רגישות"), bot("bust", "", ""))}<small>כרטיס לדוגמה</small></div></section>
<section class="hz-sec hz-sheet c-agents" id="agents" data-ground="turquoise"><h2 class="hz-h1" data-in>למי מנפיקים?</h2><div class="c-row">${agents.map((a, i) => `<button type="button" data-connect="${a.name}" data-in style="--i:${i}">${ag(a)}<b dir="ltr">${a.name}</b></button>`).join("")}</div></section>
<section class="hz-sec k-ask" id="ask" data-ground="paper"><div class="hz-two"><div class="hz-stack"><h2 class="hz-h1" data-in>מה עושים <em>עם הכרטיס?</em></h2>${asks}</div>${chat}</div></section>
<section class="hz-sec hz-sheet" id="control" data-ground="ink"><div class="hz-two"><h2 class="hz-h1" data-in>הכרטיס פותח <em>רק מה שהרשיתם</em></h2>${control()}</div></section>
<section class="hz-sec c-price"><div class="hz-stack"><h2 class="hz-h1" data-in>הנפקת כרטיס</h2><p class="hz-lead">בלי הרשמה ובלי אשראי. קוד פתוח, לכל סטודנט ובכל מוסד.</p></div><p class="k-price"><small>₪</small>0</p></section>
<section class="hz-sec" id="faq" data-ground="paper"><div class="hz-two hz-two--text"><h2 class="hz-h1" data-in>שאלות מהתור</h2>${faq}</div></section>`,
  flow: flow(["paper", "paper", "paper", "paper", "paper", "paper", "paper", "turquoise"], `<div class="c-desk" aria-hidden="true">${card(row("agent", "סוכן") + row("site", "מודל") + row("role", "תפקיד") + row("ask", "שואל קודם"), bot("bust", "", ""), "c-live")}</div><div class="c-win" aria-hidden="true">${bot("phone", "lit/")}</div>`),
});
