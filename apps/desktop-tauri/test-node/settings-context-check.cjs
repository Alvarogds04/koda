'use strict';
// #487: the «Contexto de la ventana activa» switch on the Chat page: off by default, one closed
// prefs_action per change, untrusted clicks send nothing, and the settings guard knows the action.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { dom, all, text } = require('./settings-accounts-check.cjs');
(async () => {
  dom();
  const base = path.resolve(__dirname, '../frontend/vendor/coucou/hub');
  const { renderChatSettings } = await import(pathToFileURL(path.join(base, 'chat.js')));
  const V = require('../frontend/settings-view.js'), C = require('../frontend/chat-view.js');
  const calls = []; let live = true, on = false, capture = false, available = false, captureFile, ui;
  // K3-09 M6a-3: the capture-switch reply is the ONLY source of the closed publication status (`windowCaptureFile`);
  // `captureFile` left undefined is a snapshot with no status yet, as when Settings has just opened.
  const prefsView = () => ({ windowContext: on, liveContext: live, windowCapture: capture, windowContextAvailable: available });
  const invoke = async (cmd, { payload: p }) => {
    calls.push([cmd, p]);
    if (cmd === 'prefs_action' && p.action === 'set_window_context') { on = p.window_context; return prefsView(); }
    if (cmd === 'prefs_action' && p.action === 'set_live_context') { live = p.live_context; return prefsView(); }
    if (cmd === 'prefs_action' && p.action === 'set_window_capture') { capture = p.window_capture; return captureFile === undefined ? prefsView() : { ...prefsView(), windowCaptureFile: captureFile }; }
    if (cmd === 'prefs_action') return prefsView();
    if (cmd === 'secret_action') return { present: false };
    return {};
  };
  ui = await renderChatSettings({ invoke, V, C, listen: async () => () => {}, timers: { setTimeout: () => 1, clearTimeout() {} } });
  await ui.settled();
  const section = all(ui).find(e => e.tagName === 'section' && text(e).includes('Contexto de la ventana activa'));
  assert(section, 'section present');
  assert(text(section).includes('extensión de GNOME no está disponible'), 'missing extension is stated honestly');
  assert(text(section).includes('sh apps/desktop-tauri/gnome-extension/install.sh'), 'exact installation command');
  assert(text(section).includes('gnome-extensions enable abito-context@abito'), 'explicit enable command');
  assert(text(section).includes('cerrar sesión'), 'Wayland first installation requires logout/login');
  const sw = all(section).find(e => e.tagName === 'button' && String(e.className).includes('switch'));
  assert(sw && !sw.disabled, 'switch present and enabled once prefs are known');
  assert(!String(sw.className).includes('on') && sw.attrs['aria-checked'] !== 'true', 'off by default');
  calls.length = 0; sw.fire('click', false); await ui.settled();
  assert.deepEqual(calls, [], 'an untrusted click sends nothing');
  sw.fire('click'); await ui.settled();
  assert.deepEqual(calls.splice(0), [['prefs_action', { action: 'set_window_context', window_context: true }]]);
  const again = all(ui).find(e => e.tagName === 'button' && String(e.className).includes('switch') && all(section).includes(e));
  again.fire('click'); await ui.settled();
  assert.deepEqual(calls.splice(0), [['prefs_action', { action: 'set_window_context', window_context: false }]]);
  assert(all(section).some(e => e.attrs.role === 'tooltip' && e.textContent.includes('título')), '0.2.1 S7: the privacy copy that says what is read is an ⓘ');
  // S5 (#503): the «Contexto en vivo» row lives INSIDE the «ventana activa» section (id chat-window-context): ON by default.
  assert.equal(section.attrs.id, 'chat-window-context', 'the section keeps its movable id');
  assert(text(section).includes('Contexto en vivo') && text(section).includes('solo lectura') && text(section).includes('No hace consultas nuevas'), 'copy says read-only and no new requests');
  const switches = () => all(ui).filter(e => e.tagName === 'button' && String(e.className).includes('switch') && all(section).includes(e));
  assert.equal(switches().length, 3, 'window switch + live switch + capture switch');
  const live1 = switches()[1];
  assert(!live1.disabled, 'live switch enabled');
  assert(live1.attrs['aria-checked'] === 'true' || String(live1.className).includes('on'), 'ON by default');
  calls.length = 0; live1.fire('click', false); await ui.settled();
  assert.deepEqual(calls, [], 'an untrusted click sends nothing');
  live1.fire('click'); await ui.settled();
  assert.deepEqual(calls.splice(0), [['prefs_action', { action: 'set_live_context', live_context: false }]]);
  switches()[1].fire('click'); await ui.settled();
  assert.deepEqual(calls.splice(0), [['prefs_action', { action: 'set_live_context', live_context: true }]]);
  // K2-06 S3: «Dejar que Koda vea mi ventana» — the capture tool's switch, OFF by default, in the same section.
  assert(text(section).includes('Dejar que Koda vea mi ventana'), 'the capture switch is named as the tool message says');
  assert(text(section).includes('captura') && text(section).includes('30 minutos'), 'copy says it captures one window and asks for 30 minutes');
  const cap = switches()[2];
  assert(!cap.disabled, 'capture switch enabled once prefs are known');
  assert(cap.attrs['aria-checked'] !== 'true' && !String(cap.className).includes(' on'), 'capture OFF by default');
  calls.length = 0; cap.fire('click', false); await ui.settled();
  assert.deepEqual(calls, [], 'an untrusted click sends nothing');
  cap.fire('click'); await ui.settled();
  assert.deepEqual(calls.splice(0), [['prefs_action', { action: 'set_window_capture', window_capture: true }]]);
  switches()[2].fire('click'); await ui.settled();
  assert.deepEqual(calls.splice(0), [['prefs_action', { action: 'set_window_capture', window_capture: false }]]);
  ui.dispose();
  available = true;
  ui = await renderChatSettings({ invoke, V, C, listen: async () => () => {}, timers: { setTimeout: () => 1, clearTimeout() {} } });
  await ui.settled();
  assert(text(ui).includes('extensión de GNOME está disponible'), 'available state is explicit');
  assert(!text(ui).includes('sh apps/desktop-tauri/gnome-extension/install.sh'), 'do not offer installation when already available');
  assert(text(ui).includes('no se captura la URL'), 'do not promise unsupported URL capture');
  // K3-09 M6a-3 (R1-001): the note beside the capture switch repeats ONLY the closed status the switch's reply carried.
  // Publication is not implied by the preference (Windows and an existing file that is not ours refuse), so the sentence
  // is conditional: a status says exactly what it says, and no status promises no delivery at all.
  const NEUTRAL = 'solo si Koda pudo dejarle el archivo de conexión';
  const LEFT = 'Koda dejó el archivo para el motor';
  const RESTART = 'reinicia su servicio para usar la captura de ventana';
  const REFUSAL = 'Koda no pudo dejar el archivo para el motor (unsupported)';
  const ctx = all(ui).find(e => e.attrs.id === 'chat-window-context');
  assert(ctx, 'the window-context section is the one that holds the note');
  const t = () => text(ctx);
  const capNow = () => all(ctx).filter(e => e.tagName === 'button' && String(e.className).includes('switch'))[2];
  // (1) just opened: no status in the snapshot ⇒ one neutral sentence, nothing claims the file was left for the engine.
  assert(t().includes(NEUTRAL), 'no status: the note is the neutral sentence');
  assert(!t().includes(LEFT) && !t().includes(RESTART), 'no status: nothing claims the engine already has the file');
  // (3) published / unchanged ⇒ the file IS there, and the engine reads it at ITS start: restart sentence, no neutral.
  for (const ok of ['published', 'unchanged']) {
    captureFile = ok; capNow().fire('click'); await ui.settled();
    assert(t().includes(LEFT) && t().includes(RESTART), ok + ': the note repeats the restart sentence');
    assert(!t().includes(NEUTRAL), ok + ': no neutral fallback beside a real status');
  }
  // (2) refused:<code> ⇒ the code is shown and nothing promises the restart would make capture work.
  captureFile = 'refused:unsupported'; capNow().fire('click'); await ui.settled();
  assert(t().includes(REFUSAL), 'refused: the family and the code are shown');
  assert(!t().includes(LEFT) && !t().includes(RESTART), 'refused: nothing promises the restart will work');
  // (4) disabled ⇒ nothing about the engine at all (turning the switch off published nothing).
  captureFile = 'disabled'; capNow().fire('click'); await ui.settled();
  assert(!t().includes(NEUTRAL) && !t().includes(LEFT) && !t().includes('no llegará al motor'), 'disabled: the note says nothing about the engine');
  ui.dispose();
  const guard = fs.readFileSync(path.resolve(__dirname, '../frontend/settings-app.js'), 'utf8');
  assert(guard.includes('set_window_context') && guard.includes("typeof args.payload.window_context !== 'boolean'"), 'exact guard in settings-app.js');
  assert(guard.includes('set_live_context') && guard.includes("typeof args.payload.live_context !== 'boolean'"), 'exact guard for the live switch');
  assert(guard.includes('set_window_capture') && guard.includes("typeof args.payload.window_capture !== 'boolean'"), 'exact guard for the capture switch');
  console.log('settings-context-check ok');
})().catch(e => { console.error(e); process.exit(1); });
