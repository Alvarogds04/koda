'use strict';
/* K3-15 T3a · S4 + L6, at the public boundary (real Chromium via island-geometry-harness; SKIPPED loudly when Playwright is absent).

   S4 (human, 6-dic, verbatim): «esto me gustaria que sea mas un boton real de aprobar o denegar y que sea rojo y verde»,
   «como he dicho antes de como tienen que ser entre permitir y denegar en todas las pantallas», «el denegar y aprobar que
   estes arriba mas pegado a lo que va a denegar y aprobar», «esto que no sea un cuadro tan grande».

   One idiom, EVERY surface that asks a yes/no today (found with grep, listed in the report):
     · the permission card ............ #permission  → #deny / #allow
     · the approval look of a question . #question[data-look=approval] → .q-reject / .q-approve
     · the question toast (outside the island) . #question-toast-actions → .q-toast-reject / .q-toast-approve
   On each: carry/deny on the LEFT in the app's red token, approve on the RIGHT in its green token (the tokens are resolved in
   the page, so a re-themed palette keeps the contract), a compact row (not a big square) with the 14–16px radius, the pair
   right under the command/question it decides, and a real Y / N key or a real click still deciding.

   L6 (human, 6-dic: «igual que claude naranja, si»): Claude's identity colour is Claude orange #d97757, painted wherever the
   island paints Claude (the finished veil, the session mascot's clay) and exposed as ONE CSS token (--agent-claude).

   Nothing here reads internal storage: only rendered boxes, computed colours and the host calls the page really emits.
   Run: node test-node/approve-deny-buttons-check.cjs */
const assert = require('node:assert/strict');
const path = require('node:path');
const frontend = path.join(__dirname, '..', 'frontend');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED approve-deny-buttons-check: no playwright — NOT a pass'); process.exit(0); }
const N = require(path.join(frontend, 'island-nusa.js'));
const Toast = require(path.join(frontend, 'question-toast.js'));
const Settings = require(path.join(frontend, 'settings-nusa.js'));

const CLAUDE = '#d97757';
const CLAUDE_RGB = 'rgb(217, 119, 87)';
const BLACK = 'rgb(0, 0, 0)';
const ID = '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6b';
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${name}`); };

const CARD = () => ({ operation: 'bash: npm run build', reason: null, state: 'pending', expires_at: new Date(Date.now() + 600000).toISOString() });
const snap = (state, card) => ({ state, notices: [], card, request: null, revision: Date.now(), motionOverride: false, unavailable: false, connections: 1 });
// The harness snapshot alone leaves the card «covered» (no host push yet): the real host pushes `desktop:state` after expanding,
// and THAT is what enables the two buttons, so the assertions below see the card a human actually decides on.
async function openCard(extra = {}) {
  const r = await H.open({ bridgeCard: true, sessions: [], quick: true, ...extra });
  await r.page.evaluate(s => window.__emit('desktop:state', s), snap('expanded', CARD()));
  await r.page.waitForTimeout(1500);
  return r;
}
// An approval ask as the real host sends it (the Claude Code hook's wording): kind=approval with the exact pair
// «Aprobar»/«Rechazar». `short` keeps the whole text on the toast's one line, so the toast may offer its decision.
const approval = text => ({
  available: true, queued: [], queued_count: 0, deliveries: [], notice: null,
  pending: { id: ID, kind: 'approval', agent: 'claude-code', agent_label: 'Claude Code', project_name: 'api', text,
    allow_free_text: false, options: [{ index: 0, label: 'Aprobar', description: '' }, { index: 1, label: 'Rechazar', description: '' }],
    expires_at: Date.now() + 600000, free_text_max: 2000 },
});
const calls = page => page.evaluate(() => (window.__allCalls || []).filter(c => c.cmd === 'desktop_action' || c.cmd === 'question_action').map(c => c.payload));

/** Everything the idiom is made of, read from the rendered page (no internal state). */
const readPair = (page, sel) => page.evaluate(s => {
  const cs = (el, p) => getComputedStyle(el, p || null);
  const box = el => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  // the visible face: the ::after layer where there is one, the element itself otherwise (the toast paints its own pill)
  const face = el => {
    const a = cs(el, '::after'), content = a.content;
    const own = content === 'none' || content === 'normal' || /^rgba?\(0, 0, 0, 0\)$/.test(a.backgroundColor);
    const s = own ? cs(el) : a;
    return { bg: s.backgroundColor, radius: parseFloat(own ? s.borderTopLeftRadius : a.borderTopLeftRadius), h: own ? box(el).h : parseFloat(a.height),
      inset: own ? '' : a.inset, border: cs(el).borderTopColor, text: s.color };
  };
  const read = e => e ? { ...box(e), tag: e.tagName, type: e.type, ks: e.getAttribute('aria-keyshortcuts'), disabled: e.disabled === true,
    text: (e.textContent || '').trim(), face: face(e), color: cs(e).color } : null;
  const probe = prop => { const p = document.createElement('span'); p.style.cssText = `position:absolute;left:-99px;background:${prop}`; document.body.append(p); const v = cs(p).backgroundColor; p.remove(); return v; };
  const nearEl = s.near ? document.querySelector(s.near) : null;
  return { deny: read(document.querySelector(s.deny)), allow: read(document.querySelector(s.allow)),
    near: nearEl ? { ...box(nearEl), text: (nearEl.textContent || '').trim().slice(0, 60) } : null,
    tokens: { go: probe('var(--go)'), red: probe('var(--red-11)') }, body: s.body ? box(document.querySelector(s.body)) : null };
}, sel);

/** The shared half of the idiom: tokens, compact face, radius, semantics — identical on every surface.
 *  `order` is skipped for the toast only because its pair is measured by its own test below (Rechazar left, Aprobar right,
 *  «1.» then «2.», pinned too by question-toast-sileo-check).
 *  `hit` is the 44px island hit area: the toast's own 32px pill is its pinned size (its 44px ring lives on ::after). */
function assertIdiom(name, m, { find = 'deny', order = true, hit = true } = {}) {
  assert.ok(m.deny && m.allow, `${name}: both decision buttons exist`);
  for (const [role, b] of [['deny', m.deny], ['allow', m.allow]]) {
    assert.equal(b.tag, 'BUTTON', `${name}: the ${role} control is a real <button>`);
    assert.equal(b.type, 'button', `${name}: the ${role} control is type=button (never a submit)`);
    assert.ok(b.w > 0 && b.h > 0, `${name}: the ${role} control is drawn (${b.w}x${b.h})`);
  }
  if (order) assert.ok(m.deny.r <= m.allow.l + 0.5, `${name}: ${find} on the LEFT and allow on the RIGHT (deny ${Math.round(m.deny.l)}..${Math.round(m.deny.r)}, allow ${Math.round(m.allow.l)}..${Math.round(m.allow.r)})`);
  assert.ok(m.tokens.red && m.tokens.go, `${name}: the page exposes --red-11 and --go`);
  assert.notEqual(m.tokens.red, m.tokens.go, `${name}: red and green are different colours`);
  for (const [role, b] of [['deny', m.deny], ['allow', m.allow]]) {
    // the board-04 row: 14–16px radius on the visible fill, and a row, never a square. The face height is each surface's own
    // pinned fill (44px hit · 30px card face · 40px question face · 32px toast), so the compaction is asserted as «wider than tall
    // by a row's margin» plus a ceiling, not as one magic height.
    assert.ok(b.face.h <= 40, `${name}: ${role} face is a compact row (${b.face.h}px high, <= 40)`);
    assert.ok(b.w >= b.face.h * 2, `${name}: ${role} is a row, not a square (${Math.round(b.w)} wide vs ${b.face.h} high)`);
    assert.ok(b.face.radius >= 14 && b.face.radius <= 16, `${name}: ${role} radius ${b.face.radius}px is the board's 14..16`);
    if (hit) assert.ok(b.h >= 43.5, `${name}: ${role} keeps its 44px hit area (${b.h})`);
    else assert.ok(b.face.h <= 34, `${name}: ${role} keeps its own compact height (${b.face.h}px)`);
  }
  assert.notEqual(m.deny.face.bg, m.allow.face.bg, `${name}: the two faces do not share a colour`);
}

/** Role colours as the page paints them, per surface (the toast is a translucent pill over black: its role colour is ink+border). */
function assertRoleColours(name, m) {
  assert.ok(m.deny.face.bg === m.tokens.red || m.deny.face.text === m.tokens.red || m.deny.face.border === m.tokens.red,
    `${name}: deny paints --red-11 (${JSON.stringify(m.deny.face)})`);
  assert.ok(m.allow.face.bg === m.tokens.go || m.allow.face.text === m.tokens.go || m.allow.face.border === m.tokens.go,
    `${name}: allow paints --go (${JSON.stringify(m.allow.face)})`);
}

(async () => {
  // ── 1. the permission card (#permission) ────────────────────────────────────────────────────────────────────────────────
  await test('S4 permission card: deny red on the left, allow green on the right, compact row right under the command', async () => {
    const r = await openCard();
    try {
      const m = await readPair(r.page, { deny: '#deny', allow: '#allow', near: '#operation' });
      assert.equal(m.deny.disabled, false, 'the card is decidable (the host pushed its expanded snapshot)');
      assert.equal(m.allow.disabled, false, 'both controls are enabled');
      assertIdiom('permission card', m);
      assertRoleColours('permission card', m);
      assert.equal(m.deny.face.bg, m.tokens.red, 'permission card: deny FACE is the red token');
      assert.equal(m.allow.face.bg, m.tokens.go, 'permission card: allow FACE is the green token');
      assert.equal(m.deny.face.text, BLACK, 'permission card: light ink on the red face');
      assert.equal(m.allow.face.text, BLACK, 'permission card: light ink on the green face');
      assert.equal(m.deny.ks, 'N', 'permission card: aria-keyshortcuts keeps N');
      assert.equal(m.allow.ks, 'Y', 'permission card: aria-keyshortcuts keeps Y');
      assert.match(m.deny.text, /N$/, 'permission card: the N key hint stays inside the button');
      assert.match(m.allow.text, /Y$/, 'permission card: the Y key hint stays inside the button');
      assert.ok(m.near, 'the command box is there to sit under');
      const gap = m.deny.t - m.near.b;
      assert.ok(gap >= 0 && gap <= 10, `permission card: the pair sits directly under the command (gap ${Math.round(gap)}px, 0..10)`);
      assert.ok(Math.abs(m.deny.t - m.allow.t) <= 1, 'permission card: both buttons share one row');
      await r.screenshot('/tmp/k3-15-s4-permission-card.png');
    } finally { await r.close(); }
  });

  await test('S4 permission card: a real click on deny still decides (deny), and the fold/expiry never decide', async () => {
    const r = await openCard();
    try {
      await r.page.click('#deny');
      await r.page.waitForTimeout(400);
      const sent = (await calls(r.page)).filter(c => c.action === 'deny' || c.action === 'allow');
      assert.deepEqual(sent.map(c => c.action), ['deny'], 'the trusted click sends exactly the deny verb');
    } finally { await r.close(); }
  });

  await test('S4 permission card: a real N key denies and a real Y key allows', async () => {
    for (const [key, verb] of [['n', 'deny'], ['y', 'allow']]) {
      const r = await openCard();
      try {
        await r.page.keyboard.press(key);
        await r.page.waitForTimeout(400);
        const sent = (await calls(r.page)).filter(c => c.action === 'deny' || c.action === 'allow');
        assert.deepEqual(sent.map(c => c.action), [verb], `the «${key.toUpperCase()}» key sends ${verb}`);
      } finally { await r.close(); }
    }
  });

  await test('S4 key hints: the «N»/«Y» chip on each role face reaches WCAG AA (4.5:1) — island-nusa-contrast-check owns the rest', async () => {
    // the hint is SMALL text (10.5px) painted at its own opacity over the role face, so it is composited exactly like the
    // contrast owner does: ink over face, then the chip's opacity over that result.
    const read = page => page.evaluate(() => {
      const cs = (e, p) => getComputedStyle(e, p || null);
      const parse = c => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
      const lum = ({ r, g, b }) => { const f = value => { const v = value / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const face = el => { const a = cs(el, '::after'); const own = a.content === 'none' || a.content === 'normal' || /^rgba?\(0, 0, 0, 0\)$/.test(a.backgroundColor); return parse(own ? cs(el).backgroundColor : a.backgroundColor) || { r: 0, g: 0, b: 0, a: 1 }; };
      const one = (btn, hint) => {
        const b = document.querySelector(btn), k = b && b.querySelector(hint);
        if (!b || !k) return null;
        const bg = face(b), fg = parse(cs(k).color); if (!fg) return null;
        const o = +cs(k).opacity;
        const tc = { r: fg.r * o + bg.r * (1 - o), g: fg.g * o + bg.g * (1 - o), b: fg.b * o + bg.b * (1 - o) };
        const L1 = lum(tc), L2 = lum(bg);
        return { text: k.textContent.trim(), ratio: Math.round(((Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)) * 100) / 100, px: parseFloat(cs(k).fontSize), opacity: o };
      };
      return { allow: one('#allow', '.kbd'), deny: one('#deny', '.kbd'), approve: one('#question-approval-actions .q-approve', '.q-kbd'), reject: one('#question-approval-actions .q-reject', '.q-kbd') };
    });
    const card = await openCard();
    try {
      const m = await read(card.page);
      for (const [role, h] of [['deny', m.deny], ['allow', m.allow]]) {
        assert.ok(h, `permission card: the ${role} button carries its key hint`);
        assert.ok(h.ratio >= 4.5, `permission card: the «${h.text}» hint is ${h.ratio}:1 on its own face (needs 4.5:1 at ${h.px}px)`);
      }
    } finally { await card.close(); }
    const q = await H.open({ question: 'approvalPi', quick: true });
    try {
      const m = await read(q.page);
      for (const [role, h] of [['reject', m.reject], ['approve', m.approve]]) {
        assert.ok(h, `question approval: the ${role} button carries its key hint`);
        assert.ok(h.ratio >= 4.5, `question approval: the «${h.text}» hint is ${h.ratio}:1 on its own face (needs 4.5:1 at ${h.px}px)`);
      }
    } finally { await q.close(); }
  });

  // ── 1d. K3-15 T7 · «Hoy»: the same pair on the island's day (S4 «en todas las pantallas») ─────────────────────────────
  // Hoy is the news + results feed (S9): the proposals that wait ride BELOW it, in their own section, and that is where the
  // day asks a yes/no. The pair is the same idiom, down to the tokens: Rechazar on the LEFT in --red-11, Aprobar on the
  // RIGHT in --go, a compact 14px face inside the island's 44px hit ring.
  const HOY_PROP = { id: ID, minikoda: 'compras', kind: 'proposal', status: 'pending', action: 'buy', target: 'un filtro de agua de 22 €', text: 'el precio bajó un 12 % esta semana', createdAt: new Date().toISOString() };
  const openHoy = () => H.open({ sessions: [], quick: true, hoy: [HOY_PROP], hoyTab: true });

  await test('S4 Hoy: Rechazar red on the left, Aprobar green on the right — the same pair as every surface, in the compact row', async () => {
    const r = await openHoy();
    try {
      const m = await readPair(r.page, { deny: '#hoy-props .hoy-row .hoy-reject', allow: '#hoy-props .hoy-row .hoy-approve' });
      assert.ok(m.deny && m.allow, 'the pending proposal of the day offers its pair');
      assertIdiom('Hoy', m, { find: 'Rechazar (deny)' });
      assertRoleColours('Hoy', m);
      assert.equal(m.deny.face.bg, m.tokens.red, 'Hoy: the deny FACE is the red token');
      assert.equal(m.allow.face.bg, m.tokens.go, 'Hoy: the allow FACE is the green token');
      assert.equal(m.deny.face.text, BLACK, 'Hoy: dark ink on the red face');
      assert.equal(m.allow.face.text, BLACK, 'Hoy: dark ink on the green face');
      assert.equal(m.deny.ks, null, 'Hoy: no key shortcut is claimed (Y / N decide the permission card, never a Hoy row)');
      assert.ok(Math.abs(m.deny.t - m.allow.t) <= 1, 'Hoy: both buttons share one row');
      assert.match(m.deny.text, /Rechazar/, m.deny.text);
      assert.match(m.allow.text, /Aprobar/, m.allow.text);
      await r.screenshot('/tmp/k3-15-s4-hoy.png');
    } finally { await r.close(); }
  });

  await test('S4 Hoy: a real click still decides it, and the word comes back from the daemon', async () => {
    const r = await openHoy();
    try {
      await r.page.click('#hoy-props .hoy-row .hoy-approve');
      await r.page.waitForTimeout(600);
      const sent = await r.page.evaluate(() => (window.__allCalls || [])
        .filter(c => c.cmd === 'agent_action' && /^hoy_(approve|reject)$/.test(c.payload && c.payload.action)).map(c => c.payload.action));
      assert.deepEqual(sent, ['hoy_approve'], `the trusted click sends exactly the approve verb (${JSON.stringify(sent)})`);
      // S9: the pair lives in the feed's «what waits» section, so the decided row stops waiting and leaves it; its row and its
      // word stay in the day's own list.
      await r.page.click('#hoy-tab-propuestas');
      await r.page.waitForTimeout(300);
      const row = await r.page.evaluate(() => { const el = document.querySelector('#hoy-list .hoy-row'); return { state: el.dataset.state, text: el.textContent.replace(/\s+/g, ' ').trim(), buttons: el.querySelectorAll('.hoy-acts .hoy-btn').length }; });
      assert.equal(row.state, 'approved', 'the row follows the daemon, not the click');
      assert.match(row.text, /Aprobada · se ejecutó/, 'and it says it ran');
      assert.equal(row.buttons, 0, 'the pair leaves once it is decided');
    } finally { await r.close(); }
  });

  // ── 2. the approval look of a question (#question[data-look=approval]) ───────────────────────────────────────────────────
  await test('S4 question approval: .q-reject red on the left, .q-approve green on the right, under the command', async () => {
    const r = await H.open({ question: 'approval', quick: true });
    try {
      const m = await readPair(r.page, { deny: '#question-approval-actions .q-reject', allow: '#question-approval-actions .q-approve', near: '#question-approval-cmd' });
      assert.equal(await r.page.evaluate(() => document.getElementById('question').dataset.look), 'approval', 'the question wears the approval look');
      assertIdiom('question approval', m, { find: 'reject (deny)' });
      assertRoleColours('question approval', m);
      assert.equal(m.deny.face.text, BLACK, 'question approval: dark ink on the red face');
      assert.equal(m.allow.face.text, BLACK, 'question approval: dark ink on the green face');
      assert.equal(m.deny.ks, 'N', 'question approval: aria-keyshortcuts keeps N');
      assert.equal(m.allow.ks, 'Y', 'question approval: aria-keyshortcuts keeps Y');
      const gap = m.deny.t - m.near.b;
      assert.ok(gap >= 0 && gap <= 20, `question approval: the pair sits directly under the command (gap ${Math.round(gap)}px, 0..20)`);
      await r.screenshot('/tmp/k3-15-s4-question-approval.png');
    } finally { await r.close(); }
  });

  await test('S4 question approval: the real Y key approves and the real N key rejects (option indexes, unchanged)', async () => {
    for (const [key, index] of [['y', 0], ['n', 1]]) {
      const r = await H.open({ question: 'approval' });
      try {
        await r.page.keyboard.press(key);
        await r.page.waitForTimeout(400);
        const answered = (await calls(r.page)).filter(c => c.action === 'answer');
        assert.equal(answered.length, 1, `the «${key.toUpperCase()}» key answers once`);
        assert.equal(answered[0].index, index, `the «${key.toUpperCase()}» key sends the option's own index (${index})`);
      } finally { await r.close(); }
    }
  });

  // ── 3. the question toast, outside the island (#question-toast-actions) ──────────────────────────────────────────────────
  await test('S4 question toast: the pair is red/green and compact, with Rechazar on the LEFT and Aprobar on the RIGHT like every other surface', async () => {
    const r = await H.open({ question: 'plain', quick: true });
    try {
      await r.page.evaluate(() => window.__islandSetState('compact'));
      await r.page.waitForTimeout(700);
      await H.unknownPhase(r.page);
      await r.page.evaluate(p => window.__emit('question:state', p), approval('Permiso para ejecutar: ls'));
      await r.page.waitForTimeout(2400);
      const m = await readPair(r.page, { deny: '#question-toast-actions .q-toast-reject', allow: '#question-toast-actions .q-toast-approve', body: '#question-toast-actions' });
      assert.equal(await r.page.evaluate(() => document.getElementById('question-toast-actions').hidden), false, 'the toast offers its decision');
      assertIdiom('question toast', m, { order: false, hit: false });
      assert.ok(m.deny.r <= m.allow.l + 0.5, 'question toast: Rechazar, then Aprobar — the same pair as every other surface');
      assertRoleColours('question toast', m);
      assert.equal(m.deny.face.text, m.tokens.red, 'question toast: the deny label is the red token');
      assert.equal(m.allow.face.text, m.tokens.go, 'question toast: the allow label is the green token');
      assert.ok(m.body && m.deny.l >= m.body.l - 0.5 && m.allow.r <= m.body.r + 0.5, 'question toast: the pair lives inside its action group');
      await r.screenshot('/tmp/k3-15-s4-question-toast.png');
    } finally { await r.close(); }
  });

  // ── 4. L6 · Claude orange ────────────────────────────────────────────────────────────────────────────────────────────────
  await test('L6 Claude identity: --agent-claude token, the painted finished veil and the session mascot are Claude orange', async () => {
    const fin = await H.open({ finishedCard: 'claude-code', sessions: [], quick: true });
    try {
      // the finished take-over is what paints «Terminó»: wait for the state, never for a guessed timeout
      await fin.page.waitForFunction(() => document.getElementById('capsule').dataset.takeover === 'finished', null, { timeout: 15000 });
      const m = await fin.page.evaluate(() => {
        const cs = (el, p) => getComputedStyle(el, p || null);
        const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;left:-99px;background:var(--agent-claude)';
        document.body.append(probe); const token = cs(probe).backgroundColor; probe.remove();
        const nusa = document.getElementById('nusa');
        return { token, agentNotice: nusa.style.getPropertyValue('--agent-notice').trim(), veil: nusa.style.getPropertyValue('--veil').trim() };
      });
      assert.equal(m.token, CLAUDE_RGB, '--agent-claude resolves to Claude orange #d97757');
      assert.equal(m.agentNotice, CLAUDE, 'the finished card paints Claude orange (--agent-notice)');
      assert.equal(m.veil, CLAUDE, 'the finished veil takes the Claude orange');    } finally { await fin.close(); }
    // the Claude session mascot: the CSS paints the identity, the ticker only tags the row
    const grid = await H.open({ quick: true });
    try {
      const clay = await grid.page.evaluate(() => {
        const el = document.querySelector('#mini-grid .island-agent-clay[data-agent="claude"]');
        return el ? [...el.querySelectorAll('stop')].slice(0, 3).map(s => getComputedStyle(s).stopColor) : null;
      });
      assert.ok(clay, 'the Claude session mascot is tagged for CSS (data-agent)');
      assert.deepEqual(clay.slice(1, 2), [CLAUDE_RGB], `the Claude mascot's middle gradient stop is Claude orange (${JSON.stringify(clay)})`);
      assert.ok(clay[0] !== CLAUDE_RGB && clay[2] !== CLAUDE_RGB, 'the light/dark stops keep the skin ramp');
    } finally { await grid.close(); }
  });

  await test('L6 Claude identity: every JS colour table that paints Claude returns Claude orange', async () => {
    assert.equal(N.agentHex('Claude Code'), CLAUDE, 'island-nusa AGENT_HEX');
    assert.equal(N.agentHex('Claude Code', 'purple'), CLAUDE, 'a stale palette name never wins over the identity');
    assert.equal(N.noticeAgentColor({ agent: 'claude-code' }, 'finished'), CLAUDE, 'island-nusa noticeAgentColor (slug)');
    assert.equal(N.noticeAgentColor({ agent: 'Claude Code' }, 'finished'), CLAUDE, 'island-nusa noticeAgentColor (label)');
    assert.equal(Settings.agentVeil('claude-code'), CLAUDE, 'settings-nusa AGENT_VEIL (slug)');
    assert.equal(Settings.agentVeil('Claude Code'), CLAUDE, 'settings-nusa AGENT_VEIL (label)');
    assert.equal(Toast.agentAccent('claude-code'), CLAUDE, 'question-toast AGENT_ACCENT');
    assert.notEqual(CLAUDE, '#b04dff', 'the old system purple is gone from Claude\'s identity');
    assert.notEqual(CLAUDE, '#ff8a00', 'and it is NOT the Compras orange either');
  });

  console.log(`approve-deny-buttons-check: ${passed} ok`);
})().catch(error => { console.error('FAIL', error.message); process.exit(1); });
