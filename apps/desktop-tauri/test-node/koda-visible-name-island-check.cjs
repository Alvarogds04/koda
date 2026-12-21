'use strict';
/* Koda 0.1 T2 (human: «Vamosa a cerrar esta version cambiar el nombre del repo por Koda…»; «Todo se llama Koda, repo nuevo desde 0.1»; «Solo lo visible»).
   The VISIBLE product name is «Koda» in the island, chat, toasts and notices. Real layout (island-geometry-harness), dark AND light.
   Scans every text node (outside script/style) + aria-label/title/placeholder/alt/data-tip/aria-description/aria-roledescription/value + document.title
   and FAILS on /abito/i, except ALLOW (exact strings that are never product copy: user/gateway data). Internal ids/classes/files stay «abito». */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED koda-visible-name-island-check: no playwright — NOT a pass'); process.exit(0); }

// Exact tokens only (removed from a string before testing it): fixture project names (user data) and the model id (comes from the user's gateway). Nothing else.
const ALLOW = new Set(['abito-web', 'abito-docs', 'Abito-gpt']);
// K3-15 T5c (S6, human 9-dic: «que si le doy abito bot me ponga una lista los disponibles… para que en el chat haga el
// @finanzas», ODD L16 «el menú dice «Abitobot ›»»): ONE visible product copy is approved with the word — the composer's «+»
// submenu entry — and it is allowed as an EXACT string only, never as a prefix and never as a wildcard. Anything else that
// says «Abito…» («Abitobots», «Abitobot» alone, «Abitobot ›x», any aria-label that merely starts with it) still fails: the
// NEGATIVE test at the bottom of this check proves it, string by string. The mention tokens of the same feature («@finanzas»)
// are the model's own slugs, so they never carry the word at all.
const EXACT = new Set(['Abitobot ›']);
const SCAN = cfg => {
  const allow = new Set((cfg && cfg.allow) || []), exact = new Set((cfg && cfg.exact) || []);
  const out = [], seen = new Set();
  const add = (kind, text) => {
    if (exact.has(String(text).trim())) return; // the one approved visible copy, matched WHOLE — never a substring
    let t = text;
    for (const a of allow) t = t.split(a).join('');
    if (!/abito/i.test(t)) return;
    const k = kind + '|' + text;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ kind, text: text.trim().slice(0, 100) });
  };
  const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) { const p = n.parentElement; if (!p || /^(SCRIPT|STYLE)$/.test(p.tagName)) continue; add('text', n.nodeValue); }
  for (const el of document.querySelectorAll('*')) for (const a of ['aria-label', 'title', 'placeholder', 'alt', 'data-tip', 'aria-description', 'aria-roledescription', 'value']) { const v = el.getAttribute(a); if (v) add('attr:' + a, v); }
  add('document.title', document.title || '');
  return out;
};
const click = async (page, sel) => { const bb = await (await page.$(sel)).boundingBox(); await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.waitForTimeout(300); };
const SCENES = [
  ['inicio', {}, async () => {}],
  ['agentes', {}, async p => click(p, '#nusa-next')],
  ['avisos', {}, async p => { await click(p, '#nusa-next'); await click(p, '#nusa-next'); }],
  ['pregunta', { question: 'plain' }, async () => {}],
  ['permiso', { question: 'approvalPi' }, async () => {}],
  ['terminó', { finishedCard: 'pi', sessions: [], quick: true }, async () => {}],
  ['puente', { bridgeCard: true, sessions: [] }, async () => {}],
  ['motor caído', { engine: 'down' }, async () => {}],
  ['sin cuenta', { engine: 'account' }, async () => {}],
  ['compacta', {}, async p => { await p.evaluate(() => window.__islandSetState('compact')); await p.waitForTimeout(900); }],
  ['toast en el disco', { question: 'plain' }, async p => { await p.evaluate(() => window.__islandSetState('compact')); await p.waitForTimeout(900); }],
  ['recibida', { question: 'plain' }, async p => { await p.waitForTimeout(2600); await click(p, '#question-options .q-option'); await p.waitForTimeout(500); }],
  ['chat', {}, async p => {
    await p.evaluate(() => window.__islandSetView('chat', 504, 460)); await p.waitForTimeout(900);
    const input = await p.$('#chat-input'); if (input) { await input.fill('hola'); await p.keyboard.press('Enter'); await p.waitForTimeout(900); }
    // K3-15 T5c: the inline mention picker's rows are on screen too (typed trigger, no send)
    if (input) { await input.fill('dale @'); await p.waitForTimeout(400); }
  }],
  // K3-15 T5c: the «Abitobot ›» panel, open, with its filter field and the model's bots as rows
  ['chat panel de bots', {}, async p => {
    await p.evaluate(() => window.__islandSetView('chat', 504, 460)); await p.waitForTimeout(900);
    await click(p, '#chat-plus'); await click(p, '[data-menu-id="bot"]');
  }],
];
(async () => {
  const hits = new Map(); let titles = {};
  for (const theme of ['dark', 'light']) for (const [name, sc, act] of SCENES) {
    const r = await H.open({ sessions: [], ...sc, theme });
    try {
      await r.page.waitForTimeout(900); await act(r.page);
      for (const h of await r.page.evaluate(SCAN, { allow: [...ALLOW], exact: [...EXACT] })) { const k = h.kind + '|' + h.text; hits.set(k, { ...h, where: [...(hits.get(k)?.where || []), `${name}/${theme}`] }); }
      if (name === 'inicio' && theme === 'dark') titles = await r.page.evaluate(() => ({
        doc: document.title,
        toggle: document.getElementById('island-toggle').textContent.trim(),
        text: document.body.innerText,
        field: [...document.querySelectorAll('[placeholder]')].map(e => e.getAttribute('placeholder')),
      }));
    } finally { await r.close(); }
  }
  const list = [...hits.values()];
  assert.equal(list.length, 0, `visible «Abito» left (${list.length}):\n` + list.map(h => `  ${h.kind}: «${h.text}» [${h.where.join(', ')}]`).join('\n'));
  // targeted: the main titles read «Koda»
  assert.equal(titles.doc, 'Koda', 'document.title');
  assert.equal(titles.toggle, 'Abrir Koda', 'island toggle');
  assert.match(titles.text, /Koda · en reposo/, 'Inicio sub-line «Koda · en reposo»');
  const r = await H.open({ sessions: [], theme: 'dark' });
  try {
    await r.page.waitForTimeout(900);
    // welcome-home: the Inicio has no ask field (no placeholder anywhere); its visible name is the state line and the dock's labels
    // scoped to the Inicio panel: the chat's «Escribí…» textarea and the question's free-text field exist in the page, hidden by opacity/visibility
    const ph = await r.page.evaluate(() => [...document.querySelectorAll('#nusa-panel [placeholder], #nusa-panel input, #nusa-panel textarea')].map(e => e.getAttribute('placeholder')));
    assert.deepEqual(ph, [], `no ask field in the Inicio: ${JSON.stringify(ph)}`);
    const names = await r.page.evaluate(() => [...document.querySelectorAll('#nusa-panel .nusa-dock button')].map(b => b.getAttribute('aria-label')));
    assert.ok(names.includes('Conversar con Koda') && !names.some(n => /abito/i.test(n)), `the dock speaks Koda: ${JSON.stringify(names)}`);
  } finally { await r.close(); }
  // ── K3-15 T5c: the ONE approved copy is allowed EXACTLY, and the allowance never widens ─────────────────────────────
  // Proves the other half of the exception in the same scanner the scenes above use: every neighbouring spelling of the
  // product word is still a hit, and the only string that is not is «Abitobot ›» itself.
  {
    const r = await H.open({ sessions: [], theme: 'dark' });
    try {
      await r.page.waitForTimeout(900);
      await r.page.evaluate(() => {
        const host = document.createElement('div');
        host.id = 'name-probe';
        for (const text of ['Abitobots', 'Abitobot', 'Abitobot ›x', 'x Abitobot ›', 'Abitobot  ›']) { const span = document.createElement('span'); span.textContent = text; host.append(span); }
        const same = document.createElement('button');
        same.setAttribute('aria-label', 'Abitobot ›'); // the same approved string, in an attribute
        const near = document.createElement('span');
        near.setAttribute('title', 'Mencionar un Abitobot'); // a name that merely STARTS with it
        host.append(same, near);
        document.body.append(host);
      });
      const hits = await r.page.evaluate(SCAN, { allow: [...ALLOW], exact: [...EXACT] });
      const found = hits.map(h => `${h.kind}|${h.text}`);
      for (const bad of ['text|Abitobots', 'text|Abitobot', 'text|Abitobot ›x', 'text|x Abitobot ›', 'text|Abitobot  ›', 'attr:title|Mencionar un Abitobot']) {
        assert.ok(found.includes(bad), `the negative case «${bad}» is STILL caught: the allowance is not a prefix or a wildcard`);
      }
      assert.ok(!found.includes('attr:aria-label|Abitobot ›'), 'the exact approved copy is allowed in an attribute too, and only it');
      assert.deepEqual(found.sort(), ['attr:title|Mencionar un Abitobot', 'text|Abitobot', 'text|Abitobot  ›', 'text|Abitobot ›x', 'text|Abitobots', 'text|x Abitobot ›'],
        `nothing else is caught and nothing else is allowed: ${JSON.stringify(found)}`);
    } finally { await r.close(); }
  }
  console.log('koda-visible-name-island-check: ok');
})().catch(e => { console.error(e.message || e); process.exit(1); });
