/* The connection, one question at a time. A direction supplies the motion through window.KD:
   enter(flow, from), leave(flow), move(old, next, forward), picked(key, text, from), done(old, next). Each may return a promise. */
(function () {
  var $ = function (s, n) { return (n || document).querySelector(s); }, $$ = function (s, n) { return [].slice.call((n || document).querySelectorAll(s)); };
  /* the viewer that hosts a preview may set its own theme; this page has one look */
  var root = document.documentElement, theme = root.getAttribute('data-theme'); new MutationObserver(function () { if (root.getAttribute('data-theme') !== theme) root.setAttribute('data-theme', theme); }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  var K = window.K = { answers: {}, $: $, $$: $$ }, flow = $('#flow'), steps = $$('.k-step', flow), at = 0, first = 0, busy = false, opener = null, wait = function (ms) { return new Promise(function (r) { setTimeout(r, HTZ.still() ? 0 : ms); }); };
  /* one animation, or none for whoever asked for less motion */
  K.go = function (el, frames, ms, ease, o) { if (!el || HTZ.still()) return Promise.resolve(); return el.animate(frames, Object.assign({ duration: ms, easing: ease || 'cubic-bezier(.16,1,.3,1)', fill: 'both' }, o)).finished.then(function (a) { a.cancel(); }, function () {}); };
  K.wait = wait; K.last = steps.length - 1;
  K.io = 'cubic-bezier(.65,0,.35,1)'; K.pop = 'cubic-bezier(.3,1.6,.5,1)';
  var phone = matchMedia('(max-width: 760px), (pointer: coarse)').matches, WHERE = { Claude: 'ב־Claude: הגדרות, Connectors, ואז Add custom connector.', ChatGPT: 'ב־ChatGPT: מפעילים Developer mode בהגדרות ומוסיפים חיבור חדש.' };
  function names() { $$('[data-agent-name]').forEach(function (n) { n.textContent = K.answers.agent || 'הסוכן'; }); $('#where').textContent = WHERE[K.answers.agent] || 'מחפשים בהגדרות של הסוכן MCP או Connectors.'; }
  function bar() { var s = steps[at], t = getComputedStyle(s); flow.style.setProperty('--tf', t.getPropertyValue('--fg')); $('.k-count b', flow).textContent = Math.min(at + 1, K.last) + '/' + K.last; $('.k-count', flow).style.setProperty('--p', at / K.last); $('[data-prev]', flow).hidden = at <= first || at === K.last; $('.k-count', flow).style.visibility = at === K.last ? 'hidden' : ''; }
  function show(n) { var o = steps[at], s = steps[n], f = n > at; if (busy || n === at || !s) return; busy = true; s.hidden = false; s.scrollTop = 0; at = n; bar(); HTZ.buzz(6); return Promise.resolve((n === K.last && KD.done ? KD.done : KD.move)(o, s, f)).then(function () { o.hidden = true; busy = false; $('h2', s).focus({ preventScroll: true }); }); }
  K.next = function () { return show(at + 1); };
  K.open = function (from, agent) {
    if (busy || !flow.hidden) return; busy = true; opener = from; K.answers = agent ? { agent: agent } : {}; first = at = agent ? 1 : 0; $$('[aria-pressed]', flow).forEach(function (b) { b.setAttribute('aria-pressed', 'false'); }); $('#site').value = ''; HTZ.fault($('#site'), ''); reset(); names(); steps.forEach(function (s, i) { s.hidden = i !== at; });
    flow.hidden = false; bar(); if (KD.start) KD.start(K.answers); $('main').inert = true; $$('.hz-dock, .hz-bar').forEach(function (n) { n.inert = true; });
    return Promise.resolve(KD.enter(flow, from)).then(function () { root.classList.add('hz-held'); busy = false; $('h2', steps[at]).focus({ preventScroll: true }); });
  };
  K.close = function () { if (busy || flow.hidden) return; busy = true; root.classList.remove('hz-held'); return Promise.resolve(KD.leave(flow, opener)).then(function () { flow.hidden = true; $('main').inert = false; $$('.hz-dock, .hz-bar').forEach(function (n) { n.inert = false; }); busy = false; if (opener) opener.focus({ preventScroll: true }); HTZ.read(); }); };
  function label(b, t) { $('span', b).textContent = t; }
  function reset() { label($('#copyA'), 'להעתיק את הכתובת'); $('#copyA').removeAttribute('data-done'); label($('#openM'), phone ? 'להעתיק את הכתובת' : 'לפתוח את המודל'); $('#openM').removeAttribute('data-done'); label($('#paste'), 'להדביק ולסיים'); $('#paste').disabled = false; }
  $('#openP').textContent = phone ? 'מעתיקים את הכתובת ומדביקים אותה בכרום או בספארי. ככה האפליקציה של מודל לא קופצת.' : 'המודל נפתח בלשונית חדשה. מתחברים כרגיל, ומשאירים את העמוד הזה פתוח.';
  $('#keyP').textContent = phone ? 'במודל מופיע קישור. לחיצה ארוכה עליו, ואז העתקת הכתובת שלו.' : 'במודל מופיע קישור. קליק ימני עליו, ואז העתקת הכתובת שלו.'; $('#openA').hidden = !phone;
  function twoTap(b, text, act) { b.addEventListener('click', function () { if (b.hasAttribute('data-done')) return K.next(); Promise.resolve(act()).catch(function () {}).then(function () { b.setAttribute('data-done', ''); label(b, text); HTZ.buzz(14); }); }); }
  var copy = function (id) { return function () { return navigator.clipboard ? navigator.clipboard.writeText($(id).textContent.trim()) : null; }; };
  twoTap($('#copyA'), 'הועתק. להמשיך', copy('#addr')); twoTap($('#openM'), phone ? 'הועתק. להמשיך' : 'התחברתי. להמשיך', phone ? copy('#openA') : function () { });
  function answer(key, text, b) { K.answers[key] = text; if (key === 'agent') names(); busy = true; return Promise.resolve(KD.picked ? KD.picked(key, text, b) : wait(260)).then(function () { busy = false; return K.next(); }); }
  flow.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b || busy) return;
    if (b.matches('[data-shut]')) return K.close(); if (b.matches('[data-prev]')) return show(at - 1);
    if (b.hasAttribute('data-pick')) { $$('button', b.parentNode).forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); }); HTZ.buzz(6); answer(b.getAttribute('data-pick'), b.getAttribute('data-v'), b); }
    if (b.hasAttribute('data-site')) { $('#site').value = b.getAttribute('data-site'); HTZ.fault($('#site'), ''); $('#site').focus(); }
  });
  $('#siteF').addEventListener('submit', function (e) { e.preventDefault(); if (busy) return; var i = $('#site'), v = i.value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''); if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v)) { HTZ.fault(i, v ? 'זו לא כתובת של אתר. מעתיקים אותה מהדפדפן, מתוך המודל' : 'צריך את הכתובת של המודל'); return i.focus(); } answer('site', v, i); });
  $('#paste').addEventListener('click', function () { if (busy) return; label(this, 'מתחבר'); this.disabled = true; wait(1100).then(K.next); });
  document.addEventListener('keydown', function (e) { if (flow.hidden) return; if (e.key === 'Escape') { e.stopPropagation(); K.close(); } if (e.key === 'Tab') { var g = $$('button, input', flow).filter(function (n) { return n.offsetHeight && !n.disabled && getComputedStyle(n).visibility !== 'hidden'; }), a = e.shiftKey ? g[0] : g[g.length - 1]; if (document.activeElement === a) { e.preventDefault(); (e.shiftKey ? g[g.length - 1] : g[0]).focus(); } } }, true);
  document.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-connect]'); if (b && !e.defaultPrevented) K.open(b, b.getAttribute('data-connect')); });
  /* the sample chat */
  var CHAT = [[['in', 'מה יש לי להגיש השבוע?'], ['act', 'בודק במודל'], ['out', 'שתי מטלות. תרגיל 4 באלגברה עד מחר ב־23:59, ודוח מעבדה ביום חמישי.']], [['in', 'תסכם לי את המצגת של היום'], ['act', 'קורא את הקובץ מהקורס'], ['out', 'שלושה נושאים: מטריצות, דטרמיננטה והיפוך. להתחיל מהראשון?']], [['in', 'תגיש את תרגיל 4'], ['act', 'מצרף את הקובץ'], ['out', 'הקובץ מוכן להגשה באלגברה. להגיש?'], ['in', 'כן'], ['done', 'הוגש במודל']]], log = $('#log');
  if (log) { $$('#asks button').forEach(function (b, i) { b.addEventListener('click', function () { $$('#asks button').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); }); HTZ.chat(log, CHAT[i], true); }); }); new IntersectionObserver(function (l, o) { if (l[0].isIntersecting) { o.disconnect(); $('#asks button').click(); } }, { threshold: .4 }).observe(log); }
})();
