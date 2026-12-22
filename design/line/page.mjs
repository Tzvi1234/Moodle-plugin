export default ({ agents, ag, flow, chat, asks, faq, control, bot }) => ({
  theme: "dark", title: "Kampus · כיוון 3, הקו",
  about: "Design direction for Kampus, which connects a Moodle site to an AI agent. A dark Hebrew landing page set on the night before a deadline, with one orange cable running through the page and through a clickable connection that ends in morning light.",
  main: `<svg class="n-line" id="wire" aria-hidden="true"><path class="bed"/><path class="lit"/></svg>
<section class="hz-sec n-hero"><div class="hz-stack"><h1 class="hz-hero hz-lamp"><span>מחר מגישים.</span><br><span>הסוכן</span><br><span class="big">כבר במודל.</span></h1><p class="hz-lead" data-in>מחברים פעם אחת, ושואלים על קורסים, מטלות וציונים בשיחה רגילה.</p></div><div class="n-bot" aria-hidden="true">${bot("headset", "dark/")}<i data-knot="v"></i></div></section>
<section class="hz-sec n-agents" id="agents"><i class="n-side n-side--in" data-knot="v"></i><h2 class="hz-h1" data-in>מתחבר לסוכן שכבר יש לכם</h2><div class="n-plugs">${agents.map((a) => `<button type="button" data-connect="${a.name}"><span class="n-plug" data-knot="h">${ag(a)}</span><b dir="ltr">${a.name}</b></button>`).join("")}</div></section>
<section class="hz-sec k-ask n-ask" id="ask"><i class="n-side" data-knot="v"></i><div class="hz-two"><div class="hz-stack"><p class="n-clock hz-num" dir="ltr" aria-hidden="true">23:41</p><h2 class="hz-h1" data-in>עוד יש זמן <em>לשאול</em></h2>${asks}</div>${chat}</div></section>
<section class="hz-sec n-control" id="control"><i class="n-side n-side--l" data-knot="v"></i><div class="hz-two"><div class="hz-stack"><h2 class="hz-h1" data-in>הקו פתוח. <em>היד על המתג שלכם.</em></h2></div>${control()}</div></section>
<section class="hz-sec hz-sheet n-dawn" data-ground="yellow"><i class="n-end" data-knot="v"></i><p class="n-clock hz-num" dir="ltr" aria-hidden="true">07:30</p><h2 class="hz-h1" data-in>בוקר טוב. הוגש.</h2><p class="hz-lead">₪0, בלי הרשמה. הקוד פתוח, לכל סטודנט ובכל מוסד.</p></section>
<section class="hz-sec" id="faq"><div class="hz-two hz-two--text"><h2 class="hz-h1" data-in>שאלות של שתיים בלילה</h2>${faq}</div></section>`,
  flow: flow(["base", "base", "base", "base", "base", "base", "base", "yellow"], `<svg class="n-cable" id="cable" aria-hidden="true"><path class="bed"/><path class="lit"/></svg><i class="n-spark" id="spark"></i>`),
});
