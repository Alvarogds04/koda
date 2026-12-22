'use strict';
/* AVISOS-03 T7 (S2 amended by L5): a Gentle Shell question/notice whose folder the island knows offers opening the
   PROJECT FOLDER in Gentle Shell Desktop through the closed `focus_host` verb (resolved by id; no path ever leaves the
   page). An unknown folder changes nothing and never crashes. Run: node test-node/gentle-shell-folder-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const NV = require('../frontend/notify-view.js');
const ID = '3f2b8a40-1c2d-4e5f-8a6b-7c8d9e0f1a2b';
const pending = (extra = {}) => ({ id: ID, kind: 'question', text: '¿Sigo?', agent: 'gentle-shell', agent_label: 'Gentle Shell', project_name: 'workspace',
  options: [{ index: 0, label: 'Sí', description: '' }, { index: 1, label: 'No', description: '' }], allow_free_text: false, expires_at: 1, free_text_max: 2000, ...extra });
let failed = 0;
function test(name, fn) { try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name + ': ' + e.message); } }
test('T7: a Gentle Shell question with a known folder asks the closed gentle-shell target; unknown folder or other agent is unchanged', () => {
  const n = NV.fromPending(pending({ folder_open: true }));
  assert.equal(n.folderOpen, true);
  assert.deepEqual(NV.terminalRequest(n), { target: 'gentle-shell', origin: 'pending', id: ID });
  const unknown = NV.fromPending(pending({ folder_open: false })), pi = NV.fromPending(pending({ agent: 'pi', folder_open: true }));
  assert.equal(unknown.folderOpen, false); assert.equal(pi.folderOpen, false, 'the flag belongs to Gentle Shell only');
  assert.deepEqual(NV.terminalRequest(unknown), { target: 'terminal', origin: 'pending', id: ID });
  assert.deepEqual(NV.terminalRequest(pi), { target: 'terminal', origin: 'pending', id: ID });
  assert.equal(NV.terminalRequest({ id: ID, source: 'chat', agent: 'gentle-shell', folderOpen: true }), null);
});
test('T7: the Spanish text says the project folder opens and the Isla Consola notice row uses the same closed verb', () => {
  assert.equal(NV.FOLDER_LABEL, 'Abrir carpeta del proyecto');
  assert.match(NV.FOLDER_ARIA, /carpeta del proyecto.*Gentle Shell/); assert.doesNotMatch(NV.FOLDER_LABEL, /chat/i);
  const notify = fs.readFileSync(path.join(__dirname, '../frontend/notify.js'), 'utf8');
  assert.match(notify, /req\.target === \(N\.GENTLE_SHELL \|\| 'gentle-shell'\)/);
  const bodies = fs.readFileSync(path.join(__dirname, '../frontend/island-nusa-bodies.js'), 'utf8');
  const call = "call('focus_host', { target: 'gentle-shell', origin: 'notice', id })";
  const at = bodies.indexOf(call);
  assert.ok(at > 0, 'the notice row uses the closed host verb with ONE payload wrap (the host reads target/origin/id at the top level)');
  assert.ok(!/call\(\s*'focus_host'\s*,\s*\{\s*payload:/.test(bodies), 'call() already wraps the payload: nesting it would make focus_host refuse every click');
  const around = bodies.slice(at - 1200, at);
  assert.match(around, /n\.kind === 'attention' && n\.agent === 'gentle-shell' && n\.folderOpen === true/, 'only a Gentle Shell notice with a known folder');
  assert.match(around, /e\.isTrusted !== true\) return/, 'only a trusted click');
  assert.doesNotMatch(call, /cwd|path|folder:/, 'no path is ever sent by the page');
  assert.match(bodies.slice(at - 300, at + 400), /noticeText\(error\)/, 'a host refusal is shown, never swallowed');
  assert.match(bodies.slice(at), /then\(\(\) => \{\}, refuse\)/, 'a rejected focus_host reaches the refusal line');
  const rawCalls = bodies.split('\n').filter(l => /(^|[^A-Za-z])paintNotices\(\)/.test(l) && !/function paintNotices/.test(l));
  assert.ok(rawCalls.length === 2 && rawCalls.every(l => /tab === 'avisos'/.test(l)),
    `every paintNotices() caller is guarded by the active tab (async refusals and dismissals use repaintNotices): ${JSON.stringify(rawCalls)}`);
  assert.match(bodies, /const repaintNotices = \(\) => \{ if \(tab === 'avisos'\) paintNotices\(\); \}/, 'repaintNotices exists');
  assert.match(bodies, /folderProblem = \{ id, text: noticeText\(error\) \}; repaintNotices\(\);/, 'the late refusal repaints only Avisos');
  assert.match(bodies, /folderProblem = \{ id: '', text: '' \}; repaintNotices\(\);/, 'the clearing repaint also respects the active tab');
});
process.exitCode = failed ? 1 : 0;
