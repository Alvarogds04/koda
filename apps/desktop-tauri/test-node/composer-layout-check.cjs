'use strict';
/* #422 — the composer must stay usable after a file is attached. Re-pinned to K3-15 T4a: the strip
   (#chat-attachments) is no longer a row INSIDE the composer form, it is the body's own child above
   the card, so it cannot eat the draft row at all; the card is a column (draft, then one 30px bar).
   CSS contract only (no browser): the declarations of each selector across style.css +
   chat-markdown.css, in cascade order. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, '..', 'frontend');
const css = ['style.css', 'chat-markdown.css'].map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
function decls(sel) {
  const out = {};
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(',').map(s => s.trim()).includes(sel)) continue;
    for (const d of m[2].split(';')) { const i = d.indexOf(':'); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).replace('!important', '').trim(); }
  }
  return out;
}
let failed = 0;
const test = (n, f) => { try { f(); console.log('PASS ' + n); } catch (e) { failed++; console.error('FAIL ' + n + ': ' + e.message); } };

test('the strip is OUTSIDE the card (a body child above it), so it can never crush the draft row', () => {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const at = html.indexOf('<form id="chat-composer"');
  const form = html.slice(at, html.indexOf('</form>', at));
  assert.ok(!form.includes('chat-attachments'), 'the strip is no longer inside the composer form');
  assert.ok(html.indexOf('id="chat-attachments"') < at, 'it comes before the card in the body');
  assert.equal(decls('#capsule #chat-attachments').order, '0', 'and keeps that place');
});
test('the card is a column: the draft on top, one 30px bar under it', () => {
  assert.equal(decls('#capsule #chat-composer')['flex-direction'], 'column');
  assert.equal(decls('#capsule #composer-bar')['min-height'], '30px');
  assert.equal(decls('#capsule #chat-composer #chat-input')['min-height'], '30px');
  assert.equal(decls('#capsule #composer-bar .composer-spacer').flex, '1', 'the spacer pushes the chip left and the discs right');
});
test('with no attachments the strip takes no room at all', () => {
  assert.equal(decls('#capsule #chat-attachments[hidden]').display, 'none');
});
test('many chips cannot push the composer out of the fixed-height window', () => {
  assert.match(decls('#capsule #chat-attachments')['max-height'] || '', /^\d+px$/);
  const base = decls('#chat-attachments');
  assert.equal(base['min-width'], '0');
  assert.equal(base['overflow-y'], 'auto', 'a full strip scrolls instead of growing');
});
test('long names ellipsize inside their grid column', () => {
  const n = decls('.composer-attachment-name');
  assert.equal(n['text-overflow'], 'ellipsis');
  assert.equal(n['min-width'], '0');
  assert.equal(decls('#capsule .chip-att .composer-attachment-name')['min-width'], '0');
});
test('chip remove keeps a 44px touch target inside its 22px column', () => {
  assert.ok(decls('.composer-attachment-remove').position === 'relative');
  const hit = decls('.composer-attachment-remove::after');
  assert.equal(hit.position, 'absolute');
  assert.equal(hit.inset, '-11px'); // 22 + 2x11 = 44
  assert.equal(decls('#capsule .chip-att .composer-attachment-remove')['grid-column'], '3');
});
test('draft box keeps a usable width: it owns its own line inside the card', () => {
  assert.equal(decls('#chat-input')['min-width'], '0');
  assert.equal(decls('#capsule #chat-composer #chat-input').flex, 'none');
});
if (failed) { console.error(failed + ' failed'); process.exit(1); }
