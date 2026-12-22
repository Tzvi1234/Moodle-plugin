import type { Lang } from "./env";
import { esc, page, say } from "./page";

/** The front page: the address to paste into an agent, and where to paste it. */
export function homePage(lang: Lang, origin: string): Response {
  const t = say(lang), address = `${origin}/mcp`;
  const steps = (items: string[]) => `<ol>${items.map((i) => `<li>${i}</li>`).join("")}</ol>`;
  const agent = (name: string, items: string[]) => `<details><summary><bdi>${name}</bdi></summary>${steps(items)}</details>`;
  const paste = t("מדביקים את הכתובת ולוחצים על התחברות.", "Paste the address and press connect.");
  return page({
    lang, title: t("חיבור המודל לסוכן AI", "Connect Moodle to your AI agent"),
    body: `<p><a href="?lang=${lang === "he" ? "en" : "he"}">${lang === "he" ? "English" : "עברית"}</a></p>
<h1>Kampus</h1>
<p>${t("מחבר את המודל שלך לסוכן ה-AI שלך: קורסים, קבצים, מטלות, בחנים וציונים.", "Connects your Moodle to your AI agent: courses, files, assignments, quizzes and grades.")}</p>
<h2><label for="a">${t("הכתובת להדבקה בסוכן", "The address to paste into your agent")}</label></h2>
<p><input type="text" id="a" dir="ltr" readonly value="${esc(address)}"></p>
<p><button type="button" id="c">${t("העתק", "Copy")}</button> <span id="s" role="status"></span></p>
<h2>${t("איך מתחברים", "How to connect")}</h2>
${steps([
    t("מוסיפים את הכתובת בסוכן, כחיבור (Connector) מותאם אישית מסוג MCP.", "Add the address to your agent as a custom MCP connector."),
    t("נפתח עמוד שלנו: בוחרים מוסד, תפקיד ומתי הסוכן צריך לבקש אישור.", "Our page opens: choose your school, your role and when the agent must ask for approval."),
    t("מתחברים למודל ומעתיקים אלינו את הקישור שהוא מציג.", "Log in to Moodle and copy the link it shows back to us."),
    t("חוזרים לסוכן ושואלים, למשל: מה יש לי להגיש השבוע?", "Return to the agent and ask, for example: what is due this week?"),
  ])}
<h2>${t("איפה מוסיפים", "Where to add it")}</h2>
${agent("Claude", [t("הגדרות, ואז חיבורים (Connectors).", "Settings, then Connectors."), t("הוספת חיבור מותאם אישית (Add custom connector).", "Add custom connector."), paste])}
${agent("ChatGPT", [t("בהגדרות, מפעילים מצב מפתחים (Developer mode). הוא לא זמין בכל מנוי.", "In Settings, turn on Developer mode. Not every plan has it."), t("יוצרים חיבור חדש עם אימות OAuth.", "Create a new connector with OAuth."), paste])}
${agent(t("סוכן אחר", "Another agent"), [t("ברוב הסוכנים שפועלים בעצמם מספיק להדביק את הכתובת בצ׳אט ולכתוב ״תתחבר לזה״.", "With most agents that act on their own, paste the address in the chat and write “connect to this”."), t("אם זה לא עובד, מחפשים בהגדרות MCP, חיבורים או Connectors ומדביקים שם.", "If that fails, look in the settings for MCP or Connectors and paste it there.")])}
<h2>${t("פרטיות", "Privacy")}</h2>
<p>${t("אנחנו לא שומרים את הסיסמה, את המפתח או את החומרים שלך. המפתח מוצפן ונשמר אצל הסוכן, והחיבור מסתיים אחרי 90 יום לכל היותר.", "We do not store your password, key or materials. The key is encrypted and kept by your agent, and the connection ends after 90 days at most.")}</p>`,
    script: `const a=document.getElementById("a"),s=document.getElementById("s");a.onfocus=()=>a.select();
document.getElementById("c").onclick=async()=>{try{await navigator.clipboard.writeText(a.value);s.textContent=${JSON.stringify(t("הועתק", "Copied"))}}catch{a.focus();s.textContent=${JSON.stringify(t("סמן והעתק ידנית", "Select and copy it"))}}};`,
  });
}
