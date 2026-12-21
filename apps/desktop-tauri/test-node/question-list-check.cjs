'use strict';
/* K3-15 T3b · S5 (human, 6-dic, verbatim: «las preguntas que sea en formato lista con todo el texto de la pregunta que este en
   cualquier CLI», «Esto esta terrible que sea en lista», «Me gustaria que tenga sus iconos de acorde al CLI», «añade el boton de ir
   al terminal para verlo en el terminal») and the order half of S4 («como he dicho antes de como tienen que ser entre permitir y
   denegar en todas las pantallas»).
   Drives the PUBLIC UI in real Chromium through island-geometry-harness.cjs: the five families the card answers (single, multi,
   steps, confirm, free text), the CLI mark of the asker, the «Otra» row, a real digit key, the trusted «Ver en la terminal» click
   (the finished card's own host call) and the toast's Rechazar-left / Aprobar-right pair.
   Run: node test-node/question-list-check.cjs */
const assert = require('node:assert/strict');
const path = require('node:path');
const frontend = path.join(__dirname, '..', 'frontend');
const H = require('./island-geometry-harness.cjs');
const HEADER = require(path.join(frontend, 'island-header.js'));
if (!H.findPlaywright()) { console.log('SKIPPED question-list-check: no Playwright — NOT a pass'); process.exit(0); }

let passed = 0, failed = 0;
const atest = async (name, fn) => { try { await fn(); passed += 1; console.log('PASS ' + name); } catch (e) { failed += 1; console.error('FAIL ' + name + ': ' + e.message); } };

// ---- the five families, as the host pushes them ---------------------------------------------------------------
const ID = '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6b'; // the host's own id grammar; each pushed head gets its own, so the card really swaps
const uid = n => `0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f${String(n).padStart(4, '0')}`; // a well-formed host id per head
const LONG = '¿Qué editor preferís para este repositorio? El que uses todos los días, con tus atajos y tu configuración, y el que le '
  + 'vayas a recomendar a quien entre nuevo al equipo la semana próxima, aunque hoy todavía no tenga nada instalado en su máquina. Fin.';
const opt = (index, label, description = '') => ({ index, label, description });
const snap = (pending, extra = {}) => ({ available: true, queued: [], queued_count: 0, deliveries: [], notice: null, pending, ...extra });
const ask = (over = {}) => snap({ id: over.id || ID, kind: 'question', agent: 'pi', agent_label: 'Pi', project_name: 'api', text: '¿Qué editor preferís?',
  allow_free_text: false, options: [opt(0, 'vim'), opt(1, 'emacs'), opt(2, 'vscode')], expires_at: Date.now() + 600000, free_text_max: 2000, ...over });
const FAMILIES = {
  single: ask({ id: uid(1), text: LONG, allow_free_text: true, options: [opt(0, 'vim', 'modal, ya lo usás en el servidor'), opt(1, 'emacs', 'extensible, más pesado'), opt(2, 'vscode')] }),
  multi: ask({ id: uid(2), text: '¿Qué querés instalar?', multi_select: true, allow_free_text: true, options: [opt(0, 'eslint', 'linter'), opt(1, 'prettier', 'formato'), opt(2, 'vitest', 'pruebas')] }),
  steps: ask({ id: uid(3), text: 'Configurar', allow_free_text: false, options: [], form: [
    { header: 'Editor', text: '¿Cuál es tu editor favorito?', options: [opt(0, 'vim'), opt(1, 'emacs'), opt(2, 'vscode')], multi_select: false, allow_free_text: false },
    { header: 'Extras', text: '¿Qué extras?', options: [opt(0, 'eslint'), opt(1, 'prettier')], multi_select: true, allow_free_text: true }] }),
  confirm: ask({ id: uid(4), kind: 'approval', agent: 'claude-code', agent_label: 'Claude Code', text: '¿Me das permiso para ejecutar: rm -rf build/ && npm run build?',
    allow_free_text: false, options: [opt(0, 'Aprobar'), opt(1, 'Rechazar')] }),
  freetext: ask({ id: uid(5), text: '¿Cómo lo nombramos?', allow_free_text: true, options: [] }),
};

const read = r => r.page.evaluate(() => {
  const q = document.getElementById('question'), body = document.getElementById('question-body');
  const cli = document.getElementById('question-cli'), term = document.getElementById('question-terminal'), free = document.getElementById('question-freeform');
  const isl = document.getElementById('island').getBoundingClientRect(), cs = e => getComputedStyle(e);
  const glyph = cli.querySelector('path');
  const box = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) }; };
  return {
    shown: cs(q).visibility !== 'hidden' && +cs(q).opacity > 0,
    card: { overflow: cs(q).overflowY, scroll: q.scrollHeight, client: q.clientHeight },
    body: { text: body.textContent, overflow: cs(body).overflowY, scroll: body.scrollHeight, client: body.clientHeight, ellipsis: cs(body).textOverflow, wrap: cs(body).overflowWrap },
    rows: [...document.querySelectorAll('#question-options .q-option')].filter(e => e.getBoundingClientRect().height > 0).map(e => ({
      kind: e.dataset.kind, number: e.dataset.number, selected: e.dataset.selected, role: e.getAttribute('role'), checked: e.getAttribute('aria-checked'),
      key: (e.querySelector('.q-key') || {}).textContent || '', label: (e.querySelector('.q-label') || {}).textContent || '',
      desc: e.querySelector('.q-desc') ? e.querySelector('.q-desc').textContent : null,
      mark: !!e.querySelector('.q-box') ? 'box' : !!e.querySelector('.q-dot') ? 'dot' : null, box: box(e),
    })),
    asker: document.getElementById('question-asker-name').textContent,
    cli: { hidden: cli.hidden || !cli.getBoundingClientRect().width, agent: cli.dataset.agent || null, d: glyph ? glyph.getAttribute('d') : null, color: cs(cli).color, w: Math.round(cli.getBoundingClientRect().width), h: Math.round(cli.getBoundingClientRect().height), display: cs(cli).display, svg: !!cli.querySelector('svg'), children: cli.children.length },
    term: { hidden: term.hidden || !term.getBoundingClientRect().width, label: term.textContent.trim(), ...box(term) },
    freeOpen: !free.hidden, nav: !document.getElementById('question-nav').hidden,
    step: document.getElementById('question-step-header').textContent,
    approval: { on: !document.getElementById('question-approval').hidden,
      btns: [...document.querySelectorAll('#question-approval-actions button')].map(b => ({ cls: b.className, l: Math.round(b.getBoundingClientRect().left), name: b.querySelector('.q-label').textContent })) },
    island: { l: Math.round(isl.left), r: Math.round(isl.right) },
  };
});
const feed = async (r, snapshot, wait = 700) => { await r.page.evaluate(s => window.__emit('question:state', s), snapshot); await r.page.waitForTimeout(wait); };
const calls = r => r.page.evaluate(() => (window.__allCalls || []).map(c => ({ cmd: c.cmd, payload: c.payload })));

(async () => {
  // ---- 1. the five families on the island card --------------------------------------------------------------------------------
  const r = await H.open({ question: 'plain', windowCap: 580 });
  try {
    await atest('S5 single: the FULL question text stays readable (wraps anywhere, scrolls inside the pinned card, never ellipsised)', async () => {
      await feed(r, FAMILIES.single);
      const m = await read(r);
      assert.equal(m.shown, true, 'the card is on screen');
      assert.equal(m.body.text, FAMILIES.single.pending.text, 'every character of the question is in the card');
      assert.match(m.body.text, /Fin\.$/, 'the last word of a long question is really there');
      assert.equal(m.body.wrap, 'anywhere', 'it wraps anywhere instead of cutting');
      assert.notEqual(m.body.ellipsis, 'ellipsis', 'never an ellipsis');
      assert.notEqual(m.body.overflow, 'hidden', 'the long question text wraps in full (T13/S9), not inside a 3-line scroll box');
      assert.ok(m.body.scroll <= m.body.client + 1, `the whole text is laid out: ${JSON.stringify(m.body)}`);
      // past the canvas the card itself scrolls as a whole, never clipped silently
      assert.ok(m.card.scroll <= m.card.client + 1 || /auto|scroll/.test(m.card.overflow), `a card taller than the canvas scrolls as a whole: ${JSON.stringify(m.card)}`);
    });
    await atest('S5 single: one row per option — number tile, bold label and its description — plus «Otra» last', async () => {
      const m = await read(r);
      assert.deepEqual(m.rows.map(x => [x.number, x.key, x.label, x.desc]), [
        ['1', '1', 'vim', 'modal, ya lo usás en el servidor'], ['2', '2', 'emacs', 'extensible, más pesado'], ['3', '3', 'vscode', null], ['4', '4', 'Otra', null]]);
      assert.deepEqual(m.rows.map(x => x.kind), ['option', 'option', 'option', 'other'], '«Otra» is the LAST row');
      assert.deepEqual(m.rows.filter(x => x.role).map(x => x.role), [], 'a plain question answers on click: no pick control');
      for (const row of m.rows) assert.ok(row.box.w > 300, `a full-width row (${row.box.w})`);
      assert.ok(m.rows.every((row, i) => i === 0 || row.box.l >= m.rows[i - 1].box.l - 0.5), 'rows stack in reading order');
    });
    await atest('S5 multi: a real checkbox row that toggles (click and the digit key)', async () => {
      await feed(r, FAMILIES.multi);
      let m = await read(r);
      assert.deepEqual(m.rows.map(x => [x.role, x.mark, x.label]), [
        ['checkbox', 'box', 'eslint'], ['checkbox', 'box', 'prettier'], ['checkbox', 'box', 'vitest'], ['checkbox', 'box', 'Otra']]);
      assert.deepEqual(m.rows.map(x => x.checked), ['false', 'false', 'false', 'false'], 'nothing is preselected');
      await r.page.click('.q-option[data-number="1"]');
      m = await read(r);
      assert.deepEqual([m.rows[0].checked, m.rows[0].selected], ['true', 'true'], 'a trusted click checks row 1');
      await r.page.keyboard.press('2');
      m = await read(r);
      assert.deepEqual(m.rows.map(x => x.checked), ['true', 'true', 'false', 'false'], 'the digit key toggles row 2');
    });
    await atest('S5 steps: one question per step, its rows are radios with a mark, and the nav is the wizard', async () => {
      await feed(r, FAMILIES.steps);
      const m = await read(r);
      assert.match(m.step, /1 de 2/, 'the step header names the step');
      assert.equal(m.nav, true, 'Atrás / Siguiente are there');
      assert.deepEqual(m.rows.map(x => [x.role, x.mark, x.label]), [['radio', 'dot', 'vim'], ['radio', 'dot', 'emacs'], ['radio', 'dot', 'vscode']]);
      assert.equal(m.rows.some(x => x.kind === 'other'), false, 'no «Otra» row on a step that takes no free text');
    });
    await atest('S5 confirm: the permission look keeps T3a (Rechazar left, Aprobar right)', async () => {
      await feed(r, FAMILIES.confirm);
      const m = await read(r);
      assert.equal(m.approval.on, true, 'the approval look, not the numbered list');
      assert.deepEqual(m.approval.btns.map(b => b.name), ['Rechazar', 'Aprobar']);
      assert.ok(m.approval.btns[0].l < m.approval.btns[1].l, 'Rechazar sits LEFT of Aprobar');
    });
    await atest('S5 free text: only the «Otra» row, and its field opens and answers', async () => {
      await feed(r, FAMILIES.freetext);
      let m = await read(r);
      assert.deepEqual(m.rows.map(x => x.label), ['Otra'], 'a question with no options is the free-text row alone');
      assert.equal(m.freeOpen, false, 'the field waits for the row (opening it is the human\'s gesture)');
      await r.page.click('.q-other');
      await r.page.waitForTimeout(200);
      m = await read(r);
      assert.equal(m.freeOpen, true, 'the «Otra» row reveals its field');
      const field = await r.page.evaluate(() => { const f = document.getElementById('question-text'); const s = getComputedStyle(f); return { tag: f.tagName, placeholder: f.placeholder, size: parseFloat(s.fontSize), h: Math.round(f.getBoundingClientRect().height) }; });
      assert.equal(field.tag, 'TEXTAREA', 'the row reveals a real text field');
      assert.ok(field.h >= 40, `and it is a real target (${field.h})`);
      await r.page.fill('#question-text', 'nombre-de-prueba');
      assert.equal(await r.page.inputValue('#question-text'), 'nombre-de-prueba', 'what the human types stays in the field');
    });
    await atest('S5 CLI icon: Claude / Codex / Pi draw their own mark; an unknown agent draws none', async () => {
      for (const [agent, name, colour] of [['claude-code', 'cliClaude', 'rgb(217, 119, 87)'], ['codex', 'cliCodex', 'rgb(244, 114, 182)'], ['pi', 'cliPi', 'rgb(45, 255, 172)']]) {
        await feed(r, ask({ agent, agent_label: name }), 400);
        const m = await read(r);
        assert.equal(m.cli.hidden, false, `${agent}: its CLI mark is shown`);
        assert.equal(m.cli.d, HEADER.CLI_PATHS[name], `${agent}: the glyph is the registry's own`);
        assert.equal(m.cli.color, colour, `${agent}: painted in the asker's identity colour`);
        assert.equal(m.asker.startsWith({ 'claude-code': 'Claude Code', codex: 'Codex', pi: 'Pi' }[agent]), true, `${agent}: its name is beside the mark`);
      }
      for (const agent of ['opencode', 'gemini', 'nope']) {
        await feed(r, ask({ agent, agent_label: agent }), 400);
        const m = await read(r);
        assert.equal(m.cli.hidden, true, `${agent}: no CLI mark (never a broken or generic glyph)`);
      }
    });
    await atest('S5 CLI icon: an unknown agent after a known one leaves NO stale mark (empty slot, not displayed)', async () => {
      await feed(r, ask({ agent: 'claude-code', agent_label: 'Claude Code' }), 400);
      let m = await read(r);
      assert.equal(m.cli.svg, true, 'Claude\'s mark is painted first');
      await feed(r, ask({ agent: 'nope', agent_label: 'nope' }), 400);
      m = await read(r);
      assert.equal(m.cli.svg, false, 'the previous asker\'s mark is not left beside the new one');
      assert.equal(m.cli.children, 0, 'the slot holds nothing at all');
      assert.equal(m.cli.agent, null, 'and remembers no agent');
      assert.equal(m.cli.display, 'none', 'the slot is not displayed');
      assert.equal(m.cli.w, 0, 'zero width');
      assert.equal(m.cli.h, 0, 'zero height');
      await feed(r, ask({ agent: 'codex', agent_label: 'Codex' }), 400);
      m = await read(r);
      assert.equal(m.cli.svg, true, 'a known asker paints its mark again');
      assert.equal(m.cli.d, HEADER.CLI_PATHS.cliCodex, 'and it is the Codex glyph');
      assert.equal(m.cli.color, 'rgb(244, 114, 182)', 'in Codex pink');
    });
    await atest('S5 a real digit key answers the rendered row it names', async () => {
      await feed(r, FAMILIES.single);
      await r.page.waitForTimeout(600); // past the head-change guard
      await r.page.keyboard.press('2');
      await r.page.waitForTimeout(300);
      const answers = (await calls(r)).filter(c => c.cmd === 'question_action' && c.payload && c.payload.action === 'answer');
      assert.deepEqual(answers.at(-1).payload, { action: 'answer', id: uid(1), index: 1 }, `the digit names row 2: ${JSON.stringify(answers)}`);
    });
    await atest('S5 «Ver en la terminal»: a real click and a 40px target', async () => {
      await feed(r, FAMILIES.single);
      const m = await read(r);
      assert.equal(m.term.hidden, false, 'the button is on the question card');
      assert.equal(m.term.label, 'Ver en la terminal', 'and it says where it goes');
      assert.ok(m.term.w >= 40 && m.term.h >= 40, `a real target (${m.term.w}x${m.term.h})`);
      assert.ok(m.term.r <= m.island.r && m.term.l >= m.island.l, 'inside the island');
    });
  } finally { await r.close(); }

  // ---- 2. the host call: the finished card's own verb and payload shape, never a new capability --------------------------------
  const t = await H.open({ question: 'plain', windowCap: 580 });
  try {
    await atest('S5 «Ver en la terminal» sends focus_host with the host\'s own pending origin and the question id', async () => {
      await feed(t, ask({ agent: 'claude-code', agent_label: 'Claude Code' }));
      await t.page.click('#question-terminal');
      await t.page.waitForTimeout(200);
      const hosts = (await calls(t)).filter(c => c.cmd === 'focus_host');
      assert.deepEqual(hosts.map(c => c.payload), [{ target: 'terminal', origin: 'pending', id: ID }]);
    });
  } finally { await t.close(); }
  const f = await H.open({ question: null, finishedCard: 'pi' });
  try {
    await atest('S4/S5 the question button is the SAME host call the finished card sends (same verb, same payload shape)', async () => {
      await f.page.click('#notice-card-terminal');
      await f.page.waitForTimeout(200);
      const finishedCall = (await calls(f)).filter(c => c.cmd === 'focus_host');
      assert.equal(finishedCall.length, 1, 'the finished card sends one focus_host');
      assert.deepEqual(Object.keys(finishedCall[0].payload).sort(), ['id', 'origin', 'target'], 'target + origin + id');
      assert.equal(finishedCall[0].payload.target, 'terminal');
      assert.equal(finishedCall[0].payload.origin, 'notice', 'the finished card keeps its own closed origin');
      assert.match(finishedCall[0].payload.id, /^[0-9a-f-]{36}$/, 'a host id, never a process identity');
    });
  } finally { await f.close(); }

  // ---- 3. the toast: S5's mark, and S4's order on the pair ---------------------------------------------------------------------
  const s = await H.open({ question: 'plain', windowCap: 580 });
  try {
    await s.page.evaluate(() => window.__islandSetState('compact'));
    await s.page.waitForTimeout(700);
    await H.unknownPhase(s.page); // the one phase where the toast is the signal (isla-cualquier-lado L21)
    await s.page.evaluate(p => window.__emit('question:state', p), snap({ id: ID, kind: 'approval', agent: 'claude-code', agent_label: 'Claude Code',
      project_name: 'api', text: 'Bash: ls', allow_free_text: false, options: [opt(0, 'Aprobar'), opt(1, 'Rechazar')], expires_at: Date.now() + 600000 }));
    await s.page.waitForTimeout(2200);
    await atest('S4 the toast shows Rechazar (red) LEFT and Aprobar (green) RIGHT, ordinals in reading order', async () => {
      const m = await s.page.evaluate(() => {
        const toast = document.getElementById('question-toast'), acts = document.getElementById('question-toast-actions'), cs = e => getComputedStyle(e);
        const b = e => { const x = e.getBoundingClientRect(); return { l: Math.round(x.left), r: Math.round(x.right), h: Math.round(x.height) }; };
        const btn = cls => acts.querySelector(cls), ord = cls => acts.querySelector(cls);
        return { hidden: toast.hidden, expanded: toast.dataset.expanded,
          reject: { ...b(btn('.q-toast-reject')), name: btn('.q-toast-reject').textContent, colour: cs(btn('.q-toast-reject')).borderTopColor, left: cs(btn('.q-toast-reject')).left },
          approve: { ...b(btn('.q-toast-approve')), name: btn('.q-toast-approve').textContent, colour: cs(btn('.q-toast-approve')).borderTopColor, left: cs(btn('.q-toast-approve')).left },
          ordReject: ord('.q-toast-ord-reject').textContent, ordApprove: ord('.q-toast-ord-approve').textContent };
      });
      assert.equal(m.hidden, false, 'the toast is shown');
      assert.equal(m.expanded, 'true', 'and open');
      assert.deepEqual([m.reject.name, m.approve.name], ['Rechazar', 'Aprobar']);
      assert.ok(m.reject.r <= m.approve.l + 0.5, `Rechazar is LEFT of Aprobar (${JSON.stringify([m.reject, m.approve])})`);
      assert.equal(m.reject.colour, 'rgb(255, 92, 117)', 'the negative control is the app red');
      assert.equal(m.approve.colour, 'rgb(184, 255, 46)', 'and the positive one the app green');
      assert.deepEqual([m.ordReject, m.ordApprove], ['1.', '2.'], 'the decorative ordinals follow the reading order');
    });
    await atest('S5 the toast carries the asking CLI\'s own mark too', async () => {
      await s.page.evaluate(p => window.__emit('question:state', p), ask({ id: uid(7), agent: 'claude-code', agent_label: 'Claude Code', text: '¿Qué editor preferís?' }));
      await s.page.waitForTimeout(900);
      const m = await s.page.evaluate(() => { const c = document.querySelector('#question-toast .q-toast-cli'); return c && !c.hidden ? { d: c.querySelector('path').getAttribute('d'), colour: getComputedStyle(c).color } : null; });
      assert.ok(m, 'the CLI mark is painted on the pill');
      assert.equal(m.d, HEADER.CLI_PATHS.cliClaude, 'the registry glyph');
      assert.equal(m.colour, 'rgb(217, 119, 87)', 'Claude orange');
    });
    await atest('S5 the toast drops the previous mark when the next asker has none', async () => {
      await s.page.evaluate(p => window.__emit('question:state', p), ask({ id: uid(8), agent: 'nope', agent_label: 'nope', text: '¿Qué editor preferís?' }));
      await s.page.waitForTimeout(900);
      const m = await s.page.evaluate(() => { const c = document.querySelector('#question-toast .q-toast-cli'); return { hidden: c.hidden, svg: !!c.querySelector('svg'), display: getComputedStyle(c).display }; });
      assert.deepEqual(m, { hidden: true, svg: false, display: 'none' }, 'no stale mark beside the new asker');
    });
  } finally { await s.close(); }

  console.log(`question-list-check: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch(e => { console.error('FAIL', e); process.exitCode = 1; });
