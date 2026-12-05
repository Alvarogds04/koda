'use strict';
/* K3-09 M6b-2b(ii) — the Settings UI of the five hook clients (`hooks_install` / `hooks_remove`), driven over a fake
   DOM against the REAL `frontend/settings.js` lane (no browser, no engine, no IPC). Contracts: README `### M6b-2`
   (Jesscore asks, closed codes, R1-002), `frontend/settings-view.js` (the pure row and verdict model).
   Run: node apps/desktop-tauri/test-node/settings-hooks-check.cjs (also picked up by run-node-checks). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const frontend = path.join(__dirname, '..', 'frontend');
const V = require(path.join(frontend, 'settings-view.js'));
let passed = 0;
const test = (_name, fn) => { fn(); passed += 1; };

const H1 = '1'.repeat(64), H2 = '2'.repeat(64);
const SUMMARY = 'Adds the Abito hooks (AfterAgent) to ~/.gemini/settings.json. A backup is made first.';
const DIFF = ['--- a/settings.json', '+++ b/settings.json', '+  "hooks": {', '', '+  }'];

class Node2 {
  constructor(tag, cls = '', text = '') { this.tagName = tag; this.className = cls; this.textContent = text; this.children = []; this.attrs = {}; this.events = {}; this.dataset = {}; this.disabled = false; this.style = {}; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(type, fn) { this.events[type] = fn; }
  focus() {}
  fire(type, trusted = true) { assert.ok(this.events[type], `${this.tagName} has no ${type} handler`); this.events[type]({ isTrusted: trusted, preventDefault() {} }); }
}
const walk = node => [node, ...node.children.flatMap(walk)];
const text = node => [node.textContent, ...node.children.map(text)].join('');
const client = (id, state, extra = {}) => ({ id, state, mechanism: id === 'copilot-cli' || id === 'opencode' ? 'harness' : 'artifact', detail: null, backup: false, diff: ['+ x'], ...extra });

// The shipped lane is executed as it ships: the hook block runs a render over this DOM with stubs for the few
// page-level helpers it uses (`el`, `wordBtn`, `agent`, `say`, …), the same way settings-view-check drives the General
// renderer. Nothing here re-implements the renderer.
function harness(hooks, extra = {}) {
  const body = new Node2('main'), calls = [], feedback = [], timers = new Map();
  let timerId = 0, renders = 0;
  const ctx = vm.createContext({
    V, body, agentState: { connection: 'connected', agents: null, hooks, ...extra }, agentsAsk: null, console,
    el: (tag, cls, t) => new Node2(tag, cls, t),
    sectionTitle: t => new Node2('h3', 'ssection', t),
    chipNode: view => { const n = new Node2('span', 'chip'); n.setAttribute('aria-label', view.aria || view.word); return n; },
    wordBtn: (word, onClick, opts) => {
      const o = opts || {}, b = new Node2('button', 'sbtn');
      b.append(new Node2('span', 'btn-word', word));
      if (o.aria) b.setAttribute('aria-label', o.aria);
      b.disabled = !!o.disabled;
      b.addEventListener('click', e => { if (e.isTrusted === true) onClick(e); });
      return b;
    },
    send: payload => calls.push({ via: 'send', payload }),
    agent: payload => { calls.push(payload); return { then() { /* the verdict arrives as a state push */ } }; },
    say: t => feedback.push(t),
    render: () => { renders += 1; body.children.length = 0; ctx.__hooks.renderConnectors(); },
    applyAgent: () => {},
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
  });
  const src = fs.readFileSync(path.join(frontend, 'settings.js'), 'utf8');
  const start = src.indexOf('  // ---- K3-09 M6b-2b(ii)');
  const end = src.indexOf('  // ---- Claves (#467)', start);
  assert.ok(start > 0 && end > start, 'the shipped hook lane is exercised, not a duplicate');
  vm.runInContext(src.slice(start, end) + '\n__hooks = { renderConnectors, hookAction, applyHookVerdict, hookPanelClosed, peek: () => ({ hookPending, hookNotes, hookPlans }) };', ctx);
  const h = {
    body, calls, feedback, timers, ctx, src,
    peek: () => ctx.__hooks.peek(),
    rows: () => walk(body).filter(n => n.className === 'srow sagent'),
    row: name => { const r = h.rows().find(n => text(n).includes(name)); assert.ok(r, `row ${name}`); return r; },
    button: (name, word = null) => { const b = walk(h.row(name)).find(n => n.tagName === 'button' && (word ? text(n) === word : true)); assert.ok(b, `button ${word || '(any)'} in ${name}`); return b; },
    // what `applyAgent` does with a pushed state: the verdict of OUR ask, then the repaint
    verdict: v => { ctx.agentState = { ...ctx.agentState, hooks_action: v }; ctx.__hooks.applyHookVerdict(); h.draw(); },
    // a fresh engine push (a new `hooks` preview), what `applyAgent` does with it
    push: next => { ctx.agentState = { ...ctx.agentState, ...next }; ctx.__hooks.applyHookVerdict(); h.draw(); },
    draw: () => { body.children.length = 0; ctx.__hooks.renderConnectors(); },
    fireTimers: ms => { for (const [id, t] of [...timers]) if (t.ms === ms) { timers.delete(id); t.fn(); } },
    renders: () => renders,
  };
  return h;
}

test('hook rows: summary, the 12-hex hash (full in title/aria), backup, review, trust and the engine diff', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, backup: true, reviewable: true, trust_review: true, summary: SUMMARY, diff: DIFF })]);
  h.draw();
  assert.deepEqual(h.calls, [], 'rendering asks the engine for nothing');
  const row = h.row('Gemini CLI');
  const t = text(row);
  assert.match(t, /Agrega los hooks de Koda \(AfterAgent\) a ~\/\.gemini\/settings\.json\. Antes se hace un respaldo\./);
  assert.match(t, /111111111111/);
  assert.match(t, /Con respaldo/);
  assert.match(t, /Cambio completo a la vista/);
  assert.match(t, /confianza/);
  assert.match(t, /diff mostrado/);
  const code = walk(row).find(n => n.className === 'scode');
  assert.equal(text(code), '111111111111');
  assert.equal(code.attrs.title, H1, 'the full hash is the title');
  assert.match(code.attrs['aria-label'], new RegExp(H1));
  const pre = walk(row).find(n => n.tagName === 'pre');
  assert.equal(pre.textContent, DIFF.join('\n'), 'plain text, blank lines preserved');
  // the button is the row's ONE explicit click
  assert.equal(text(h.button('Gemini CLI', 'Instalar')), 'Instalar');
  assert.equal(walk(row).filter(n => n.tagName === 'button').length, 1, 'one button per row');
});

test('harness rows (copilot-cli, opencode) say «resumen + copia» and never show a diff there', () => {
  const h = harness([client('copilot-cli', 'not_connected', { plan_hash: H2, summary: SUMMARY, diff: DIFF }), client('opencode', 'connected', { plan_hash: H1, summary: SUMMARY, diff: DIFF })]);
  h.draw();
  for (const name of ['Copilot CLI', 'OpenCode']) {
    const row = h.row(name);
    assert.match(text(row), /resumen \+ copia/);
    assert.ok(!text(row).includes('diff mostrado'), `${name}: never «diff mostrado»`);
    assert.equal(walk(row).find(n => n.tagName === 'pre'), undefined, `${name}: no diff block`);
    assert.ok(text(row).includes('Agrega los hooks de Koda'), `${name}: the summary is still shown`);
  }
  assert.match(text(h.row('Copilot CLI')), /~\/\.copilot\/hooks\/koda-island\.json/);
  assert.ok(!text(h.row('OpenCode')).includes('~/.copilot/hooks/koda-island.json'), 'each old-file note lives on its own row');
  assert.match(text(h.row('OpenCode')), /~\/\.config\/opencode\/plugins\/koda-island\.js/);
});

test('a row without a valid plan shows the honest message and NO button', () => {
  const h = harness([client('gemini-cli', 'not_connected', { summary: SUMMARY })]);
  h.draw();
  const row = h.row('Gemini CLI');
  assert.match(text(row), /Sin vista previa del cambio: el motor no la envió/);
  assert.equal(walk(row).filter(n => n.tagName === 'button').length, 0);
  assert.deepEqual(h.calls, []);
});

test('the click sends EXACTLY the full hash and the clientId; a double click sends ONE frame', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })]);
  h.draw();
  const b = h.button('Gemini CLI', 'Instalar');
  b.fire('click', false); // an untrusted (script) click is not a click
  assert.deepEqual(h.calls, []);
  b.fire('click');
  assert.deepEqual(h.calls, [{ action: 'hooks_install', clientId: 'gemini-cli', plan_hash: H1 }], 'the full hash, never the 12-hex one');
  b.fire('click'); // the same frame is not sent twice
  assert.equal(h.calls.length, 1, 'a double click is ONE frame');
  assert.ok(h.peek().hookPending['gemini-cli'], 'the ask is remembered per client');
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, true, 'the button waits for its own verdict');
  // a connected row asks for the removal instead, same shape
  const h2 = harness([client('cursor', 'connected', { plan_hash: H2, summary: SUMMARY })]);
  h2.draw();
  h2.button('Cursor', 'Quitar').fire('click');
  assert.deepEqual(h2.calls, [{ action: 'hooks_remove', clientId: 'cursor', plan_hash: H2 }]);
});

test('only OUR verdict is shown: no pending is ignored, a stale counter is ignored, the matching one says so', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })], { hooks_action: { n: 3 } });
  h.draw();
  // nobody asked: a broadcast caused by somebody else shows nothing at all
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: true, code: null, n: 9, plan: null });
  assert.deepEqual(h.feedback, [], 'no pending request, no message');
  assert.equal(h.peek().hookNotes['gemini-cli'], undefined);
  h.ctx.agentState = { ...h.ctx.agentState, hooks_action: { n: 3 } }; // the counter the click will see
  h.draw();
  h.button('Gemini CLI', 'Instalar').fire('click'); // pending n = 3
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: true, code: null, n: 3, plan: null }); // stale
  assert.deepEqual(h.feedback, [], 'a verdict the click already saw is ignored');
  assert.ok(h.peek().hookPending['gemini-cli'], 'still waiting for OUR answer');
  h.verdict({ clientId: 'amp', action: 'install', ok: true, code: null, n: 4, plan: null }); // another client
  assert.deepEqual(h.feedback, [], 'another client’s verdict is not ours');
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: true, code: null, n: 4, plan: null });
  assert.deepEqual(h.feedback, ['Hooks instalados.']);
  assert.equal(h.peek().hookPending['gemini-cli'], undefined, 'the pending ask is cleared by its verdict');
  assert.match(text(h.row('Gemini CLI')), /Hooks instalados\./);
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, false, 'the button is live again');
});

test('plan_changed never inherits the OLD diff: the replacement plan is not reviewable here and is no 1-click', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY, diff: ['+ OLD-PLAN-LINE'] })]);
  h.draw();
  assert.ok(text(h.row('Gemini CLI')).includes('OLD-PLAN-LINE'), 'the preview the human saw is on screen');
  h.button('Gemini CLI', 'Instalar').fire('click');
  assert.deepEqual(h.calls.map(c => c.plan_hash), [H1]);
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: false, code: 'plan_changed', n: 1,
    plan: { plan_hash: H2, summary: 'Adds the Abito hooks (AfterAgent, Stop) to ~/.gemini/settings.json. A backup is made first.', reviewable: true } });
  assert.match(h.feedback.join(' '), /no se escribió nada/);
  const row = h.row('Gemini CLI');
  assert.match(text(row), /222222222222/, 'the NEW plan is what the row shows');
  assert.ok(!text(row).includes('OLD-PLAN-LINE') && !walk(row).some(n => n.tagName === 'pre'), 'the OLD diff is gone; none new');
  assert.match(text(row), /Este plan no trae diff: el cambio no se puede revisar aquí\./);
  assert.equal(walk(row).filter(n => n.tagName === 'button').length, 0, 'an unreviewable plan is not a one-click install');
  assert.equal(walk(row).find(n => n.className === 'scode').attrs.title, H2, 'the FULL hash the row shows is the new one');
});

test('a replacement plan survives a FAILED retry and a silence: the NEW hash is what is sent, never the old one', () => {
  const h = harness([client('copilot-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })]);
  h.draw();
  h.button('Copilot CLI', 'Instalar').fire('click');
  h.verdict({ clientId: 'copilot-cli', action: 'install', ok: false, code: 'plan_changed', n: 1, plan: { plan_hash: H2, summary: SUMMARY } });
  assert.match(text(h.row('Copilot CLI')), /222222222222/);
  assert.match(h.feedback.join(' '), /no se escribió nada/);
  // a retry after a FAILED (not silent) verdict is allowed, and it carries the NEW hash the row shows
  h.button('Copilot CLI', 'Instalar').fire('click');
  h.verdict({ clientId: 'copilot-cli', action: 'install', ok: false, code: 'busy', n: 2 });
  assert.match(text(h.row('Copilot CLI')), /ocupado/);
  h.button('Copilot CLI', 'Instalar').fire('click');
  h.fireTimers(20000); // and a silence now never falls back to the OLD plan either
  assert.match(text(h.row('Copilot CLI')), /222222222222/);
  assert.equal(h.button('Copilot CLI', 'Instalar').disabled, true, 'the silence ends the retries, not the plan');
  assert.deepEqual(h.calls.map(c => c.plan_hash), [H1, H2, H2], 'the retry carries the NEW hash again');
});

test('a silence leaves the row «Sin confirmar» with a DISABLED button: no retry click is possible', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })]);
  h.draw();
  h.button('Gemini CLI', 'Instalar').fire('click');
  assert.deepEqual([...h.timers.values()].map(t => t.ms), [V.HOOK_WAIT_MS], 'the wait is the named 20 s');
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, true, 'in flight: nothing to click');
  h.fireTimers(20000);
  assert.equal(h.peek().hookPending['gemini-cli'], undefined, 'the wait is over');
  assert.match(text(h.row('Gemini CLI')), /Sin confirmar: mira el estado actual de la fila\./);
  const b = h.button('Gemini CLI', 'Instalar');
  assert.equal(b.disabled, true, 'after a silence the button is disabled: no retry');
  b.fire('click');
  assert.equal(h.calls.length, 1, 'not even a scripted click sends a second frame');
  h.draw();
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, true, 'and a repaint never re-arms it');
});

test('ANY verdict for that client clears the mark and is NEVER the outcome; the next ask is answered normally', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })]);
  h.draw();
  h.button('Gemini CLI', 'Instalar').fire('click');
  h.fireTimers(20000);
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: false, code: 'failed', n: 1 }); // a late answer, or somebody else's
  assert.deepEqual(h.feedback, [], 'the verdict that clears the mark is never rendered as an outcome');
  assert.ok(!/No se pudo completar/.test(text(h.row('Gemini CLI'))), 'nor is its sentence on the row');
  assert.ok(!text(h.row('Gemini CLI')).includes('Sin confirmar'), 'the mark is cleared');
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, false, 'the button works again');
  h.button('Gemini CLI', 'Instalar').fire('click');
  assert.equal(h.calls.length, 2, 'ONE frame per click');
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: true, code: null, n: 2 });
  assert.deepEqual(h.feedback, ['Hooks instalados.'], 'the next ask’s own verdict IS shown');
  assert.match(text(h.row('Gemini CLI')), /Hooks instalados\./);
});

test('closing and reopening the panel does NOT re-arm a button a late verdict could still misattribute', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })]);
  h.draw();
  h.button('Gemini CLI', 'Instalar').fire('click');
  h.fireTimers(20000);
  h.ctx.__hooks.hookPanelClosed(); // exactly what `close()` calls
  h.draw();                        // …and the panel opens again
  assert.match(text(h.row('Gemini CLI')), /Sin confirmar/);
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, true, 'the mark outlives the panel');
  h.button('Gemini CLI', 'Instalar').fire('click');
  assert.equal(h.calls.length, 1, 'still no frame');
});

test('a verdict for ANOTHER client never clears the mark', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY }), client('amp', 'not_connected', { plan_hash: H2, summary: SUMMARY })]);
  h.draw();
  h.button('Gemini CLI', 'Instalar').fire('click');
  h.fireTimers(20000);
  h.verdict({ clientId: 'amp', action: 'install', ok: true, code: null, n: 1 }); // somebody else's ask
  assert.match(text(h.row('Gemini CLI')), /Sin confirmar/, 'another client’s verdict is not ours');
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, true);
  assert.equal(h.button('Amp', 'Instalar').disabled, false, 'and the other row is untouched');
});

test('closing the panel with an ask IN FLIGHT leaves the client unconfirmed: no second click, no borrowed verdict', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })]);
  h.draw();
  h.button('Gemini CLI', 'Instalar').fire('click');
  h.ctx.__hooks.hookPanelClosed(); // the panel closes while the ask is still in flight
  assert.deepEqual([...h.timers.values()], [], 'no timer survives the panel');
  h.draw();                        // …and it opens again
  assert.match(text(h.row('Gemini CLI')), /Sin confirmar/, 'the dropped ask leaves the client unconfirmed');
  assert.equal(h.button('Gemini CLI', 'Instalar').disabled, true, 'so no second click is possible');
  h.button('Gemini CLI', 'Instalar').fire('click');
  assert.equal(h.calls.length, 1, 'a second click sends NO frame');
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: false, code: 'failed', n: 1 }); // the FIRST ask's late answer
  assert.deepEqual(h.feedback, [], 'it is never rendered as the outcome of a click');
  h.button('Gemini CLI', 'Instalar').fire('click');
  assert.equal(h.calls.length, 2, 'the next click works once the mark is gone');
  h.verdict({ clientId: 'gemini-cli', action: 'install', ok: true, code: null, n: 2 });
  assert.deepEqual(h.feedback, ['Hooks instalados.'], 'and ITS verdict is the one rendered');
});

test('a plan whose diff is an EMPTY array is no diff: no block, no button (R3-002)', () => {
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY, diff: [] })]);
  h.draw();
  const row = h.row('Gemini CLI');
  assert.equal(walk(row).find(n => n.tagName === 'pre'), undefined, 'no empty diff block');
  assert.equal(walk(row).filter(n => n.tagName === 'button').length, 0, 'and nothing to click');
  assert.match(text(row), /Este plan no trae diff/);
});

test('every closed code has its own message (unknown ⇒ failed)', () => {
  const cases = [['foreign_file', /no lo creó Koda/], ['unsafe_target', /no es privado de tu usuario/], ['unexpected_content', /no sabe conservar/],
    ['unsupported_platform', /no se pueden instalar en esta plataforma/], ['write_failed', /No se pudo escribir/], ['busy', /ocupado/],
    ['unavailable', /no está disponible/], ['failed', /No se pudo completar/], ['bad_request', /no era válido/], ['stdout_leak', /No se pudo completar/]];
  for (const [code, re] of cases) {
    const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: SUMMARY })]);
    h.draw();
    h.button('Gemini CLI', 'Instalar').fire('click');
    h.verdict({ clientId: 'gemini-cli', action: 'install', ok: false, code, n: 1, plan: null });
    assert.equal(h.feedback.length, 1, code);
    assert.match(h.feedback[0], re, `${code} -> ${h.feedback[0]}`);
    assert.ok(!h.feedback[0].includes(code), `${code}: never the engine token`);
    assert.equal(h.peek().hookPending['gemini-cli'], undefined, `${code}: pending cleared`);
  }
});

test('engine strings are text, never markup: a `<script>`/path/token canary in the diff is rendered as plain text', () => {
  const nasty = ['+ <script>alert(1)</script>', '+ /home/a/.gemini/settings.json', '+ tok_live_SECRET123', '+ &amp;'];
  const h = harness([client('gemini-cli', 'not_connected', { plan_hash: H1, summary: '<script>alert(1)</script>', diff: nasty })]);
  h.draw();
  const pre = walk(h.row('Gemini CLI')).find(n => n.tagName === 'pre');
  assert.equal(pre.textContent, nasty.join('\n'));
  assert.equal(pre.children.length, 0, 'one text block: no markup was ever parsed');
  const summaryNode = walk(h.row('Gemini CLI')).find(n => n.className === 'splan');
  assert.equal(text(summaryNode), 'Se van a agregar los hooks de Koda. Antes se hace un respaldo.', 'an untranslatable summary never becomes page text');
  assert.ok(text(h.row('Gemini CLI')).includes('<script>alert(1)</script>'), 'the diff is shown as the engine wrote it, as TEXT');
  assert.ok(walk(h.body).every(n => n.innerHTML === undefined), 'nothing sets innerHTML');
});

test('the panel never arms an install by itself: the ask lives only on the click', () => {
  const src = fs.readFileSync(path.join(frontend, 'settings.js'), 'utf8');
  assert.doesNotMatch(src, /hooks_install|hooks_remove/, 'the command names exist only in the view-model, reached from the click');
  assert.equal((src.match(/V\.hookAsk\(/g) || []).length, 1, 'exactly ONE ask site: the click handler');
  // and the same page never sends one on a timer or a state push
  const lane = src.slice(src.indexOf('  // ---- K3-09 M6b-2b(ii)'), src.indexOf('  function renderConnectors()'));
  assert.equal((lane.match(/agent\(/g) || []).length, 1, 'one send, forced by a human click');
});

console.log(`settings-hooks-check: ${passed} passed`);
