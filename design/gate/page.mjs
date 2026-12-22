const ROOMS = ["yellow", "paper", "turquoise", "paper", "ink", "yellow", "paper", "turquoise"];
export default ({ agents, ag, flow, chat, asks, faq, control, bot }) => ({
  theme: "color", dock: false, title: "Kampus · כיוון 1, השער",
  about: "Design direction for Kampus, which connects a Moodle site to an AI agent. A Hebrew landing page built around arched gates, with a clickable step by step connection where every step is a door into the next room.",
  main: `<section class="hz-sec g-hero"><div class="hz-stack"><h1 class="hz-hero hz-lamp"><span>המודל</span><br><span>נפתח</span><br><span class="big">לסוכן שלכם.</span></h1><p class="hz-lead" data-in>מחברים פעם אחת, ושואלים על קורסים, מטלות וציונים בשיחה רגילה.</p>
<div class="g-cta"><span class="g-side" aria-hidden="true">${agents.slice(0, 3).map(ag).join("")}</span><button type="button" class="k-btn" data-connect="">לחבר את הסוכן</button><span class="g-side" aria-hidden="true">${agents.slice(3).map(ag).join("")}<span class="k-ag g-more"></span></span></div></div>
<button type="button" class="g-gate" data-connect="" aria-label="לחבר את הסוכן" tabindex="-1">${[0, 1, 2, 3, 4].map((i) => `<i style="--n:${i}"></i>`).join("")}</button></section>
<section class="hz-sec g-agents" id="agents" data-ground="turquoise"><h2 class="hz-h1" data-in>דלת לכל סוכן</h2><div class="g-doors">${agents.map((a, i) => `<button type="button" data-connect="${a.name}" data-in style="--i:${i}"><span class="g-door"><span class="g-leaf">${ag(a)}</span></span><b dir="ltr">${a.name}</b></button>`).join("")}</div></section>
<section class="hz-sec hz-sheet k-ask" id="ask" data-ground="ink"><div class="hz-two"><div class="hz-stack"><h2 class="hz-h1" data-in>שואלים. <em>הוא נכנס ובודק.</em></h2>${asks}</div>${chat}</div></section>
<section class="hz-sec" id="control" data-ground="paper"><div class="hz-two"><div class="hz-stack"><h2 class="hz-h1" data-in>אתם מחליטים אילו דלתות פתוחות</h2>${control()}</div><div class="g-bot" aria-hidden="true">${bot("book")}</div></div></section>
<section class="hz-sec g-price"><h2 class="hz-h1" data-in>פתוח לכל הסטודנטים</h2><p class="g-sum" dir="ltr">0 ₪</p><ul><li>בלי הרשמה</li><li>בלי כרטיס אשראי</li><li>קוד פתוח</li></ul></section>
<section class="hz-sec" id="faq" data-ground="paper"><div class="hz-two hz-two--text"><h2 class="hz-h1" data-in>לפני שנכנסים</h2>${faq}</div></section>`,
  flow: flow(ROOMS, "", (i) => i < 7 ? `<span class="g-next" data-ground="${ROOMS[i + 1]}" aria-hidden="true"></span>` : `<div class="g-in" aria-hidden="true">${bot("headset", "lit/")}</div>`),
});
