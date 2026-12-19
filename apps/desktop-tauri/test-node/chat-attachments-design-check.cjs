'use strict';
/* Chat attachments (design isla-chat-att1/att5/atterr/drag, re-pinned to K3-15 T4a): a column of
   full-width chip ROWS above the composer card — 24x30 white type tile or the image's 40x30
   thumbnail, the name over its size, the × in its own 22px column — an error chip with a red ring
   and one reason line, and a drag-over card «Soltá para adjuntar». CSS contract only (no browser). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, '..', 'frontend');
const css = ['style.css', 'chat-markdown.css'].map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
function decls(sel) {
  const out = {};
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const group = m[1].replace(/\s+/g, ' ').trim();
    if (group !== sel && !group.split(',').map(s => s.trim()).includes(sel)) continue;
    for (const d of m[2].split(';')) { const i = d.indexOf(':'); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).replace('!important', '').trim(); }
  }
  return out;
}
let failed = 0;
const test = (n, f) => { try { f(); console.log('PASS ' + n); } catch (e) { failed++; console.error('FAIL ' + n + ': ' + e.message); } };

test('a staged file is one chip ROW: tile (or thumbnail), name over size, × (design 04 «adjuntos», K3-15 T4a)', () => {
  const c = decls('#capsule .chip-att');
  assert.equal(c.display, 'grid');
  assert.equal(c['border-radius'], '12px');
  assert.match(c['grid-template-columns'] || '', /22px/, 'the × column');
  assert.match(c['grid-template-columns'] || '', /minmax\(0, 1fr\)/, 'the name column shrinks, so nothing overflows');
  assert.match(c['box-shadow'] || '', /inset 0 0 0 1px/, 'the card language: one inset ring');
  assert.equal(c.width, '100%', 'a row spans the strip');
});
test('the type tile is 24x30 on white with the extension in its red bar', () => {
  const t = decls('#capsule .att-ic');
  assert.equal(t.width, '24px');
  assert.equal(t.height, '30px');
  assert.equal(t['border-radius'], '5px');
  assert.equal(t.background, '#fff');
  assert.match(decls('#capsule .att-ic b')['background'] || '', /var\(--red-11\)/);
});
test('an error chip wears a red ring and its reason is one muted-red line', () => {
  assert.match(decls('.composer-attachment-error')['box-shadow'] || '', /var\(--red-11\)/);
  const r = decls('.composer-attachment-reason');
  assert.equal(r.color, 'var(--red-11)');
  assert.equal(r['font-size'], 'var(--fs-caption)');
  assert.equal(r['flex-basis'], '100%');
});
test('the strip is a column of full-width rows above the card, capped so a pile of them scrolls', () => {
  const strip = decls('#capsule #chat-attachments');
  assert.equal(strip['flex-direction'], 'column');
  assert.equal(strip.order, '0', 'above the card: the card is the next child in the body');
  assert.equal(strip['max-height'], '96px');
  assert.equal(strip.margin, '0 0 6px');
  assert.equal(decls('#capsule #chat-attachments[hidden]').display, 'none', 'and no room at all while it is empty');
  const name = decls('#capsule .chip-att .composer-attachment-name');
  assert.equal(name['min-width'], '0', 'the name column shrinks');
  assert.equal(decls('.composer-attachment-name')['text-overflow'], 'ellipsis', 'a long name ellipsizes in it');
});
test('the size is drawn under the name (design 04 shows name over size, K3-15 T4a)', () => {
  const size = decls('#capsule .chip-att .chip-att-size');
  assert.match(size.font || '', /10\.5px/, 'the small step of the chip row');
  assert.equal(size.color, 'var(--island-muted)');
  assert.equal(size['font-variant-numeric'], 'tabular-nums', 'sizes line up');
  assert.ok(!/composer-attachment-size/.test(fs.readFileSync(path.join(dir, 'chat.js'), 'utf8')), 'the old hidden size class is gone');
});
test('an image replaces the tile with its own 40x30 thumbnail', () => {
  const th = decls('#capsule .thumb');
  assert.equal(th.width, '40px');
  assert.equal(th.height, '30px');
  assert.equal(th['border-radius'], '6px');
  assert.equal(decls('#capsule .thumb img')['object-fit'], 'cover');
});
test('drag-over: one card «Soltá para adjuntar» replaces the body (design isla-chat-drag)', () => {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /id="chat-drop"[^>]*hidden/);
  assert.match(html, /id="chat-drop"[\s\S]*?Soltá para adjuntar[\s\S]*?Imágenes y texto/);
  const d = decls('#chat-drop');
  assert.match(d.border || '', /2px solid var\(--island-live\)/);
  assert.equal(d['border-radius'], '16px');
  assert.match(fs.readFileSync(path.join(dir, 'chat.js'), 'utf8'), /tauri:\/\/drag-enter[\s\S]*tauri:\/\/drag-leave/);
});
if (failed) { console.error(failed + ' failed'); process.exit(1); }
console.log('chat-attachments-design-check: all passed');
