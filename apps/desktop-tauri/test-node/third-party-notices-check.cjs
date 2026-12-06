'use strict';
/* K3-09 notices-ship: what SHIPS is the runtime folder's generated THIRD-PARTY-NOTICES.md, and until now the MIT
   texts of the adapted Gentle Dot code and the Coucou mechanics lived only in the (M6e-retired)
   apps/desktop-daemon/THIRD-PARTY-NOTICES.md tree, which the installers stopped staging (K3-09 M6c-2). This check
   builds the notices file the way build-runtime.cjs does (the writeNotices seam, no full runtime build) and proves
   the shipped file carries both MIT texts, word for word from the source tree while it exists, hash-pinned.
   Run: node apps/desktop-tauri/test-node/third-party-notices-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const T = require('./tmpdirs.cjs');

const crate = path.resolve(__dirname, '..');
const BUILDER = path.join(crate, 'packaging/runtime/build-runtime.cjs');
const SOURCE_NOTICES = path.resolve(crate, '..', '..', 'apps', 'desktop-daemon', 'THIRD-PARTY-NOTICES.md');
const builder = require(BUILDER);
let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; } catch (e) { e.message = `${name}: ${e.message}`; throw e; }
};

const SECTIONS = [
  { name: 'Gentle Dot (adapted code)', marker: 'Gentle Dot is distributed under the MIT License:', holder: 'Copyright (c) 2026 Gentleman Programming' },
  { name: 'Coucou (mechanics only)', marker: 'The published bundle uses Coucou’s MECHANICS only', holder: 'Copyright (c) 2026 Louis Raillé' },
];

/* The two sections as they are written in the source notices file (while that tree exists): from one heading line
   through the last line before the next heading. */
function sourceSection(text, name) {
  const from = text.indexOf(`## ${name}\n`);
  assert.ok(from >= 0, `the source notices file carries a «${name}» section`);
  const rest = text.slice(from);
  const next = rest.indexOf('\n## ', 1);
  return (next >= 0 ? rest.slice(0, next + 1) : rest).replace(/\n+$/, '\n');
}

/* Generates the runtime notices without any runtime build: one empty dest, no packages to list. */
function generatedNotices() {
  const dest = T.make('koda-notices-check-');
  fs.mkdirSync(path.join(dest, 'node_modules'), { recursive: true });
  builder.writeNotices(dest, '22.23.4', { version: '3.4.0' }, null, null);
  return fs.readFileSync(path.join(dest, 'THIRD-PARTY-NOTICES.md'), 'utf8');
}

test('the generated runtime notices — the only notices file that ships — carry both MIT texts', () => {
  const notices = generatedNotices();
  for (const { name, marker, holder } of SECTIONS) {
    assert.ok(notices.includes(`## ${name}\n`), `a «${name}» section ships in runtime/THIRD-PARTY-NOTICES.md`);
    assert.ok(notices.includes(marker), `the ${name} section says what it covers`);
    assert.ok(notices.includes(holder), `the ${name} section carries its own copyright notice (${holder})`);
    assert.match(notices, /```text\nMIT License\n\nCopyright \(c\) 2026 (Gentleman Programming|Louis Raillé)/, 'the MIT licence text ships, not just a name');
  }
});

test('the two sections ship word for word from the source notices file, hash-pinned in the builder', () => {
  const pinned = builder.LINKED_IN_TEXT;
  assert.ok(Array.isArray(pinned) && pinned.length >= SECTIONS.length, 'the builder pins the linked MIT sections');
  // M6e retires apps/desktop-daemon, so its notices file will not always be there to compare against: only THAT
  // word-for-word comparison is skipped when it is gone. Every other assertion stays unconditional — the pins still bind,
  // because linkedNotices() (exercised by the fail-closed test below) refuses a copy whose text no longer matches its sha256.
  const legacy = fs.existsSync(SOURCE_NOTICES) ? fs.readFileSync(SOURCE_NOTICES, 'utf8') : null;
  if (!legacy) console.log('legacy source absent: word-for-word comparison skipped (the pinned sha256 still binds)');
  for (const { name } of SECTIONS) {
    const entry = pinned.find((s) => s.name === name);
    assert.ok(entry, `the builder pins a «${name}» section with its sha256`);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${name}: the pin is a sha256`);
    if (legacy) assert.equal(`${entry.text.trimEnd()}\n`, sourceSection(legacy, name), `${name}: the pinned copy is word for word from apps/desktop-daemon/THIRD-PARTY-NOTICES.md`);
  }
});

test('the shipped copy fails closed: a section dropped from the copy, a text edited by one character, or a pin edited by one character all stop the notice build', () => {
  assert.equal(typeof builder.linkedNotices, 'function', 'build-runtime.cjs exports linkedNotices');
  const names = SECTIONS.map((s) => s.name);
  assert.throws(() => builder.linkedNotices([]),
    (e) => names.every((n) => e.message.includes(n)) && /missing from the pinned copy/.test(e.message),
    'a section dropped from the copy is refused, with every required section named');
  for (const entry of builder.LINKED_IN_TEXT) {
    const edText = entry.text.replace('Permission is hereby granted, free of charge, to any person obtaining a copy',
      'Permission is hereby granted, freo of charge, to any person obtaining a copy');
    assert.notEqual(edText, entry.text, `${entry.name}: the text tamper changed one character`);
    assert.throws(() => builder.linkedNotices(builder.LINKED_IN_TEXT.map((s) => (s.name === entry.name ? { ...s, text: edText } : s))),
      /pinned sha256 .* does not match/, `${entry.name}: a licence text edited by one character is refused`);
    const edPin = `${entry.sha256.slice(0, -1)}${entry.sha256.endsWith('0') ? '1' : '0'}`;
    assert.throws(() => builder.linkedNotices(builder.LINKED_IN_TEXT.map((s) => (s.name === entry.name ? { ...s, sha256: edPin } : s))),
      /pinned sha256 .* does not match/, `${entry.name}: a pin edited by one character is refused`);
  }
  builder.linkedNotices(); // the pinned copy ships: it passes its own pins
});

console.log(`third-party-notices-check: ${passed} passed`);
