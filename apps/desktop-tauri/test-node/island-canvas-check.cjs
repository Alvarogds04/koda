'use strict';
/* K3-15 T10b (S15; human, 9-dic, verbatim: «lo quiero exactamente igual en tamaño y todo igual al canvas», choice «canvas
   completo, ventana crece»). The island IS the approved canvas measured in real Chromium on the design boards 01-05 (ODD L19):
   every card state is 504x460 r20, EXCEPT the composer's «+» menu open (504x520) and an Abitobot's own page (504x540). The
   widths 632/760/200/72 belong to the rails and arrive with T5, so every state here keeps the 504-wide rest canvas.
   What this check MEASURES, in real layout (island-geometry-harness, Playwright):
     (a) each state's card is EXACTLY its canvas box, radius 20 on all four corners, inside the 792x580 window, and no card body
         overflows it horizontally (scrollWidth <= clientWidth) — the content keeps its own markup (that is T5) and is simply laid
         out in the bigger box;
     (b) in a card SHORTENED by the host (a 268 px work area -> the 240 floor, geometry::clamp_card_height) the card body scrolls
         and the last control is reachable: scrollIntoView puts it inside the card instead of under a clip;
     (c) PRESERVE, the negative side: the compact disc stays 40x32 r16 and the fold-to-Koda round trip returns to exactly that box.
   Run: node test-node/island-canvas-check.cjs */
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-canvas-check: playwright is not installed here (no real layout engine) — NOT a pass'); process.exit(0); }

const W = 504, H460 = 460, MENU = 520, PAGE = 540, R = 20, DISC = { w: 40, h: 32, r: 16 };

// ── the canvas table (ODD L19): every state of the island is one of these boxes ──────────────────────────────────────────────
const HOY_RESULT = [{ id: 'canvas-r1', kind: 'result', minikoda: 'api', text: '14 pruebas pasaron', createdAt: new Date().toISOString() }];
const HOY_ERROR = [{ id: 'canvas-e1', kind: 'error', minikoda: 'api', text: 'no pudo correr las pruebas. Falta DATABASE_URL.', createdAt: new Date().toISOString() }];
const tab = id => async p => { await H.goTab(p, id, { force: true }); await p.waitForTimeout(700); };
// (b) a question that does NOT fit the short card: seven rows (six options with a description each, then «Otra») plus the asker strip
// are far taller than the 188 px a 240 card leaves under its header, so the take-over must take the card's own height and let its body
// scroll — never keep the tall canvas height (408) inside a shorter island, which clips the lower rows and the submit control.
const LONG_OPTIONS = ['eslint', 'prettier', 'vitest', 'tailwind'].map((label, index) => ({ index, label, description: `${label} con su configuración recomendada para el proyecto` }));
const longQuestion = async p => {
  await p.evaluate(options => window.__emit('question:state', { available: true, notice: null, queued: [], queued_count: 0, deliveries: [], pending: {
    id: '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6b', kind: 'question', agent: 'pi', agent_label: 'Pi', project_name: 'api',
    text: '¿Qué dependencias querés instalar en el proyecto antes de la primera compilación?', multi_select: true, allow_free_text: true,
    options, expires_at: Date.now() + 600000, free_text_max: 4000 } }), LONG_OPTIONS);
  await p.waitForTimeout(700);
};

// (b2) R4-001: the overview states that show a bottom band (the «Avisos · N» strip, the Avisos tab, the engine band slot) — the
// states (a) already opens, driven to the band they are about. The strip needs the finished lane to open AND close, so it is fed 2
// settled notices and waited for by the page's own mark (`data-notice-strip="on"`, no notice lane).
const STRIP_NOTES = Array.from({ length: 2 }, (_, i) => ({ id: `0b3a5c9e-8f27-4d11-9a0e-00000000011${i}`, kind: 'settled', severity: 'info',
  title: `Pi terminó su turno ${i + 1}`, detail: `Resultado ${i + 1}`, agent: 'pi', projectName: 'api', at: Date.now(), expiresAt: Date.now() + 600000 }));
const stripOn = async p => {
  await p.evaluate(n => window.__emit('desktop:state', { state: 'expanded', notices: n, card: null, request: null, revision: 9, connections: 1 }), STRIP_NOTES);
  await p.waitForFunction(() => { const c = document.getElementById('capsule'); return c.dataset.noticeStrip === 'on' && !c.dataset.noticeView; }, null, { timeout: 20000 });
  await p.waitForTimeout(400);
};
const OVERVIEW_SHORT = [
  { name: 'Inicio · franja de avisos', sc: { sessions: [], quick: true }, drive: stripOn },
  { name: 'Avisos', sc: { notices: 2 }, drive: tab('avisos') },
  { name: 'Sin motor', sc: { engine: 'down' } },
  // the mirror: a card anchored on its BOTTOM edge carries the band on its TOP edge and pushes #nusa down by the 36 that band adds, so
  // the layer's own height and its pager row must follow the shortened card from that side too
  { name: 'Avisos · anclada abajo', sc: { notices: 2 }, drive: async p => { await tab('avisos')(p); await p.evaluate(() => window.__islandSetState('overview', 'bottom')); await p.waitForTimeout(500); } },
];

/** The boxes (b2) asserts, relative to nothing: the card, the Nusa layer and its body, the band, the engine band slot, the pager
 *  row, and the LAST control the body offers after being scrolled into view — the reach a shortened card has to keep. */
const shortCard = page => page.evaluate(() => {
  const box = el => { const r = el.getBoundingClientRect(); return { t: r.top, b: r.bottom, l: r.left, r: r.right, h: r.height, name: el.id || el.className || el.tagName }; };
  const vis = el => {
    if (!el) return null;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    return s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0 || r.width <= 0 || r.height <= 0 ? null : box(el);
  };
  const isl = document.getElementById('island');
  const controls = [...document.querySelectorAll('#nusa-body button, #nusa-body input, #nusa-body textarea, #nusa-body [role="tab"], #nusa-body a')].filter(el => vis(el));
  const lastEl = controls[controls.length - 1] || null;
  if (lastEl) lastEl.scrollIntoView({ block: 'nearest' });   // the reach a shortened card must give, exactly as (b) measures it
  // every box is read AFTER that scroll, in ONE snapshot: the reach may scroll the island's body (and, in a 268 px test window, the page)
  const card = isl.getBoundingClientRect();
  return { card: { t: card.top, b: card.bottom, h: card.height },
    nusa: vis(document.getElementById('nusa')), body: vis(document.getElementById('nusa-body')),
    band: vis(document.getElementById('notices')), engine: vis(document.getElementById('engine-band')),
    // the pager row: the dots and the house disc share the card's last pixels
    pager: [document.getElementById('nusa-dots'), document.getElementById('nusa-home')].map(vis).filter(Boolean),
    last: lastEl ? box(lastEl) : null, edge: document.getElementById('capsule').dataset.edge || null };
});

const STATES = [
  // name · harness scenario · extra driving · expected card
  { name: 'Inicio', sc: {}, w: W, h: H460 },
  { name: 'Agentes', sc: {}, drive: tab('agentes'), w: W, h: H460 },
  { name: 'Avisos', sc: { notices: 2 }, drive: tab('avisos'), w: W, h: H460 },
  { name: 'Avisos vacío', sc: { notices: 0 }, drive: tab('avisos'), w: W, h: H460 },
  { name: 'Sin motor', sc: { engine: 'down' }, w: W, h: H460 },
  { name: 'Conexión perdida', sc: { unavailable: true }, w: W, h: H460 },
  { name: 'Sin cuenta', sc: { engine: 'account' }, w: W, h: H460 },
  { name: 'Hoy (resultados)', sc: { hoy: HOY_RESULT, hoyTab: true }, w: W, h: H460 },
  { name: 'Hoy (errores)', sc: { hoy: HOY_ERROR, hoyTab: true }, w: W, h: H460 },
  { name: 'Hoy (vacío)', sc: { hoy: [], hoyTab: true }, w: W, h: H460 },
  // AVISOS-03 T13 (S9): a question/permission take-over fits its CONTENT (200..460, never taller than the canvas) instead of
  // drawing the whole 460 canvas with an empty strip below. `shorter` pins that a short permission really is shorter than 460.
  { name: 'Pregunta (opciones)', sc: { question: 'plain' }, w: W, fit: true },
  { name: 'Pregunta (con descripción)', sc: { question: 'plain', described: true }, w: W, fit: true },
  { name: 'Pregunta (varias)', sc: { question: 'multi' }, w: W, fit: true },
  { name: 'Pregunta (pasos)', sc: { question: 'form' }, w: W, fit: true },
  { name: 'Permiso (Claude)', sc: { question: 'approval' }, w: W, fit: true, shorter: true },
  { name: 'Permiso (Pi)', sc: { bridgeCard: true }, w: W, h: H460 },
  { name: 'Terminó', sc: { finishedCard: 'pi', sessions: [], quick: true }, w: W, h: H460 },
  { name: 'Chat (vacío)', sc: { chat: true }, w: W, h: H460 },
  { name: 'Chat · menú «+» abierto', sc: { chat: true }, drive: async p => { await p.click('#chat-plus'); await p.waitForTimeout(600); }, w: W, h: MENU },
  { name: 'Finanzas (página del Abitobot)', sc: {}, drive: async p => { await p.evaluate(() => window.AbitoFinanzasPage.open()); await p.waitForTimeout(600); }, w: W, h: PAGE },
];

// the boxes that carry a card's content: each one must fit the card it is drawn in (no horizontal overflow, ever)
const BODIES = ['#nusa', '#nusa-body', '#nusa-panel', '#question', '#question-options', '#question-nav', '#permission', '#permission #card-actions',
  '#notices', '#notice-card', '#hoy', '#hoy-panel', '#hoy-list', '#chat', '#chat-body', '#chat-log', '#chat-composer', '#finanzas-page',
  '#finanzas-body', '#engine-band', '#overview-view', '#island-header', '#composer-menu'];

const probe = (page, bodies) => page.evaluate(list => {
  const isl = document.getElementById('island'), cap = document.getElementById('capsule'), s = getComputedStyle(isl), b = isl.getBoundingClientRect();
  const box = el => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const out = [];
  for (const sel of list) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect(), st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || r.width <= 0 || r.height <= 0) continue;
      out.push({ sel, ...box(el), sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, ox: st.overflowX });
    }
  }
  const win = { w: innerWidth, h: innerHeight };
  // every element the island draws (not the fixed-position toasts, which live outside it) must be inside the card horizontally
  const outside = [...isl.querySelectorAll('*')].filter(el => {
    const st = getComputedStyle(el), r = el.getBoundingClientRect();
    if (st.display === 'none' || st.visibility === 'hidden' || r.width <= 0 || r.height <= 0) return false;
    if (st.position === 'fixed') return false;
    return r.left < b.left - 1 || r.right > b.right + 1;
  }).map(el => { const r = el.getBoundingClientRect(); return `${el.id || el.className || el.tagName} ${Math.round(r.left)}..${Math.round(r.right)}`; });
  return { w: b.width, h: b.height, l: b.left, t: b.top, r: b.right, b: b.bottom, radius: [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomLeftRadius, s.borderBottomRightRadius],
    phase: cap.dataset.phase, win, bodies: out, outside, hidden: isl.hidden };
}, bodies);

(async () => {
  let ran = 0; const bad = [];
  for (const st of STATES) {
    const r = await H.open(st.sc);
    const tag = st.name;
    try {
      if (st.drive) await st.drive(r.page);
      await r.page.waitForTimeout(500);
      const m = await probe(r.page, BODIES);
      ran += 1;
      const fail = msg => bad.push(`${tag}: ${msg}`);
      const hOk = st.fit ? m.h >= 200 && m.h <= H460 + 0.5 : Math.abs(m.h - st.h) <= 0.5;
      if (Math.abs(m.w - st.w) > 0.5 || !hOk) fail(`card ${Math.round(m.w)}x${Math.round(m.h)} is not the expected ${st.w}x${st.h ?? '200..460 (content-fit)'}`);
      if (st.shorter && !(m.h < H460 - 1)) fail(`the short permission keeps the fixed canvas ${Math.round(m.h)} instead of fitting its content`);
      if (m.radius.some(x => parseFloat(x) !== R)) fail(`corners ${m.radius.join('/')} are not r${R} on all four`);
      if (m.l < -0.5 || m.r > m.win.w + 0.5 || m.t < -0.5 || m.b > m.win.h + 0.5) fail(`the card ${Math.round(m.l)}..${Math.round(m.r)} x ${Math.round(m.t)}..${Math.round(m.b)} leaves the ${m.win.w}x${m.win.h} window`);
      if (m.outside.length) fail(`drawn outside the card: ${m.outside.slice(0, 4).join(', ')}`);
      for (const b of m.bodies) {
        // a body that CLIPS or SCROLLS its content must never be wider than its box (visible overflow, e.g. a pill's own decoration,
        // is not content leaving the card: nothing outside the card is asserted separately, below)
        if (b.ox !== 'visible' && b.sw > b.cw + 1) fail(`${b.sel} overflows horizontally (${b.sw} > ${b.cw})`);
        if (b.l < m.l - 1 || b.r > m.r + 1) fail(`${b.sel} spans ${Math.round(b.l)}..${Math.round(b.r)}, outside the card ${Math.round(m.l)}..${Math.round(m.r)}`);
      }
    } finally { await r.close(); }
  }

  // ── (b) SHORTENED BY THE HOST: a 268 px work area leaves the 240 floor. The card body scrolls; the last control is reachable ─────
  for (const st of [{ name: 'chat', sc: { chat: true }, last: '#chat-send' },
    { name: 'pregunta', sc: { question: 'plain' }, last: '#question-skip' },
    { name: 'pregunta larga', sc: { question: 'plain' }, drive: longQuestion, last: '#question-primary', long: true },
    // K3-15 T10b (S15) correction: a SHORT card must keep every other take-over and page usable, not only the chat and the question — the
    // permission pair, «Terminó», the error / no-connection overview (its dock), Hoy's last tab, an Abitobot's page and the composer's «+»
    // menu. Each state's LAST control is scrolled into view and must land inside the 240 card; whatever clips it must be a container that
    // really scrolls (an «overflow: hidden» clip is a control nobody can reach, at any scroll position).
    { name: 'permiso (Claude)', sc: { question: 'approval' }, last: '#question-approval-actions > *:last-child' },
    { name: 'terminó', sc: { finishedCard: 'pi', sessions: [], quick: true }, last: '#notice-card-ok' },
    { name: 'sin motor', sc: { engine: 'down' }, last: '#nusa-panel .nusa-dock button:last-child' },
    { name: 'conexión perdida', sc: { unavailable: true }, last: '#nusa-panel .nusa-dock button:last-child' },
    { name: 'Hoy', sc: { hoy: HOY_RESULT, hoyTab: true }, last: '#hoy-tab-errores' },
    { name: 'página del Abitobot', sc: {}, drive: async p => { await p.evaluate(() => window.AbitoFinanzasPage.open()); await p.waitForTimeout(600); }, last: '#finanzas-send' },
    { name: 'menú «+»', sc: { chat: true }, drive: async p => { await p.click('#chat-plus'); await p.waitForTimeout(600); }, last: '#composer-menu > *:last-child' }]) {
    const r = await H.open(st.sc);
    try {
      if (st.drive) await st.drive(r.page);
      // the harness's window IS the work area the page can read (screen.availHeight): 268 -> the 240 floor of clamp_card_height
      await r.page.setViewportSize({ width: 792, height: 268 });
      await r.page.waitForTimeout(600);
      const m = await probe(r.page, BODIES);
      ran += 1;
      if (Math.round(m.h) !== 240) bad.push(`${st.name}: a 268 px work area shortens the card to the 240 floor (got ${Math.round(m.h)})`);
      if (Math.round(m.w) !== W) bad.push(`${st.name}: the shortened card keeps the canvas width (got ${Math.round(m.w)})`);
      const scrolled = await r.page.evaluate(() => [...document.querySelectorAll('#island *')].filter(el => {
        const s = getComputedStyle(el), b = el.getBoundingClientRect();
        return b.height > 0 && s.display !== 'none' && el.scrollHeight > el.clientHeight + 1 && (s.overflowY === 'auto' || s.overflowY === 'scroll');
      }).map(el => el.id || el.className));
      if (!scrolled.length) bad.push(`${st.name}: a card shorter than its content scrolls its body (found none)`);
      const reach = await r.page.evaluate(sel => {
        const el = document.querySelector(sel), isl = document.getElementById('island');
        if (!el) return { found: false };
        el.scrollIntoView({ block: 'nearest' });
        const b = el.getBoundingClientRect(), i = isl.getBoundingClientRect();
        // every ancestor that would CLIP this control, and whether it scrolls: a `hidden` clip can never be scrolled out of the way
        const clips = [];
        for (let x = el.parentElement; x && x !== document.body; x = x.parentElement) {
          const s = getComputedStyle(x);
          if (s.overflowY === 'auto' || s.overflowY === 'scroll' || s.overflowY === 'hidden') clips.push({ who: x.id || x.className, oy: s.overflowY });
        }
        return { found: true, top: b.top, bottom: b.bottom, islTop: i.top, islBottom: i.bottom, h: b.height, clips };
      }, st.last);
      if (!reach.found) bad.push(`${st.name}: ${st.last} exists in the shortened card`);
      else if (!(reach.h > 0)) bad.push(`${st.name}: ${st.last} keeps a real box (${reach.h})`);
      else if (!(reach.top >= reach.islTop - 1 && reach.bottom <= reach.islBottom + 1))
        bad.push(`${st.name}: ${st.last} is reachable inside the shortened card (${Math.round(reach.top)}..${Math.round(reach.bottom)} vs card ${Math.round(reach.islTop)}..${Math.round(reach.islBottom)})`);
      // whatever clips it must scroll: a hidden clip is a control nobody can reach, whatever the scroll position
      else for (const c of reach.clips || []) if (c.oy === 'hidden') bad.push(`${st.name}: ${st.last} is clipped by ${c.who} (overflow-y hidden) instead of being scrolled into view`);
      // the take-over takes the CARD's height (240 - the 42px header strip - the 10px air) and scrolls its own body, so the five rows
      // (four wire options and «Otra») and the submit control are reached by scrolling instead of being clipped under the island's edge
      // with the tall canvas height.
      if (st.long) {
        const q = await r.page.evaluate(() => {
          const el = document.getElementById('question'), isl = document.getElementById('island'), s = getComputedStyle(el);
          const rows = [...document.querySelectorAll('#question-options .q-option')];
          const last = rows[rows.length - 1];
          last?.scrollIntoView({ block: 'nearest' });
          const lb = last?.getBoundingClientRect(), ib = isl.getBoundingClientRect();
          // the rows/title scroll inside the take-over (its own body or a list within it), never a clip: whichever box holds the overflow
          // must be a real scroll container and must really be overflowing.
          const scrolls = [...el.querySelectorAll('*')].concat([el]).filter(n => {
            const st = getComputedStyle(n);
            return (st.overflowY === 'auto' || st.overflowY === 'scroll') && n.scrollHeight > n.clientHeight + 1;
          }).map(n => n.id || n.className);
          return { h: el.getBoundingClientRect().height, oy: s.overflowY, islH: ib.height, rows: rows.length, scrolls,
            lastTop: lb?.top ?? null, lastBottom: lb?.bottom ?? null, islTop: ib.top, islBottom: ib.bottom, lastH: lb?.height ?? 0 };
        });
        const body = Math.round(q.islH) - 52; // geometry::CANVAS_*: the card body under the 42px header strip and the 10px air
        if (Math.round(q.h) !== body) bad.push(`${st.name}: the question take-over is the card's body (${Math.round(q.h)} vs ${body} in a ${Math.round(q.islH)} card)`);
        if (q.oy !== 'auto') bad.push(`${st.name}: the take-over scrolls its body when the question is taller (overflow-y ${q.oy})`);
        if (!q.scrolls.length) bad.push(`${st.name}: the long question overflows a scroll container (its rows are scrolled, never clipped)`);
        if (q.rows !== 5) bad.push(`${st.name}: the four wire options and the «Otra» row are drawn (${q.rows})`);
        if (!q.lastH) bad.push(`${st.name}: the last row keeps a real box (${q.lastH})`);
        else if (!(q.lastTop >= q.islTop - 1 && q.lastBottom <= q.islBottom + 1))
          bad.push(`${st.name}: the last row is reachable inside the card (${Math.round(q.lastTop)}..${Math.round(q.lastBottom)} vs ${Math.round(q.islTop)}..${Math.round(q.islBottom)})`);
      }
    } finally { await r.close(); }
  }

  // ── (b2) R4-001: the OVERVIEW states that carry a bottom band follow the SHORTENED card too — the canvas numbers do not ────────
  // #nusa was drawn 460 tall whatever the card was, so its body ran 30..444 and the grouped «Avisos · N» strip rode at 402..434 with the
  // pager row in the card's last 20px. In a 240 card all of that fell BELOW the card: the body's own controls and the strip were drawn
  // outside it, where nothing can be reached. Every one of them must lie inside the card the page actually draws (island.js publishes
  // its height as --card-h / data-card-h) and the band and the pager row must never climb over the body's last reachable control.
  for (const st of OVERVIEW_SHORT) {
    const r = await H.open(st.sc);
    try {
      if (st.drive) await st.drive(r.page);      // the state is reached at full height, then the window is shrunk under it
      // …and the harness's window IS the work area the page can read (screen.availHeight): 268 -> the 240 floor of clamp_card_height
      await r.page.setViewportSize({ width: 792, height: 268 });
      await r.page.waitForTimeout(700);
      const m = await shortCard(r.page);
      ran += 1;
      if (Math.round(m.card.h) !== 240) bad.push(`${st.name}: a 268 px work area shortens the card to the 240 floor (got ${Math.round(m.card.h)})`);
      const rel = b => `${Math.round(b.t - m.card.t)}..${Math.round(b.b - m.card.t)}`;
      const within = (label, b) => {
        if (!b) return;
        if (b.t < m.card.t - 1 || b.b > m.card.b + 1) bad.push(`${st.name}: ${label} ${rel(b)} is outside the ${Math.round(m.card.h)} card (0..${Math.round(m.card.h)})`);
      };
      within('#nusa', m.nusa); within('#nusa body', m.body); within('#notices', m.band); within('#engine-band', m.engine);
      m.pager.forEach((p, i) => within(`the pager row ${i + 1} (${p.name})`, p));
      // the last control the body offers is reached by scrolling its body: it must land inside the card…
      if (!m.last) bad.push(`${st.name}: the body has a last control to reach (found none)`);
      else within(`the body's last control (${m.last.name})`, m.last);
      // …inside the body it belongs to (a clipped control is not reached either), and neither the band nor the pager row may sit on top of it
      if (m.last && m.body && (m.last.b > m.body.b + 1 || m.last.t < m.body.t - 1)) bad.push(`${st.name}: the body's last control (${m.last.name}) lands outside its body ${rel(m.body)} at ${rel(m.last)}`);
      if (m.last && m.band && m.last.b > m.band.t + 0.5 && m.last.t < m.band.b - 0.5) bad.push(`${st.name}: the band reaches over the body's last control (${m.last.name} ${rel(m.last)} vs band ${rel(m.band)})`);
      if (m.last) for (const p of m.pager) if (m.last.b > p.t + 0.5 && m.last.t < p.b - 0.5) bad.push(`${st.name}: the pager row reaches over the body's last control (${m.last.name} ${rel(m.last)} vs ${p.name} ${rel(p)})`);
      // a strip that arrived keeps the canvas seat relative to the card: it stops above the pager row, exactly as at 460
      if (m.band) {
        if (m.card.b - m.band.b < 19) bad.push(`${st.name}: the pager row keeps the card's last 20 px under the strip (strip ends ${Math.round(m.band.b - m.card.t)} of ${Math.round(m.card.h)})`);
        if (m.band.t < m.card.t + 1) bad.push(`${st.name}: the strip rides the card (top ${Math.round(m.band.t - m.card.t)})`);
      }
    } finally { await r.close(); }
  }

  // ── (b3) THE DOCK IS CLICK-REACHABLE IN A SHORT CARD (S15) ─────────────────────────────────────────────────────────────────
  // A native review said the overview's dock (the tab buttons under Koda) could not be clicked in a 240 card. MEASURED here, every one of
  // them is inside the card and elementFromPoint at its centre returns IT (3/3 on a 0..240 card, at 113..143): the assertion stays as the
  // guard, and the band/pager row must never reach over it either.
  {
    const r = await H.open({ sessions: [], quick: true });
    try {
      await r.page.setViewportSize({ width: 792, height: 268 });   // the work area the page reads -> the 240 floor
      await r.page.waitForTimeout(800);
      const m = await r.page.evaluate(() => {
        const isl = document.getElementById('island').getBoundingClientRect();
        const vis = el => { const s = getComputedStyle(el), b = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0 && b.width > 0 && b.height > 0; };
        const dock = [...document.querySelectorAll('#nusa-panel .nusa-dock button')].filter(vis).map(el => {
          const b = el.getBoundingClientRect(), top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return { label: el.getAttribute('aria-label'), t: b.top, b: b.bottom, l: b.left, r: b.right,
            within: b.top >= isl.top - 0.5 && b.bottom <= isl.bottom + 0.5 && b.left >= isl.left - 0.5 && b.right <= isl.right + 0.5,
            ok: !!top && (top === el || el.contains(top)), got: top ? (top.id || top.className || top.tagName) : null };
        });
        return { h: isl.height, dock };
      });
      ran += 1;
      if (Math.round(m.h) !== 240) bad.push(`el dock: a 268 px work area shortens the card to the 240 floor (got ${Math.round(m.h)})`);
      if (!m.dock.length) bad.push('el dock: the Inicio offers its tab buttons in the short card (found none)');
      for (const d of m.dock) {
        if (!d.within) bad.push(`el dock: «${d.label}» ${Math.round(d.t)}..${Math.round(d.b)} x ${Math.round(d.l)}..${Math.round(d.r)} is outside the 240 card`);
        if (!d.ok) bad.push(`el dock: «${d.label}» is not click-reachable (elementFromPoint gives ${d.got})`);
      }
      if (m.dock.length && m.dock.length !== 3) bad.push(`el dock: the three actions are drawn (${m.dock.map(d => d.label).join(', ')})`);
    } finally { await r.close(); }
  }

  // ── (b4) R3-001: a refit KEEPS the reader's scroll position; only a NEW card opens at the top ──────────────────────────────────
  // fitCard() lifts `bottom` and sets height:auto to measure the content, which leaves the scroller without overflow for an instant:
  // the browser clamps scrollTop to 0, so a long card scrolled down jumped to the top on every abito:card-size and data-card-max change.
  {
    const r = await H.open({ question: 'plain' });
    try {
      await longQuestion(r.page);                                // overflows the card
      await r.page.setViewportSize({ width: 792, height: 268 }); // the 240 floor: the card body really scrolls
      await r.page.waitForTimeout(700);
      const bottom = await r.page.evaluate(() => {
        const q = document.getElementById('question');
        q.scrollTop = q.scrollHeight;
        return { top: q.scrollTop, max: q.scrollHeight - q.clientHeight };
      });
      ran += 1;
      if (!(bottom.max > 0 && bottom.top > 0)) bad.push(`R3-001: the long question scrolls (max ${bottom.max}, top ${bottom.top})`);
      const afterSize = await r.page.evaluate(() => {
        const q = document.getElementById('question'), before = q.scrollTop;
        document.dispatchEvent(new CustomEvent('abito:card-size', { detail: { h: 240 } }));
        return { before, top: q.scrollTop };
      });
      if (!(afterSize.top > 0)) bad.push(`R3-001: abito:card-size keeps the scroll position (${afterSize.before} -> ${afterSize.top})`);
      const beforeMax = await r.page.evaluate(() => {
        const q = document.getElementById('question');
        q.scrollTop = q.scrollHeight;
        return q.scrollTop;
      });
      await r.page.evaluate(() => { document.getElementById('capsule').dataset.cardMax = '300'; });
      await r.page.waitForTimeout(300);
      const afterMax = await r.page.evaluate(() => document.getElementById('question').scrollTop);
      if (!(afterMax > 0)) bad.push(`R3-001: a data-card-max change keeps the scroll position (${beforeMax} -> ${afterMax})`);
      // a DIFFERENT question is a NEW card: it still starts at the top
      await r.page.evaluate(() => {
        document.getElementById('question').scrollTop = document.getElementById('question').scrollHeight;
        window.__emit('question:state', { available: true, notice: null, queued: [], queued_count: 0, deliveries: [], pending: {
          id: '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6c', kind: 'question', agent: 'pi', agent_label: 'Pi', project_name: 'api',
          text: '¿Qué dependencias querés instalar en el proyecto antes de la primera compilación?', multi_select: true, allow_free_text: true,
          options: ['eslint', 'prettier', 'vitest', 'tailwind'].map((label, index) => ({ index, label, description: `${label} con su configuración recomendada para el proyecto` })),
          expires_at: Date.now() + 600000, free_text_max: 4000 } });
      });
      await r.page.waitForTimeout(400);
      const fresh = await r.page.evaluate(() => document.getElementById('question').scrollTop);
      if (fresh !== 0) bad.push(`R3-001: a NEW card opens at the top (scrollTop ${fresh})`);
    } finally { await r.close(); }
  }

  // ── (d) THE SCALE IS BOUNDED BY BOTH AXES (S15) ──────────────────────────────────────────────────────────────────────────────────
  // `--nusa-size` scales the WHOLE card (island-nusa.css: #capsule[data-phase="expanded"] { transform: scale(var(--nusa-size,1));
  // transform-origin: 50% 0 }) and the rule behind it only looked at the window's WIDTH (NUSA_MAX_SCALE = 792/504). The ONE window is
  // 792x580, so a TALL state outgrew it: on a wide work area the default Auto is k = 1.1 and an Abitobot's page is 540 x 1.1 = 594, and
  // size L is k = 1.25: the «+» menu 520 x 1.25 = 650, that page 675. Whatever hangs below the window is drawn nowhere and takes no click,
  // and the input region the host lays out is the window: the scaled card must fit BOTH axes.
  const SCALE_STATES = [
    { name: 'descanso', sc: {}, h: H460 },
    { name: 'menú «+»', sc: { chat: true }, drive: async p => { await p.click('#chat-plus'); await p.waitForTimeout(600); }, h: MENU },
    { name: 'página del Abitobot', sc: {}, drive: async p => { await p.evaluate(() => window.AbitoFinanzasPage.open()); await p.waitForTimeout(600); }, h: PAGE },
  ];
  for (const setting of ['auto', 'l']) for (const st of SCALE_STATES) {
    // a 1920px-wide work area is what makes Auto 1.1 and L 1.25: the page reads the SCREEN, so the harness reports that one
    const r = await H.open({ ...st.sc, islandSize: setting, screenW: 1920 });
    try {
      if (st.drive) await st.drive(r.page);
      await r.page.waitForTimeout(600);
      const m = await r.page.evaluate(() => {
        const cap = document.getElementById('capsule'), b = document.getElementById('island').getBoundingClientRect();
        return { k: cap.style.getPropertyValue('--nusa-size') || '', t: b.top, b: b.bottom, h: b.height, w: b.width,
          win: innerHeight, grant: window.__grantedWindowHeight || 0 };
      });
      ran += 1;
      const tag = `${st.name} · escala ${setting}`;
      const ceil = m.grant || m.win;                 // the window itself is the input region; a granted height is never more
      if (m.t < -0.5 || m.b > ceil + 0.5) bad.push(`${tag}: the card ${Math.round(m.w)}x${Math.round(m.h)} rides ${Math.round(m.t)}..${Math.round(m.b)} of the ${m.win} px window (--nusa-size ${m.k || '1'}) — the scale must be bounded by the height too`);
      // the state is still the state and the scale is the only growth: a clip or a re-layout would not be a scale at all
      const k = Number(m.k) || 1;
      if (Math.abs(m.h - st.h * k) > 1.5) bad.push(`${tag}: ${Math.round(m.h)} is not the ${st.h} canvas x ${k} (${Math.round(st.h * k)})`);
      if (Math.abs(m.w - W * k) > 1.5) bad.push(`${tag}: ${Math.round(m.w)} is not the ${W} canvas x ${k} (${Math.round(W * k)})`);
    } finally { await r.close(); }
  }

  // ── (c) PRESERVE: the disc is NOT a canvas card (40x32 r16) and the fold round trip comes back to exactly that box ──────────────
  {
    const r = await H.open({});
    try {
      const boxOf = () => r.page.evaluate(() => {
        const isl = document.getElementById('island'), s = getComputedStyle(isl), b = isl.getBoundingClientRect();
        return { w: b.width, h: b.height, r: [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomLeftRadius, s.borderBottomRightRadius], phase: document.getElementById('capsule').dataset.phase };
      });
      const open = await boxOf();
      await r.page.evaluate(() => window.__islandSetState('compact'));
      await r.page.waitForTimeout(1200);
      const folded = await boxOf();
      await r.page.evaluate(() => window.__islandSetState('overview'));
      await r.page.waitForTimeout(1600);
      const reopened = await boxOf();
      ran += 1;
      if (Math.round(open.w) !== W || Math.round(open.h) !== H460) bad.push(`PRESERVE: the expanded card is the canvas (${Math.round(open.w)}x${Math.round(open.h)})`);
      if (folded.phase !== 'compact') bad.push('PRESERVE: the fold landed on the compact phase');
      if (Math.round(folded.w) !== DISC.w || Math.round(folded.h) !== DISC.h) bad.push(`PRESERVE: the folded disc keeps 40x32 (got ${Math.round(folded.w)}x${Math.round(folded.h)})`);
      if (!folded.r.every(x => parseFloat(x) === DISC.r)) bad.push(`PRESERVE: the disc keeps r16 on all four corners (${folded.r.join('/')})`);
      if (Math.round(reopened.w) !== W || Math.round(reopened.h) !== H460) bad.push(`PRESERVE: the fold-to-Koda round trip returns to the canvas (${Math.round(reopened.w)}x${Math.round(reopened.h)})`);
      if (!reopened.r.every(x => parseFloat(x) === R)) bad.push(`PRESERVE: and to its r20 corners (${reopened.r.join('/')})`);
    } finally { await r.close(); }
  }

  if (bad.length) { for (const b of bad) console.error('FAIL ' + b); console.error(`island-canvas-check: ${bad.length} of ${ran} states/sections failed`); process.exit(1); }
  console.log(`island-canvas-check: ok (${ran} states/sections: canvas boxes, radius, no overflow, short-card scrolling, disc preserved)`);
})().catch(e => { console.error('FAIL ' + ((e && e.message) || e)); process.exit(1); });
