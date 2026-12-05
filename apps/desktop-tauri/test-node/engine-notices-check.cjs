'use strict';
/* K3-09 M5e: what the island SHOWS for the engine's NON-blocking agent notices (`notice` / `notice_cleared`, AC-07d).
   The fold lives in src/enginenotices.rs (rules, ids, bound 64, the minute, the resync) and is tested there with a fixed
   clock; this check is the PAGE half of the same contract: the rows Rust emits
   (`{id, sessionId, at, expiresAt, title, detail?, emotion, severity, kind, agent, projectName?}`) are exactly what the
   existing views read, so no frontend file changed for this unit.
   Run: node apps/desktop-tauri/test-node/engine-notices-check.cjs */
const assert = require('node:assert/strict');
const O = require('../frontend/overview-view.js');
let passed = 0;
const test = (name, fn) => { try { fn(); passed += 1; } catch (e) { e.message = `${name}: ${e.message}`; throw e; } };

// One engine settled notice and one engine attention notice, byte-for-byte the projection src/enginenotices.rs writes.
const SETTLED = {
  id: 'a'.repeat(64), sessionId: 'session-a', at: 1700000000000, expiresAt: 1700000060000,
  title: 'Claude Code terminó', detail: 'No confirma que la tarea haya salido bien ni que las pruebas hayan pasado.',
  emotion: 'idle', severity: 'info', kind: 'settled', agent: 'claude-code', projectName: 'Koda 0.2',
};
const ATTENTION = {
  id: 'b'.repeat(64), sessionId: 'session-b', at: 1700000001000, expiresAt: 1700000061000,
  title: 'Codex te pregunta', emotion: 'sun', severity: 'warning', kind: 'attention', agent: 'codex',
};
const NOW = 1700000030000;

test('a settled engine notice draws the island band and the honest sentence Koda owns', () => {
  const band = O.noticeBandView([SETTLED], NOW);
  assert.equal(band.count, 1);
  assert.equal(band.title, 'Avisos · 1');
  assert.equal(band.action, 'list');
  // the engine's own placeholder title is never shown: Rust sends Koda's sentence by producing agent
  assert.equal(band.detail, 'Claude Code terminó');
  // the caveat stays reachable in the band's announced text, never lost
  assert.match(band.aria, /Claude Code terminó\./);
  assert.match(band.aria, /No confirma que la tarea haya salido bien/);
  assert.equal(band.fraction > 0 && band.fraction < 1, true, 'the one-minute ring is running');
});

test('an attention engine notice leads with the producer line, sun tone, and is never an answer surface', () => {
  const band = O.noticeBandView([ATTENTION, SETTLED], NOW);
  assert.equal(band.count, 2);
  assert.equal(band.tone, 'sun', 'an attention points at the terminal: never red, never a decision');
  // the narrow band uses the design's short title; the full (validated) line rides the row and the aria
  assert.match(band.detail, /^Codex pregunta/);
  assert.match(band.aria, /Atención: Codex te pregunta\./);
  const list = O.noticeListView([ATTENTION, SETTLED], NOW);
  assert.equal(list.rows[0].kind, 'attention');
  assert.equal(list.rows[0].tone, 'sun');
  assert.equal(list.rows[0].title, 'Codex te pregunta');
  assert.equal(list.rows[0].agent, 'codex');
  // ... and the island only points at the terminal: this row is never openable (no answer lives behind it)
  assert.equal(O.noticeOpenView({ id: ATTENTION.id, kind: 'finished' }, 'finished'), null);
});

test('the engine id is never a click target but it is the dismissal key', () => {
  // The island's openable rows are gated on the QUESTION UUID (overview-view noticeOpenView): an engine id is 64 hex, so
  // the row is a pointer, exactly like the attention row above.
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  assert.equal(O.noticeOpenView({ id: uuid, kind: 'finished' }, 'finished'), 'notices');
  for (const id of [SETTLED.id, ATTENTION.id]) {
    assert.equal(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id), false);
    assert.equal(O.noticeOpenView({ id, kind: 'finished' }, 'finished'), null);
    // ... and the dismiss boundary (Rust `protocol::token`, mirrored here) admits it: the row's × works
    assert.equal(/^[A-Za-z0-9_-]{1,128}$/.test(id), true, id);
  }
  // the id is lowercase hex exactly 64 characters: anything else is never a notice key
  for (const bad of [SETTLED.id.toUpperCase(), SETTLED.id.slice(1), `${SETTLED.id}c`, 'xyz']) {
    assert.equal(/^[0-9a-f]{64}$/.test(bad), false, bad);
  }
});

test('the list reads every field the engine row carries, and an absent projectName draws no label', () => {
  const list = O.noticeListView([ATTENTION, SETTLED], NOW);
  const [attention, settled] = list.rows;
  // projectName is optional display text: present on one row, absent (no empty label) on the other
  assert.equal(settled.projectName, 'Koda 0.2');
  assert.equal(attention.projectName, '');
  // the ages come from the row's own `at`, never from a made-up clock
  assert.equal(settled.time, 'un momento');
  assert.equal(O.noticeAge(SETTLED.at - 2 * 60000, NOW), '2 min');
  assert.equal(O.noticeAge(SETTLED.at - 26 * 3600000, NOW), 'ayer');
  // the attention row carries its one line and nothing invented behind it (Rust sends no detail and the view never
  // makes one up); the settled row never leaks a detail into the list at all
  assert.equal(attention.detail, '', 'the engine sends no detail for an attention: none is invented');
  assert.equal('detail' in settled, false);
  // the badge/label counts only what the island admits
  assert.equal(list.count, 2);
});

test('neither lane is invented: a legacy-shaped row renders exactly as it always did', () => {
  // The merge is `legacy rows first, then the engine's` (src/enginenotices.rs `merge`). A legacy row keeps its own words
  // and its own shape, and the engine rows never rewrite it.
  const legacy = { id: 'event-1', sessionId: 's', at: NOW - 1000, expiresAt: NOW + 59000, title: 'Pi terminó su turno',
    detail: 'No confirma que la tarea haya salido bien ni que las pruebas hayan pasado.', emotion: 'idle',
    severity: 'info', kind: 'settled' };
  const band = O.noticeBandView([legacy, SETTLED], NOW);
  assert.equal(band.count, 2);
  assert.equal(O.noticeListView([legacy, SETTLED], NOW).rows[0].id, 'event-1');
  assert.equal(O.noticeBandView([], NOW), null, 'nothing held draws nothing');
});

console.log(`engine-notices-check: ${passed} passed`);
