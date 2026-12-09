'use strict';
/* #306 — the settings panel's PURE view-model (no DOM, no IPC, no network, no secrets).
   Three sections: providers (accounts and sign-in through the island agent), connectors
   (persisted state, read-only) and general (sound, system motion, global shortcut).
   Every state is icon + at most one word (docs/desktop-visual-language.md §3); a problem
   is never hidden. Loaded as a classic script (window.AbitoSettings) and by
   test-node/settings-view-check.cjs through `module.exports`. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AbitoSettings = Object.freeze(api);
})(typeof self !== 'undefined' ? self : this, () => {
  // ---- screens ------------------------------------------------------------------------------------------------
  // Copied from gentle-dot (MIT): one icon button per screen in the chat header; each screen COVERS the chat
  // body with a title, a close button and a one-line hint. Opening one closes the others.
// #442: four tabs, General first; #440 keeps the design's copy diet. K2-05 U5c (L72): the
  // «Modelos» tab is gone — the engine owns the model, Ajustes does not choose it.
  const TABS = Object.freeze([
    Object.freeze({ id: 'general', title: 'General', icon: 'gear', label: 'General', hint: '' }),
    Object.freeze({ id: 'accounts', title: 'Conexiones', icon: 'plug', label: 'Conexiones', hint: '' }),
    // K2-13 T6b-3 (S7/S10): «Minikodas» is where the Telegram account is connected and the transcription is chosen. The
    // section lives in its own card (minikodas-settings.js), so this tab owns it and nothing else.
    Object.freeze({ id: 'minikodas', title: 'Minikodas', icon: 'chip', label: 'Minikodas', hint: '' }),
    Object.freeze({ id: 'pills', title: 'Blobs', icon: 'ring', label: 'Blobs', hint: '' }),
    Object.freeze({ id: 'appearance', title: 'Apariencia', icon: 'eye', label: 'Apariencia', hint: '' }),

  ]);
  const tabById = id => TABS.find(x => x.id === id) || null;
  // S8: Cuentas + Conectores are ONE tab now. #442 T7.4: Especialistas merged into Blobs.
  // Old ids (deep links, probe seam) resolve through this table.
  const TAB_ALIASES = Object.freeze({ connectors: 'accounts', specialists: 'pills' });
  // Ajustes -> Conexiones owns the FAKE services group; no other tab shows it.
  const servicesGroupVisible = id => tabAlias(id) === 'accounts';
  const tabAlias = id => (Object.prototype.hasOwnProperty.call(TAB_ALIASES, id) ? TAB_ALIASES[id] : (tabById(id) ? id : null));
  // Tablist keyboard (WAI-ARIA): arrows wrap, Home/End jump. Returns the id to focus, or null for any other key.
  function tabKeyTarget(current, key) {
    const at = TABS.findIndex(x => x.id === current);
    if (at < 0) return null;
    if (key === 'ArrowRight' || key === 'ArrowDown') return TABS[(at + 1) % TABS.length].id;
    if (key === 'ArrowLeft' || key === 'ArrowUp') return TABS[(at - 1 + TABS.length) % TABS.length].id;
    if (key === 'Home') return TABS[0].id;
    if (key === 'End') return TABS[TABS.length - 1].id;
    return null;
  }

  // ---- connection to the island agent (the daemon) ------------------------------------
  const CONNECTION = Object.freeze({
    no_daemon: ['Sin motor', 'plug-off', 'faint', 'Koda no encuentra el motor (jesscore) en marcha; sin él no hay chat, cuentas ni proveedores. Revisá que jesscore esté instalado y arrancado.'],
    lost: ['Motor caído', 'triangle', 'red', 'Se perdió la conexión con el motor.'],
    bad_session: ['Sesión no válida', 'triangle', 'red', 'El archivo de sesión del motor no es de fiar (permisos o formato); no se usó.'],
    refused: ['Motor no responde', 'triangle', 'red', 'El motor rechazó o no completó la conexión.'],
  });
  // K3-09 M5c (U1): «Reintentar» is the closed `refresh` of the agent connection (it connects at once when the connection
  // is down, `settingshost::agent_action`); the keeper keeps its own schedule and sees the connection when it lands.
  const RETRY = Object.freeze({ label: 'Reintentar', aria: 'Reintentar la conexión con el motor ahora' });
  const retryPayload = () => ({ action: 'refresh' });
  // `retry_in` comes from the Rust keeper: the whole seconds to its next attempt. Anything else is not a countdown.
  const countdown = state => (state && Number.isInteger(state.retry_in) && state.retry_in >= 0 && state.retry_in <= 3600 ? state.retry_in : null);
  const CONNECT_WAIT_MS = 4000; // how long the page may show «Conectando» before it stops waiting for a first state
  function connectionView(state) {
    // No state at all = the engine has not answered yet. That is a WAIT, not «Sin motor»: saying the engine is
    // missing before it was even asked made every first open look broken. Nothing is known yet, so there is no cause to
    // state: `cause` stays empty and the pinned sentence stands on its own.
    //
    // K3-15 T8b (native review R2-001): `cause` is a FIELD of this view, filled from the ONE CONNECTION map, and the
    // announced sentence is built from it (`${word}: ${cause}`) — so a surface that shows the cause as a line next to the
    // word reads it here and nobody has to parse a formatted aria to find it. The arias stay byte for byte what Ajustes,
    // its banner and the tests already read.
    if (state === null || state === undefined || (state && state.connection === 'connecting')) {
      return { kind: 'connecting', word: 'Conectando', icon: 'ring', tone: 'live', cause: '', aria: 'Conectando con el motor del agente.' };
    }
    const c = state && state.connection;
    // K2-05 boot order = Gentle Dot (ChatSurface statusText; the daemon answers before its engine is ready):
    // a connected daemon whose engine starts or restarts is a WAIT said in Spanish, never «Sin motor».
    // kind `no_daemon` + `starting: true`: the Ajustes banner (vendor hub/accounts.js) gives `no_daemon` its
    // quiet «○» look and the red «✗» to every other kind; `starting` tells this one apart.
    if (c === 'connected' && state.engine === 'starting') {
      const cause = 'Koda está arrancando… abriendo tu conversación.';
      return { kind: 'no_daemon', starting: true, word: 'Arrancando…', icon: 'ring', tone: 'live', cause, aria: `Arrancando…: ${cause}` };
    }
    // K3-09 M5c (U1): a restart is its own word (the human pressed «Reiniciar», or the engine restarted by itself).
    if (c === 'connected' && state.engine === 'restarting') {
      const cause = 'El motor se está reiniciando…';
      return { kind: 'no_daemon', starting: true, word: 'Reiniciando…', icon: 'ring', tone: 'live', cause, aria: `Reiniciando…: ${cause}` };
    }
    // K3-09 M5c (U1): the engine answered and then stopped (or says it is unavailable): not a wait, so «Reintentar».
    if (c === 'connected' && (state.engine === 'stopped' || state.engine === 'unavailable')) {
      const cause = 'El motor se detuvo; probá reintentar.';
      return { kind: 'lost', word: 'Motor detenido', icon: 'triangle', tone: 'red', cause, aria: `Motor detenido: ${cause}`, retry: RETRY };
    }
    if (c === 'connected') return null;
    const missing = c === 'no_daemon' && state.last_error && state.last_error.code;
    if (missing === 'node_missing' || missing === 'pi_missing') {
      const word = missing === 'node_missing' ? 'Falta Node.js' : 'Falta el motor de Koda';
      // K2-05 (S1, S4): the engine is Koda's own, bundled — never named Pi. The detail is the daemon host's
      // incomplete-install sentence (daemonhost.rs failure_sentence(PiMissing)), never npm advice: the user never
      // installs an engine by hand. The code stays `pi_missing`.
      const cause = missing === 'node_missing' ? 'instalalo desde nodejs.org.' : 'La instalación de Koda está incompleta: falta el motor propio de Koda; volvé a instalar Koda.';
      return { kind: c, word, icon: 'plug-off', tone: 'faint', cause, aria: `${word}: ${cause}` };
    }
    // K2-02 D1: Koda's own runtime folder is present but broken (daemonhost BUNDLED_RUNTIME_INVALID_SENTENCE).
    if (missing === 'bundled_runtime_invalid') {
      const cause = 'La instalación de Koda está dañada: volvé a instalar Koda.';
      return { kind: c, word: 'Instalación dañada', icon: 'plug-off', tone: 'faint', cause, aria: `Instalación dañada: ${cause}` };
    }
    const secs = countdown(state);
    // K3-09 M5c (U1): a lost connection the keeper is already retrying reads as a wait with its countdown.
    if (c === 'lost' && secs !== null) {
      const word = `Reconectando… ${secs} s`, cause = `Se perdió la conexión con el motor; reintento automático en ${secs} s.`;
      return { kind: 'lost', word, icon: 'ring', tone: 'live', cause, aria: `${word}: ${cause}`, retry: RETRY };
    }
    const row = Object.prototype.hasOwnProperty.call(CONNECTION, c) ? CONNECTION[c] : CONNECTION.no_daemon;
    const more = c === 'no_daemon' && secs !== null ? ` Reintento automático en ${secs} s.` : '';
    const cause = `${row[3]}${more}`;
    return { kind: c in CONNECTION ? c : 'no_daemon', word: row[0], icon: row[1], tone: row[2], cause, aria: `${row[0]}: ${cause}`, retry: RETRY };
  }
  // K3-15 T8 (S10, T8b/R2-001): a connection state's cause, as the field the view already carries.
  function connectionCause(state) {
    const view = connectionView(state);
    return view && typeof view.cause === 'string' ? view.cause : '';
  }
  // Island status-row deep links (abito:settings-select) -> the section id inside Ajustes -> Conexiones.
  const PI_SECTIONS = Object.freeze({ 'accounts:agentes': 'connections-agents', 'accounts:motor': 'daemon-restart', 'accounts:proveedores': 'provider-list' });
  const connected = state => !!state && state.connection === 'connected';

  // ---- Ajustes → Conexiones: the Motor row (closed shape, OUR words only) --------------------
  // The engine never writes this panel (and #305's `portal_rejected` wording belongs to that worker — nothing here ever
  // renders it). K3-09 M6a-2 (native review lineage review-a2ceee41f20023a8): Koda does not start, stop or relaunch the
  // engine — it is a service of its own — so there is NO restart control and NO restart verdict anywhere in this page or
  // in the vendored hub. What the Motor row owns is its three words; the only action next to it is the one the
  // connection already has, «Reintentar» (`retryPayload`, the closed `refresh`).
  const MOTOR_ROW = Object.freeze({ title: 'Motor', rowTitle: 'Motor local', rowSub: 'Último estado conocido' });
  function motorRowView() {
    return { title: MOTOR_ROW.title, rowTitle: MOTOR_ROW.rowTitle, rowSub: MOTOR_ROW.rowSub };
  }

  // ---- providers / accounts --------------------------------------------------------------
  const METHOD_ORDER = ['api_key', 'oauth'];
  function providerOf(state, id) {
    return ((state && state.providers) || []).find(p => p.id === id) || null;
  }
  function loginMethods(state, accountId) {
    const account = ((state && state.accounts) || []).find(a => a.accountId === accountId);
    if (!account || account.local === true) return [];
    const provider = providerOf(state, account.provider);
    const offered = provider ? provider.methods : [];
    return METHOD_ORDER.filter(m => offered.includes(m));
  }
  function accountRows(state) {
    const accounts = (state && state.accounts) || [];
    const profiles = (state && state.profiles) || { profiles: [], active: null };
    const activeProfile = (profiles.profiles || []).find(p => p.id === profiles.active) || null;
    return accounts.map(a => {
      const provider = providerOf(state, a.provider);
      const active = !!activeProfile && activeProfile.provider === a.provider;
      const inUse = (profiles.profiles || []).some(p => p.provider === a.provider);
      const local = a.local === true;
      const signedIn = a.configured === true;
      const actions = [];
      if (!local && loginMethods(state, a.accountId).length) actions.push('login');
      if (!local && signedIn) actions.push('logout');
      if (!inUse) actions.push('remove');
      const chips = local ? [{ icon: 'lock', text: 'local' }] : [];
      return {
        accountId: a.accountId, label: a.label, providerName: provider ? provider.name : a.provider, local, active, chips, actions,
        state: signedIn || local ? { word: '', icon: '', tone: 'go' } : { word: 'Sin sesión', icon: 'plug-off', tone: 'faint' },
      };
    });
  }
  const SAFE_LABEL = s => typeof s === 'string' && !/[\u0000-\u001f\u007f-\u009f]/.test(s);
  function createValidity(state, providerId, label) {
    const no = (word = '') => ({ ok: false, word });
    if (!connected(state) || !providerOf(state, providerId)) return no();
    if (typeof label !== 'string' || !label.trim()) return no();
    if (!SAFE_LABEL(label)) return no('No válido');
    if (Array.from(label).length > 80) return no('Muy largo');
    return { ok: true, word: '' };
  }

  // ---- sign-in: secrets ---------------------------------------------------------------------------
  const KEYLIKE = /\b(api[\s_-]?key|key|token|secret|password|passphrase|contrase(?:ñ|n)a|clave|credencial|credential)\b/i;
  function maskInput(prompt) {
    if (!prompt || typeof prompt !== 'object') return true; // no data = mask (the safe default)
    if (prompt.secret === true) return true;
    if (KEYLIKE.test(String(prompt.message || ''))) return true;
    return /^(sk|pk|ghp|xox|AIza)[-_.]/i.test(String(prompt.placeholder || ''));
  }
  function promptView(prompt) {
    if (!prompt || typeof prompt !== 'object') return null;
    const control = prompt.kind === 'select' && Array.isArray(prompt.options) && prompt.options.length ? 'select' : prompt.kind === 'confirm' ? 'confirm' : 'input';
    return {
      flowId: String(prompt.flowId || ''), promptId: String(prompt.promptId || ''), control,
      message: String(prompt.message || ''), masked: control === 'input' && maskInput(prompt), placeholder: String(prompt.placeholder || ''),
      options: control === 'select' ? prompt.options.map(o => ({ id: String(o.id), label: String(o.label || o.id) })) : [],
    };
  }
  const MAX_REPLY = 4096;
  function replyValid(value) {
    return typeof value === 'string' && value.trim().length > 0 && Array.from(value).length <= MAX_REPLY && !/[\u0000-\u001f\u007f]/.test(value);
  }
  // #421: the sign-in URL is engine data. Same rules as the host open_chat_url validator
  // (desktop.rs validated_web_url): <= 2000 chars, no whitespace/control, credential-free, https only (an existing pin: plain http is not a login link; stricter than the host).
  function safeWebUrl(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 2000 || /[\s\u0000-\u001f\u007f-\u009f]/.test(raw)) return null;
    let u; try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
    return u.href;
  }
  function eventView(ev) {
    if (!ev || typeof ev !== 'object') return null;
    const raw = typeof ev.url === 'string' && ev.url ? ev.url : typeof ev.verificationUri === 'string' ? ev.verificationUri : '';
    const link = safeWebUrl(raw);
    return { message: String(ev.message || ''), instructions: String(ev.instructions || ''), userCode: String(ev.userCode || ''), link, linkRejected: !!raw && !link };
  }
  function flowOutcome(last) {
    if (!last || typeof last !== 'object') return null;
    if (last.ok === true) return { word: 'Conectada', icon: 'check', tone: 'go' };
    if (last.cancelled === true) return { word: 'Cancelado', icon: 'cross', tone: 'faint' };
    return { word: 'No se pudo', icon: 'triangle', tone: 'red' };
  }

  // ---- connectors (persisted, read-only) ---------------------------------------------------------------
  const CONNECTOR_STATUS = Object.freeze({
    connected: ['', '', 'go'], failed: ['Falló', 'triangle', 'red'], disabled: ['Apagado', 'plug-off', 'faint'],
    needs_setup: ['Falta configurar', 'info', 'sun'],
  });
  // T7.2 copy diet: the services state line is gone (the design draws no note under Servicios).
  function connectorsView(state) {
    const c = (state && state.connectors) || { state: 'loading', items: [] };
    if (c.state === 'unavailable') return { kind: 'unavailable', word: 'No disponible', icon: 'plug-off', tone: 'faint', aria: 'No disponible: el motor no tiene conectores configurados.' };
    if (c.state === 'failed') return { kind: 'failed', word: 'Sin datos', icon: 'triangle', tone: 'red', aria: 'Sin datos: no se pudieron leer los conectores.' };
    if (c.state !== 'ready' && state && state.connection && state.connection !== 'connected' && state.connection !== 'connecting') {
      const cv = connectionView(state); // no live engine: waiting forever would be a lie
      if (cv) return { kind: 'no_engine', word: cv.word, icon: cv.icon, tone: cv.tone, aria: cv.aria };
    }
    if (c.state !== 'ready') return { kind: 'loading', word: '', icon: 'ring', tone: 'live', aria: 'Leyendo conectores' };
    const items = (c.items || []).map(i => {
      const row = Object.prototype.hasOwnProperty.call(CONNECTOR_STATUS, i.status) ? CONNECTOR_STATUS[i.status] : ['Desconocido', 'info', 'faint'];
      return { id: i.id, label: i.label, word: row[0], icon: row[1], tone: row[2], sends: i.mode === 'read_and_send' };
    });
    return { kind: 'ready', items, empty: items.length === 0 };
  }

  // ---- general --------------------------------------------------------------------------------------------
  const soundDefault = () => true; // sound is ON by default (human decision); the stored preference, if any, wins

  // ---- #380: the theme, a closed shape the panel can render -------------------------------------------------
  // Exactly three choices. The saved mode is the truth; anything the host cannot persist
  // (an old file, a damaged value) reads as «system», so the panel never offers a fourth
  // theme. Labels are ours (Spanish, voseo-free nouns), never taken from any payload.
  const THEME_MODES = Object.freeze(['system', 'light', 'dark']);
  const THEME_LABELS = Object.freeze({ system: 'Sistema', light: 'Claro', dark: 'Oscuro' });
  const THEME_ARIA = Object.freeze({
    system: 'Tema: sigue el sistema. Cambia cuando tu computadora cambia de claro u oscuro.',
    light: 'Tema: claro. Fijo, no sigue al sistema.',
    dark: 'Tema: oscuro. Fijo, no sigue al sistema.',
  });
  function themeView(prefs) {
    const saved = prefs && typeof prefs === 'object' && typeof prefs.theme === 'string' ? prefs.theme : undefined;
    const mode = THEME_MODES.includes(saved) ? saved : 'system';
    return {
      mode,
      options: THEME_MODES.map(id => ({ id, label: THEME_LABELS[id], selected: id === mode, aria: THEME_ARIA[id] })),
      aria: THEME_ARIA[mode],
    };
  }
  function generalView(input) {
    const i = input || {};
    const h = i.hotkey || null;
    const hotkey = !h ? null : {
      combo: String(h.combo || ''), enabled: h.enabled !== false, status: String(h.status || ''),
      backend: h.backend === 'portal' ? 'portal' : (h.backend === 'gnome' ? 'gnome' : (h.backend === 'win32' ? 'win32' : (h.backend === 'macos' ? 'macos' : 'x11'))),
      backendLabel: h.backend === 'portal' ? 'Atajo del sistema' : h.backend === 'gnome' ? 'Atajo de GNOME' : (h.backend === 'win32' ? 'Atajo de Windows' : h.backend === 'macos' ? 'Atajo de macOS' : (h.limited ? 'Atajo limitado (X11)' : 'Atajo de X11')),
      effective: typeof h.effective === 'string' ? h.effective : '',
      note: h.backend === 'gnome' ? (h.status === 'taken' ? 'Esa combinación ya la usa GNOME u otro atajo: elegí otra.' : 'Funciona sin pedir confirmación; podés cambiarla acá.')
        : h.portal_note === 'permission_denied' ? 'Rechazaste el permiso del sistema, por eso usa el atajo limitado.'
        : h.portal_note === 'unsupported' ? 'El portal del sistema no respondió o no pudo registrarlo.' : '',
    };
    return {
      sound: { on: i.sound === true, gain: typeof i.gain === 'number' && Number.isFinite(i.gain) && i.gain >= 0 && i.gain <= 0.2 ? i.gain : 0.12 },
      // motionOverride true (the default) = animate: the system preference is NOT honored
      motion: { respectSystem: i.motionOverride === false },
      hotkey,
    };
  }

  // T6.3 #434: the volume control is a slider (design ajustes-ventana-general-*). The percent
  // shown is the position inside the 0..0.2 range: the design's «60%» is exactly the 0.12 default.
  function gainPercent(gain) {
    return typeof gain === 'number' && Number.isFinite(gain) && gain >= 0 && gain <= 0.2
      ? Math.round((gain / 0.2) * 100)
      : 60; // the same default generalView models (0.12)
  }

  // T6.3 #434, #438 (coordinator split): the design draws Auto-cierre as a segmented control
  // «8 s / 15 s / 30 s / Nunca» on the contract's {0} ∪ 5..=120: «Nunca» is stored 0 through
  // the same closed pair and is enabled. Presets use the existing closed pair; a stored
  // non-preset value stays honest as its own selected segment (never rewritten) and hostile
  // input reads as the same 15 s default islandInteractionView models.
  const AUTO_CLOSE_PRESETS = Object.freeze([8, 15, 30]);
  function autoCloseSegments(seconds) {
    const valid = Number.isInteger(seconds) && (seconds === 0 || (seconds >= 5 && seconds <= 120)) ? seconds : 15;
    const segments = AUTO_CLOSE_PRESETS.map(value => ({ seconds: value, label: `${value} s`, selected: value === valid, disabled: false, title: '' }));
    if (valid !== 0 && !AUTO_CLOSE_PRESETS.includes(valid)) {
      segments.push({ seconds: valid, label: `${valid} s`, selected: true, disabled: false, title: '' });
    }
    // #438: «Nunca» is stored 0 on the same closed pair — enabled, selected on a stored 0.
    segments.push({ seconds: 0, label: 'Nunca', selected: valid === 0, disabled: false, title: '' });
    return segments;
  }

  // HU-057 S9: «Tamaño de la isla» — closed set S/M/L/Auto on the prefs wire (island_size); a foreign stored value reads as Auto.
  const ISLAND_SIZES = Object.freeze([{ id: 's', label: 'S' }, { id: 'm', label: 'M' }, { id: 'l', label: 'L' }, { id: 'auto', label: 'Auto' }]);
  function islandSizeSegments(size) {
    const valid = ISLAND_SIZES.some(x => x.id === size) ? size : 'auto';
    return ISLAND_SIZES.map(x => ({ id: x.id, label: x.label, selected: x.id === valid }));
  }
  function islandSizeProblem(size) { return ISLAND_SIZES.some(x => x.id === size) ? '' : 'Elegí S, M, L o Auto.'; }

  // ---- hotkey capture (a pressed combination -> canonical text) -------------------------------------------------------
  const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS', 'Super']);
  function captureCombo(event) {
    if (!event || event.isTrusted !== true || event.isComposing || event.repeat) return { kind: 'ignore' };
    if (event.key === 'Escape') return { kind: 'cancel' };
    if (MODIFIER_KEYS.has(event.key)) return { kind: 'wait' };
    const code = String(event.code || '');
    let key = null;
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
    else if (/^F([1-9]|1[0-2])$/.test(code)) key = code;
    else if (code === 'Space') key = 'Space';
    if (!key) return { kind: 'unsupported' };
    if (!(event.ctrlKey || event.altKey || event.metaKey)) return { kind: 'needs_modifier' };
    const mods = [];
    if (event.ctrlKey) mods.push('Ctrl');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    if (event.metaKey) mods.push('Super');
    return { kind: 'combo', text: [...mods, key].join('+') };
  }

  // ---- Cuentas: the two method cards, the provider list, the login plan (gentle-dot AccountsPanel) ------------------
  const METHOD_CARDS = Object.freeze([
    Object.freeze({ id: 'oauth', title: 'Usar una suscripción' }),
    Object.freeze({ id: 'api_key', title: 'Usar una clave de API' }),
  ]);
  function accountOfProvider(state, providerId) {
    return ((state && state.accounts) || []).find(a => a.provider === providerId && a.local !== true) || null;
  }
  function providerList(state, method, filter) {
    if (!METHOD_CARDS.some(c => c.id === method)) return [];
    const needle = String(filter || '').trim().toLowerCase();
    return ((state && state.providers) || [])
      .filter(p => Array.isArray(p.methods) && p.methods.includes(method) && String(p.name || '').toLowerCase().includes(needle))
      .map(p => {
        const account = accountOfProvider(state, p.id);
        return {
          id: p.id, name: String(p.name || p.id), connected: p.configured === true || (!!account && account.configured === true),
          accountId: account ? account.accountId : null, canLogout: !!account && account.configured === true,
          actionLabel: method === 'oauth' ? 'Iniciar sesión' : 'Usar una clave de API',
        };
      });
  }
  // #410 round 2: the compact LIST (the human's words: one row per provider — "OpenAI conecta,
  // conectar con API o conectar con autentificación" — and nothing else). Same engine truth as the
  // old cards: per-provider status, a live login collapses its row to «Cancelar», a connected one
  // adds «Cerrar sesión», an error/cancel stays on the row that caused it. The visible words of the
  // two buttons are the human's own: `API` (manual key) and `Auth` (account sign-in); the engine's
  // wording is never shown — the texts below are ours, so a failure leaks nothing.
  const FLOW_STATUS = Object.freeze({
    connected: { kind: 'connected', word: 'Conectado', icon: 'check', tone: 'go' },
    idle: { kind: 'idle', word: 'No conectado', icon: 'plug-off', tone: 'faint' },
    progress: { kind: 'progress', word: 'En curso', icon: 'ring', tone: 'live' },
    error: { kind: 'error', word: 'Error', icon: 'triangle', tone: 'red' },
  });
  const API_WORD = 'API';
  const AUTH_WORD = 'Auth';
  const CANCEL_WORD = 'Cancelar';
  const API_ARIA = name => `Conectar con clave de API: ${name}`;
  const AUTH_ARIA = name => `Conectar con autentificación: ${name}`;
  const CANCEL_ARIA = name => `Cancelar el inicio de sesión: ${name}`;
  const FLOW_ERROR = 'No se pudo iniciar sesión. No se guardó nada; probá de nuevo.';
  const FLOW_CANCELLED = 'Cancelado. No se cambió nada.';
  function providerRows(state, opts) {
    const o = opts || {};
    const flow = o.flow && typeof o.flow === 'object' ? o.flow : null;
    const needle = String(o.filter || '').trim().toLowerCase();
    const live = !!flow && flow.phase === 'active';
    return ((state && state.providers) || [])
      .filter(p => Array.isArray(p.methods) && p.methods.length
        && String(p.name || '').toLowerCase().includes(needle))
      .map(p => {
        const account = accountOfProvider(state, p.id);
        const isConnected = p.configured === true || (!!account && account.configured === true);
        const mine = !!flow && flow.providerId === p.id;
        const phase = mine ? flow.phase : null;
        let status = isConnected ? FLOW_STATUS.connected : FLOW_STATUS.idle;
        if (phase === 'active') status = FLOW_STATUS.progress;
        else if (phase === 'error') status = FLOW_STATUS.error;
        const blocked = !connected(state) || (live && !mine);
        const name = String(p.name || p.id);
        const button = m => ({ word: m === 'oauth' ? AUTH_WORD : API_WORD,
          aria: m === 'oauth' ? AUTH_ARIA(name) : API_ARIA(name),
          method: m, disabled: blocked || !loginPlan(state, p.id, m) });
        const connecting = phase === 'active';
        return {
          id: p.id, name, status,
          api: !isConnected && !connecting && p.methods.includes('api_key') ? button('api_key') : null,
          auth: !isConnected && !connecting && p.methods.includes('oauth') ? button('oauth') : null,
          cancel: connecting ? { word: CANCEL_WORD, aria: CANCEL_ARIA(name) } : null,
          logout: isConnected && !!account && account.configured === true && phase !== 'active',
          accountId: account ? account.accountId : null,
          error: phase === 'error' ? FLOW_ERROR : '', note: phase === 'cancelled' ? FLOW_CANCELLED : '',
        };
      });
  }
  // R16: «Cancelar» is bound to the flow THIS row started; with none yet there is nothing to send.
  function cancelPlan(target) {
    const id = target && target.sawFlow ? String(target.flowId || '') : '';
    return id ? { kind: 'send', flowId: id } : { kind: 'local' };
  }
  function labelFor(name, fallback) {
    const clean = Array.from(String(name || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()).slice(0, 80).join('').trim();
    return clean || String(fallback || '');
  }
  // The engine keys a sign-in on an ACCOUNT. gentle-dot logs in per provider, so: reuse the provider's account,
  // or create one named after the provider and log in when it appears (pendingLogin / pendingLoginReady).
  function loginPlan(state, providerId, method) {
    if (!connected(state)) return null;
    const provider = providerOf(state, providerId);
    if (!provider || !Array.isArray(provider.methods) || !provider.methods.includes(method) || !METHOD_ORDER.includes(method)) return null;
    const account = accountOfProvider(state, providerId);
    if (account) return { kind: 'start', accountId: account.accountId, method };
    return { kind: 'create', provider: providerId, label: labelFor(provider.name, providerId), method };
  }
  function pendingLogin(state, provider, method) {
    return { provider, method, known: ((state && state.accounts) || []).map(a => a.accountId) };
  }
  function pendingLoginReady(state, pending) {
    if (!pending) return null;
    const fresh = ((state && state.accounts) || []).find(a => a.provider === pending.provider && a.local !== true && !pending.known.includes(a.accountId));
    return fresh ? { accountId: fresh.accountId, method: pending.method } : null;
  }
  function connectedAccounts(state) {
    const signedIn = new Set(((state && state.accounts) || []).filter(a => a.configured === true || a.local === true).map(a => a.accountId));
    return accountRows(state).filter(r => signedIn.has(r.accountId)).map(r => Object.assign({}, r, { signedIn: !r.local }));
  }

  // ---- Claves (#467): the OS key store, presence only --------------------------------------------------------------
  // Layout of the section adapted from Coucou src/settings/main.ts (API keys), Copyright (c) 2026 Louis Raillé, MIT.
  // The ids mirror KNOWN_KEYS of src/secrets.rs (the host refuses anything else). Labels are OURS; the page never
  // shows a value, only «Guardada» / «Sin definir», and sends a value only inside one `set`.
  // K2-10 T8 (L23): the 0.1 IMAP/SMTP mail accounts are removed from the keychain on update and their 7 keys
  // left `KNOWN_KEYS`, so they are not offered here either.
  const KEY_LABELS = Object.freeze({
    'anthropic-api-key': 'Anthropic', 'openai-api-key': 'OpenAI', 'google-api-key': 'Google', 'openrouter-api-key': 'OpenRouter', 'nan-api-key': 'NaN', 'opencode-go-api-key': 'OpenCode Go',
    'openai-compatible-key': 'Compatible con OpenAI', 'n8n-url': 'n8n (dirección)', 'n8n-api-key': 'n8n (clave)',
    'vercel-token': 'Vercel', 'github-token': 'GitHub', 'stripe-api-key': 'Stripe', 'resend-api-key': 'Resend', 'resend-from': 'Resend (remitente)',
    'notion-api-key': 'Notion', 'calcom-api-key': 'Cal.com', 'calendar-ics-url': 'Calendario (URL ICS privada)', 'elevenlabs-api-key': 'ElevenLabs',
  });
  const KEY_IDS = Object.freeze(Object.keys(KEY_LABELS));
  const KEY_MAX_BYTES = 2048;
  const keyRows = presence => KEY_IDS.map(id => {
    const known = presence && typeof presence === 'object' && Object.prototype.hasOwnProperty.call(presence, id) && typeof presence[id] === 'boolean';
    const state = !known ? 'unknown' : (presence[id] ? 'present' : 'absent');
    return { id, label: KEY_LABELS[id], state, word: state === 'present' ? 'Guardada' : (state === 'absent' ? 'Sin definir' : '…') };
  });
  function keyPayload(action, key, value) {
    if (!KEY_IDS.includes(key)) return null;
    if (action === 'present' || action === 'clear') return { action, key };
    if (action !== 'set' || typeof value !== 'string' || !value || value.includes('\0')) return null;
    if (new TextEncoder().encode(value).length > KEY_MAX_BYTES) return null;
    return { action, key, value };
  }
  const KEY_ERRORS = Object.freeze({
    unavailable: 'El llavero del sistema no está disponible. La clave no se guardó y Koda no la guarda en ningún otro lado.',
    save_failed: 'No se pudo guardar el cambio en el llavero del sistema.',
    invalid_schema: 'La clave o el valor no son válidos. No se cambió nada.',
  });
  // Only the closed code picks the sentence: the host message (and anything else) is never shown.
  const keyError = error => {
    const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : '';
    return Object.prototype.hasOwnProperty.call(KEY_ERRORS, code) ? KEY_ERRORS[code] : 'No se pudo completar el cambio de claves.';
  };

  // ---- agents: connect Claude Code / Codex / OpenCode with ONE click (no terminal) -------------------------------------
  // The state comes from the engine's `agents` frame. Names and sentences are OURS: nothing the engine sends is
  // shown as text, only chosen from these closed tables.
  const AGENT_NAMES = Object.freeze({ pi: 'Pi', 'claude-code': 'Claude Code', codex: 'Codex', 'copilot-cli': 'Copilot CLI', opencode: 'OpenCode', statusline: 'Uso del plan (relay)' });
  const AGENT_IDS = Object.freeze(Object.keys(AGENT_NAMES));
  // #436 T6.5 (D7): all SEVEN hook clients the daemon's `hooks` frame may name. The three extra
  // ones are DISPLAY-ONLY (no install/remove exists for them; a dead button would be a lie),
  // and their names derive from OUR closed ids, never from engine text — the trailing segment
  // reads as its upper-case product word (a client's proper name, not a terminal instruction).
  const HOOK_IDS = Object.freeze(['claude-code', 'codex', 'gemini-cli', 'copilot-cli', 'opencode', 'amp', 'cursor']);
  const agentName = id => AGENT_NAMES[id]
    || id.split('-').map(s => (s ? s[0].toUpperCase() + s.slice(1) : s)).join(' ').replace(/Cli$/, 'CLI');
  const HOOK_STATES = Object.freeze({
    not_connected: ['Sin conectar', 'plug-off', 'faint'], connected: ['Hooks activos', 'check', 'go'],
    outdated: ['Desactualizado', 'info', 'sun'], working: ['En curso', 'ring', 'live'],
    unavailable: ['Sin instalar', 'plug-off', 'faint'], error: ['No se pudo', 'triangle', 'red'],
  });
  const UNKNOWN_HOOK = ['No disponible', 'plug-off', 'faint'];
  const BACKUP_NOTE = 'Con respaldo.';
  // K3-09 M6b-2b(ii): the FIVE clients Koda may ask the engine to install/remove hooks for (`hooks_install` /
  // `hooks_remove`); `pi` is not one of them and `claude-code`/`codex`/`statusline` keep `agent_connect`. The engine's
  // `harness` clients (`copilot-cli`, `opencode`) own their hook surface: their row says «resumen + copia» and NEVER
  // shows a diff. Ids only; every word below is ours.
  const HOOK_ACTION_IDS = Object.freeze(['gemini-cli', 'amp', 'cursor', 'copilot-cli', 'opencode']);
  const HOOK_HARNESS_IDS = Object.freeze(['copilot-cli', 'opencode']);
  // The row's OWN state vocabulary picks the one ask: connected ⇒ remove, otherwise install. Never on its own.
  const HOOK_ASKS = Object.freeze({ not_connected: ['hooks_install', 'Instalar'], outdated: ['hooks_install', 'Instalar'], connected: ['hooks_remove', 'Quitar'] });
  const HOOK_NO_PREVIEW = 'Sin vista previa del cambio: el motor no la envió.';
  const HOOK_REVIEW_WORDS = Object.freeze({ full: 'Cambio completo a la vista', large: 'Es un cambio grande: revisalo en el archivo' });
  const HOOK_TRUST_NOTE = 'Revisá la confianza de los hooks en la herramienta después de instalarlos: hasta entonces no se activan.';
  const HOOK_DIFF_WORD = 'diff mostrado';
  const HOOK_HARNESS_WORD = 'resumen + copia';
  const HOOK_DIFF_MAX_LINES = 40;
  const HOOK_NO_DIFF = 'Este plan no trae diff: el cambio no se puede revisar aquí.';
  // Koda deletes NOTHING: the two files a 0.2 Koda wrote itself are removed by hand, by the human, and each note only
  // ever appears on its own row (the engine neither adopts nor retires them yet).
  const HOOK_OLD_FILES = Object.freeze({
    'copilot-cli': 'Si usaste una versión anterior de Koda, quita a mano ~/.copilot/hooks/koda-island.json para no recibir avisos duplicados.',
    opencode: 'Si usaste una versión anterior de Koda, quita a mano ~/.config/opencode/plugins/koda-island.js para no recibir avisos duplicados.',
  });
  // The `hooks` frame folded once: first entry wins per known id, a row off the closed state
  // vocabulary is dropped (never sanitized into a lie) — the same rules as the Rust fold.
  const hookRows = state => {
    const list = state && state.hooks;
    if (!Array.isArray(list)) return null;
    const map = new Map();
    for (const c of list) {
      if (!c || typeof c !== 'object' || !HOOK_IDS.includes(c.id) || map.has(c.id)) continue;
      if (!Object.prototype.hasOwnProperty.call(HOOK_STATES, c.state)) continue;
      map.set(c.id, c);
    }
    return map;
  };
  const displayRow = (id, st, word, icon, tone, note) => ({
    id, name: agentName(id), state: st, word, icon, tone,
    primary: null, secondary: null, note: note || '', summary: '', reviewable: false, trust: false, busy: st === 'working',
    aria: `${agentName(id)}: ${word}${note ? '. ' + note : ''}`,
  });
  // The five hook-action rows: the plan the engine sent (summary in OUR words, hash shortened for the eye and complete
  // in `title`/`aria`), whether a backup is made, whether the change is reviewable, a clear note when the engine asks
  // the human to trust the hooks again, and the engine's bounded diff — plain lines, never for a `harness` client and
  // never without a valid plan. The ONE button carries the FULL hash the row shows. Every other row (claude-code,
  // codex, statusline, unknown) keeps the display-only shape it had: no hash, no button, no invented state.
  const hookRowOf = (c, o) => {
    const [word, icon, tone] = HOOK_STATES[c.state];
    if (!HOOK_ACTION_IDS.includes(c.id)) return displayRow(c.id, c.state, word, icon, tone, c.backup === true ? BACKUP_NOTE : '');
    const plans = (o && o.hookPlans) || {};
    // a `plan_changed` verdict is the NEWEST plan the engine told us for this client; its text is already OURS
    const override = Object.prototype.hasOwnProperty.call(plans, c.id) ? plans[c.id] : null;
    const src = override ? Object.assign({}, c, override) : c;
    const hash = typeof src.plan_hash === 'string' && PLAN_HASH.test(src.plan_hash) ? src.plan_hash : null;
    const harness = src.mechanism === 'harness' || HOOK_HARNESS_IDS.includes(c.id);
    // R1-001/CV-001: an override replaces the WHOLE plan, its diff included — the previous plan's diff is never inherited.
    // And a plan with NO diff at all cannot be reviewed here: that one is said and offers NO button. A large change WITH
    // its diff stays installable — the row just tells the human to review it in the file.
    const lines = override ? override.diff : src.diff;
    // R3-002: an EMPTY array is truthy but is not a diff; a diff of only blank lines is ('[]' means the engine sent none).
    const diff = hash && !harness && Array.isArray(lines) && lines.length > 0 && lines.every(l => typeof l === 'string') ? lines.slice(0, HOOK_DIFF_MAX_LINES) : null;
    const ask = hash && Object.prototype.hasOwnProperty.call(HOOK_ASKS, c.state) ? HOOK_ASKS[c.state] : null;
    const summaryText = !hash ? '' : (override ? String(src.summary || '') : planSummary(src.summary));
    // R1-001: a non-harness plan with no diff cannot be reviewed here, and that is the ONE thing that removes BOTH buttons:
    // no install, and no remove either (a change nobody could review is not one click in any direction).
    const noDiff = Boolean(hash) && !harness && !diff;
    const reviewable = !noDiff && src.reviewable !== false;
    const backupWord = !hash ? '' : (src.backup === true ? 'Con respaldo' : 'Sin respaldo');
    const reviewWord = !hash || noDiff ? '' : (src.reviewable === false ? HOOK_REVIEW_WORDS.large : HOOK_REVIEW_WORDS.full);
    const diffWord = !hash ? '' : (harness ? HOOK_HARNESS_WORD : (diff ? HOOK_DIFF_WORD : ''));
    // ONE action per row, in the shape every other agent row already uses: the install ask is `primary`, the removal is
    // `secondary` (the vendored Settings window reads exactly those two slots, and both keep the full hash).
    const btn = ask ? { label: ask[1], command: { action: ask[0], clientId: c.id, plan_hash: hash } } : null;
    const installAsk = ask && ask[0] !== 'hooks_remove';
    return {
      id: c.id, name: agentName(c.id), state: c.state, word, icon, tone, hook: true,
      primary: installAsk && !noDiff ? btn : null,
      secondary: btn && !installAsk && !noDiff ? btn : null,
      summary: summaryText,
      planHash: hash, planHashShort: hash ? hash.slice(0, 12) : '',
      backup: hash ? src.backup === true : false, backupWord,
      reviewable, reviewWord,
      trust: src.trust_review === true, trustNote: hash && src.trust_review === true ? HOOK_TRUST_NOTE : '',
      diff, diffWord,
      oldFiles: HOOK_OLD_FILES[c.id] || '',
      note: hash ? (noDiff ? HOOK_NO_DIFF : '') : HOOK_NO_PREVIEW,
      busy: c.state === 'working',
      aria: `${agentName(c.id)}: ${word}${hash ? '. ' + summaryText : '. ' + HOOK_NO_PREVIEW}`,
    };
  };
  const unknownRow = id => displayRow(id, 'unknown', UNKNOWN_HOOK[0], UNKNOWN_HOOK[1], UNKNOWN_HOOK[2], '');
  // The six rows in OUR closed order: an engine row wins for its id (the buttons live there),
  // the hooks frame fills the rest with honest state, and what nobody knows stays unknown.
  const mergeSix = (rows, hooks, o) => {
    const byId = new Map(rows.map(r => [r.id, r]));
    const extra = rows.filter(r => r.id === 'statusline' || r.id === 'pi'); // L32e: engine-only integrations, after the six
    return [...HOOK_IDS, ...extra.map(r => r.id)].map(id => byId.get(id) || (hooks && hooks.get(id) ? hookRowOf(hooks.get(id), o) : unknownRow(id)));
  };
  const AGENT_STATES = Object.freeze({
    not_connected: ['Sin conectar', 'plug-off', 'faint'], connected: ['Conectado', 'check', 'go'], outdated: ['Desactualizado', 'info', 'sun'],
    working: ['En curso', 'ring', 'live'], unavailable: ['No encontrado', 'plug-off', 'faint'], error: ['No se pudo', 'triangle', 'red'],
  });
  // AC-08/K-F (S2, S6): Koda stopped installing the Pi extension (one reversible switch, OFF by default). The row says
  // what is true and who manages it now; it is never hidden and never pretends a click could install it.
  const PI_LEGACY_OFF = 'Pi ya no se instala desde Koda: lo gestiona jesscore.';
  const AGENT_ERRORS = Object.freeze({
    legacy_pi_extension_off: PI_LEGACY_OFF,
    config_invalid: 'La configuración actual no es válida; no se tocó nada.',
    not_writable: 'No hay permiso de escritura en la configuración; no se tocó nada.',
    backup_failed: 'No se pudo hacer el respaldo; no se tocó nada.',
    plan_changed: 'Algo cambió desde la vista previa; revisá el nuevo cambio y volvé a intentar.',
    audit_unavailable: 'No se pudo abrir el registro de cambios, así que no se tocó nada.',
    install_failed: 'No se pudo completar; no se tocó nada.',
    unsafe_target: 'La carpeta o el archivo de configuración no es privado de tu usuario o pasa por un enlace; no se tocó nada.',
    install_unverified: 'No se pudieron verificar los archivos instalados de Koda; no se tocó nada. Reinstalá Koda.',
    foreign_extension: 'Ya hay una extensión de Pi en ~/.pi/agent/extensions/abito-island que Koda no instaló: borrala o renombrala y volvé a conectar.',
  });
  // HU-047: the refused folder is named exactly (the daemon forwards it with a closed reason); chmod only where chmod can fix it.
  const FOLDER_OK = (f, r) => typeof f === 'string' && f !== '' && f.length <= 400 && !/[\u0000-\u001f\u007f]/.test(f) && (r === 'writable' || r === 'foreign_owner' || r === 'acl');
  const shellArg = d => /^[A-Za-z0-9_@%+=:,.\/-]+$/.test(d) ? d : `'${d.replace(/'/g, `'\\''`)}'`;
  function unsafeFolderNote(folder, reason) {
    if (!FOLDER_OK(folder, reason)) return AGENT_ERRORS.unsafe_target;
    if (reason === 'writable') return `La carpeta ${folder} la puede modificar otro usuario o grupo; quitale el permiso de escritura (chmod g-w,o-w ${shellArg(folder)}) y volvé a intentar.`;
    if (reason === 'foreign_owner') return `La carpeta ${folder} pertenece a otro usuario y Koda solo escribe en carpetas tuyas; cambiale el dueño a tu usuario (con permisos de administrador) y volvé a intentar.`;
    return `La carpeta ${folder} tiene permisos de Windows (ACL) que dan acceso a otros usuarios o no es tuya; dejala accesible solo para tu usuario (Propiedades > Seguridad) y volvé a intentar.`;
  }
  const PLAN_FALLBACK = 'Se van a agregar los hooks de Koda. Antes se hace un respaldo.';
  const PLAN_HASH = /^[0-9a-f]{64}$/;
  // The engine prints a CLOSED English template for the plan. The page never shows engine text: it recognises
  // the template and says the same thing in Spanish; anything else becomes one generic, true sentence.
  const PLAN_RE = /^(Adds|Updates) the Abito (hooks|plugin) (?:(\([A-Za-z.]+(?:, [A-Za-z.]+){0,5}\)) )?(?:to|in) (~\/[\w.\/-]{1,120}|\/[\w.\/-]{1,200})\. A backup is made first\.( Koda answers Codex permission requests from the island; Codex waits up to 120 s for your answer\. Trust the Koda hooks again in Codex \/hooks after every install or update\.)?( This change is large: review it in the file\.)?$/;
  // L32e: the two notify-only integrations have their own closed summaries (daemon agents.cjs); only these exact
  // sentences (optionally followed by the one large-change line) are shown, in Spanish. Anything else falls back.
  const NOTIFY_PLANS = Object.freeze({
    'Installs the Abito Pi extension in the default ~/.pi/agent directory. A backup is made first.':
      'Instala la extensión de Koda en ~/.pi/agent. Antes se hace un respaldo. Reiniciá Pi para cargarla.',
    'Adds the status-line relay in ~/.claude/settings.json. An existing status line keeps working (the relay prints it). A backup is made first.':
      'Agrega el relay de línea de estado en ~/.claude/settings.json. Si ya tenés una línea de estado, sigue funcionando (el relay la imprime). Antes se hace un respaldo.',
  });
  function planSummary(text) {
    if (typeof text === 'string') {
      const large = ' This change is large: review it in the file.';
      const base = text.endsWith(large) ? text.slice(0, -large.length) : text;
      if (Object.prototype.hasOwnProperty.call(NOTIFY_PLANS, base)) return NOTIFY_PLANS[base] + (base === text ? '' : ' Es un cambio grande: revisalo en el archivo.');
    }
    const m = typeof text === 'string' && text.length <= 400 ? PLAN_RE.exec(text) : null;
    if (!m) return PLAN_FALLBACK;
    const noun = m[2] === 'plugin' ? 'el plugin de Koda' : 'los hooks de Koda';
    const verb = (m[1] === 'Adds' ? 'Agrega ' : 'Actualiza ') + noun;
    const joiner = m[1] === 'Adds' ? 'a' : 'en';
    const withNames = m[3] && m[1] === 'Adds' ? ` ${m[3]}` : '';
    return `${verb}${withNames} ${joiner} ${m[4]}. Antes se hace un respaldo.${m[5] ? ' Koda responde los permisos de Codex desde la isla; Codex espera hasta 120 s tu respuesta. Después de cada instalación o actualización, volvé a confiar en los hooks de Koda desde /hooks en Codex.' : ''}${m[6] ? ' Es un cambio grande: revisalo en el archivo.' : ''}`;
  }
  // ---- K3-09 M6b-2b(ii): ONE explicit click, and only ITS answer is shown -------------------------------------
  // The engine's broadcast `hooks{result}` may be caused by anybody in the same uid (accepted limit R1-002), so a
  // verdict is shown only while OUR ask is pending for that client, only when its `clientId` AND `action` match, and
  // only when its counter `n` is greater than the one seen at click time. Everything else is ignored, silently: a
  // broadcast caused by somebody else shows nothing.
  const HOOK_WAIT_MS = 20000;
  const HOOK_OK_WORDS = Object.freeze({ install: 'Hooks instalados.', remove: 'Hooks quitados.' });
  // The closed `hooks.result.code` set, in OUR words: the code picks the sentence, never the engine's text.
  const HOOK_ERRORS = Object.freeze({
    plan_changed: 'El plan cambió y no se escribió nada: revisá el nuevo cambio y volvé a intentar.',
    foreign_file: 'El archivo de hooks ya existía y no lo creó Koda: no se tocó nada.',
    unsafe_target: 'El archivo o la carpeta no es privado de tu usuario o pasa por un enlace: no se tocó nada.',
    unexpected_content: 'El archivo de configuración tiene algo que Koda no sabe conservar: no se tocó nada.',
    unsupported_platform: 'Los hooks todavía no se pueden instalar en esta plataforma; no se tocó nada.',
    write_failed: 'No se pudo escribir el archivo de hooks; no se tocó nada.',
    busy: 'El motor está ocupado con otro cambio de hooks; probá de nuevo.',
    unavailable: 'El motor no está disponible para cambiar los hooks ahora.',
    failed: 'No se pudo completar; no se tocó nada.',
    bad_request: 'El pedido no era válido, así que no se tocó nada.',
  });
  // Our closed command names are `hooks_install` / `hooks_remove`; the engine's verdict names the same two actions
  // WITHOUT that prefix. The pending record keeps the bare action, derived — never spelled out a second time here.
  const HOOKS_CMD_PREFIX = 'hooks_';
  const hookAskAction = ask => (ask && typeof ask.action === 'string' && ask.action.startsWith(HOOKS_CMD_PREFIX) ? ask.action.slice(HOOKS_CMD_PREFIX.length) : '');
  // The ONE ask of a row: exactly the three fields the bridge accepts, with the FULL hash the row shows.
  function hookAsk(row) {
    if (!row || !HOOK_ACTION_IDS.includes(row.id) || !Object.prototype.hasOwnProperty.call(HOOK_ASKS, row.state)) return null;
    const hash = typeof row.planHash === 'string' && PLAN_HASH.test(row.planHash) ? row.planHash : null;
    return hash ? { action: HOOK_ASKS[row.state][0], clientId: row.id, plan_hash: hash } : null;
  }
  // What the page remembers at click time: WHO the ask was for, WHICH action it was, and the verdict counter it saw.
  function hookPending(row, state) {
    const ask = hookAsk(row);
    if (!ask) return null;
    const seen = state && state.hooks_action && Number.isInteger(state.hooks_action.n) ? state.hooks_action.n : 0;
    return { clientId: ask.clientId, action: hookAskAction(ask), n: seen, hash: ask.plan_hash };
  }
  // The NEW plan a `plan_changed` verdict carries, sanitised exactly like a preview (a 64-hex hash and our own one-line
  // sentence, or nothing at all), and it carries NO diff: the verdict's plan never does.
  function hookPlanView(plan) {
    const hash = plan && typeof plan.plan_hash === 'string' && PLAN_HASH.test(plan.plan_hash) ? plan.plan_hash : null;
    if (!hash) return null;
    return { plan_hash: hash, summary: planSummary(plan.summary), reviewable: plan.reviewable !== false, trust_review: plan.trust_review === true, backup: plan.backup === true };
  }
  // The current `hooks` preview of one client as `<state>|<plan_hash>`. With no preview counter on the wire, a DIFFERENT
  // signature IS a fresh frame: it supersedes a remembered replacement plan.
  function hookPreview(state, id) {
    const row = (state && Array.isArray(state.hooks) ? state.hooks : []).find(c => c && c.id === id) || null;
    if (!row) return '';
    const hash = typeof row.plan_hash === 'string' && PLAN_HASH.test(row.plan_hash) ? row.plan_hash : '';
    return `${row.state}|${hash}`;
  }
  function hookVerdict(pending, verdict) {
    if (!pending || !verdict || typeof verdict !== 'object') return { show: false };
    if (verdict.clientId !== pending.clientId || verdict.action !== pending.action) return { show: false };
    if (!Number.isInteger(verdict.n) || verdict.n <= pending.n) return { show: false };
    if (verdict.ok === true) return { show: true, ok: true, say: HOOK_OK_WORDS[pending.action] || HOOK_OK_WORDS.install };
    const code = typeof verdict.code === 'string' && Object.prototype.hasOwnProperty.call(HOOK_ERRORS, verdict.code) ? verdict.code : 'failed';
    const out = { show: true, ok: false, code, say: HOOK_ERRORS[code] };
    if (code === 'plan_changed') out.plan = hookPlanView(verdict.plan);
    return out;
  }
  const AGENTS_WAIT_MS = 4000; // how long the page waits for the engine's `agents` frame before saying so
  const LOGOUT_WORD = 'Cerrar sesión'; // gentle-dot's «Sign out»
  const errorSeqOf = st => (st && st.last_error && Number.isInteger(st.last_error.n) ? st.last_error.n : 0);
  // opts.askedAtError: the engine error counter when `agents_list` was sent; opts.timedOut: the wait ran out.
  // HU-015: Ajustes → Agentes is read and written through the daemon-free host route, whose answer carries
  // K3-09: `node_missing` now means the ENGINE (jesscore: its runtime/node or its agents-direct entry) is not where Koda looks,
  // so the rows say «Falta jesscore», never «Falta Node.js». The code keeps its name: it is the host's closed value.
  // `agentsRuntime` ('ok' | 'node_missing' | 'failed') + `directAgents` / `directHooks`. The chat engine's connection
  // (Pi, daemon) plays NO part in these rows: each row's state is its own hooks, never «Falta el motor de Koda» / «Sin motor».
  const directRuntimeRow = (id, word, tone, icon) => displayRow(id, 'unknown', word, icon, tone, '');
  function directAgentsView(state) {
    const kind = state.agentsRuntime;
    if (kind === 'node_missing' || kind === 'failed') {
      const [word, icon, tone] = kind === 'node_missing' ? ['Falta jesscore', 'plug-off', 'faint'] : ['No se pudo', 'triangle', 'red'];
      return { kind: 'ready', rows: [...HOOK_IDS, 'statusline', 'pi'].map(id => directRuntimeRow(id, word, tone, icon)) };
    }
    const own = { agents: state.directAgents, hooks: state.directHooks };
    const view = agentsView(Object.assign({ connection: 'connected' }, own, { last_error: null }), {});
    for (const row of view.rows || []) {
      if (row.primary?.command?.action === 'agent_connect' && !row.primary.command.plan_hash)
        row.primary = { label: 'Reintentar', command: { action: 'agents_list' } };
    }
    return view;
  }
  function agentsView(state, opts) {
    const o = opts || {};
    if (state && typeof state.agentsRuntime === 'string') return directAgentsView(state);
    if (state && state.connection && state.connection !== 'connected' && state.connection !== 'connecting') {
      const cv = connectionView(state);
      if (cv) return { kind: 'no_engine', word: cv.word, icon: cv.icon, tone: cv.tone, aria: cv.aria };
    }
    const list = state && state.agents;
    if (!Array.isArray(list)) {
      const hooks = hookRows(state);
      if (hooks) return { kind: 'ready', rows: mergeSix([], hooks, o) }; // hooks-only knowledge is enough
      // The engine of today may not know `agents_list`: it answers error{bad_request|unavailable}, or nothing.
      // Either way the wait ENDS, in words, with no ring (the same class as the services spinner).
      const code = state && state.last_error && state.last_error.code;
      const newError = Number.isInteger(o.askedAtError) && errorSeqOf(state) > o.askedAtError && (code === 'bad_request' || code === 'unavailable');
      if (newError || o.timedOut === true) return { kind: 'unsupported', word: 'No disponible', icon: 'plug-off', tone: 'faint', note: 'El motor todavía no puede conectar agentes.', aria: 'No disponible: el motor todavía no puede conectar agentes.', rows: [] };
      return { kind: 'loading', rows: [] };
    }
    const seen = new Set();
    const rows = [];
    for (const a of list) {
      if (!a || typeof a !== 'object' || !AGENT_IDS.includes(a.id) || seen.has(a.id)) continue;
      seen.add(a.id);
      const st = Object.prototype.hasOwnProperty.call(AGENT_STATES, a.state) ? a.state : 'error';
      const [defaultWord, icon, tone] = AGENT_STATES[st];
      const platformUnavailable = st === 'unavailable' && a.detail === 'unsupported_platform';
      // AC-08/K-F: the Pi install is retired, so its row is DISABLED (its own word, no button) instead of «No encontrado».
      const legacyPiOff = a.detail === 'legacy_pi_extension_off';
      const word = platformUnavailable ? 'No disponible en esta plataforma todavía' : st === 'unavailable' && legacyPiOff ? 'Deshabilitado' : a.id === 'pi' && st === 'connected' ? 'Instalado en carpeta predeterminada' : defaultWord;
      const cmd = action => ({ action, agentId: a.id });
      const hash = typeof a.plan_hash === 'string' && PLAN_HASH.test(a.plan_hash) ? a.plan_hash : null;
      const reviewable = a.reviewable !== false;
      const offersPlan = st === 'not_connected' || st === 'outdated' || (st === 'error' && a.detail === 'plan_changed');
      // the click carries the hash of the plan the human SAW; no hash = nothing to approve = no button
      const connectCmd = () => ({ action: 'agent_connect', agentId: a.id, plan_hash: hash });
      const summary = offersPlan && hash ? planSummary(a.summary) : '';
      let primary = null, secondary = null, note = '';
      if (st === 'not_connected' || st === 'outdated') {
        if (st === 'outdated') secondary = { label: 'Desconectar', command: cmd('agent_disconnect') };
        if (!hash) note = 'No hay una vista previa del cambio; volvé a abrir esta pantalla.';
        else if (!reviewable) note = 'Es un cambio grande: revisalo en el archivo.';
        // #436 design: the connect word is the design's own «Agregar hooks» (was «Conectar»)
        else primary = { label: st === 'outdated' ? 'Actualizar' : 'Agregar hooks', command: connectCmd() };
      }
      if (st === 'connected') {
        secondary = { label: 'Desconectar', command: cmd('agent_disconnect') };
        if (a.backup === true) note = 'Con respaldo.'; // #436 design: the design's own subtitle
      }
      if (st === 'unavailable') note = platformUnavailable ? 'La instalación automática todavía no está disponible en Windows.' : legacyPiOff ? PI_LEGACY_OFF : 'No está instalado en esta computadora.';
      if (st === 'error') {
        primary = { label: 'Reintentar', command: hash ? connectCmd() : cmd('agent_connect') };
        note = a.detail === 'unsafe_folder' ? unsafeFolderNote(a.folder, a.folder_reason)
          : Object.prototype.hasOwnProperty.call(AGENT_ERRORS, a.detail) ? AGENT_ERRORS[a.detail] : 'No se pudo completar; no se tocó nada.';
      }
      if (a.id === 'pi' && !platformUnavailable && !legacyPiOff) note += `${note ? ' ' : ''}Solo ~/.pi/agent. Si usás otro PI_CODING_AGENT_DIR, esa sesión no carga esta instalación. Reiniciá Pi después de cambiar los hooks.`;
      const trust = a.trust_review === true;
      if (trust) note = `${note ? note + ' ' : ''}Ahora confiá en los hooks desde /hooks dentro de ${AGENT_NAMES[a.id]}: hasta entonces no se activan.`;
      rows.push({ id: a.id, name: AGENT_NAMES[a.id], state: st, word, icon, tone, primary, secondary, note, summary, reviewable, trust, busy: st === 'working',
        ...(platformUnavailable ? { helpUrl: 'https://github.com/Alvarogds04/abito#windows-limitations' } : {}),
        aria: `${AGENT_NAMES[a.id]}: ${word}${summary ? '. ' + summary : ''}${note ? '. ' + note : ''}` });
    }
    return { kind: 'ready', rows: mergeSix(rows, hookRows(state), o) };
  }

  // HU-015: what to say after a connect/disconnect that went through the daemon-free route. Only the host's own answer
  // counts (never the chat engine's connection): a runtime failure, or THAT agent's row in `error`, is a failure.
  function directOutcome(next, agentId, okSay) {
    const fail = { ok: false, say: agentActionFailure(agentId) };
    if (!next || typeof next !== 'object' || next.agentsRuntime === 'failed') return fail;
    if (next.agentsRuntime === 'node_missing') return { ok: false, say: 'Falta jesscore para cambiar los hooks: Koda y jesscore se instalan juntos; volvé a instalar Koda.' };
    const row = Array.isArray(next.directAgents) ? next.directAgents.find(a => a && a.id === agentId) : null;
    if (!row || row.state === 'error' || row.state === 'unavailable') return fail;
    return { ok: true, say: okSay };
  }

  // #503 S20: the sentence for a FAILED ACTION on one agent. It is said once, at the moment the action failed; a standing `error`
  // STATE is shown by the state column only (it used to print this sentence under every row of the table at rest).
  const agentActionFailure = id => `No se pudo completar la acción${AGENT_NAMES[id] ? ' en ' + AGENT_NAMES[id] : ''}; no se tocó nada.`;

  // ---- what to tell the human after a command ---------------------------------------------------------------------
  // The page used to say «Cuenta creada» when it WROTE the command. The engine answers later (state
  // frames) and may refuse (`error{failed|busy|bad_request|...}`): success is only said when the state
  // that came back carries no error newer than the one we had when we sent it.
  const ENGINE_ERRORS = Object.freeze({
    failed: ['No se pudo', 'triangle', 'red'], busy: ['Motor ocupado', 'lock', 'sun'],
    bad_request: ['Pedido no válido', 'triangle', 'red'], rate_limited: ['Demasiados pedidos', 'clock', 'sun'],
    store_not_private: ['Los archivos de tu cuenta no son privados en este equipo. Quitá la cuenta y volvé a iniciar sesión.', 'lock', 'red'],
    unavailable: ['No disponible', 'plug-off', 'faint'], not_busy: ['Nada en curso', 'info', 'faint'], unknown_ask: ['Pedido desconocido', 'info', 'faint'],
  });
  const errorSeq = st => (st && st.last_error && Number.isInteger(st.last_error.n) ? st.last_error.n : 0);
  function commandOutcome(before, after, okSay) {
    const failure = (word, icon, tone) => ({ ok: false, word, icon, tone, say: /[.!?]$/.test(word) ? word : `${word}.` });
    if (!after || typeof after !== 'object') return failure('No se pudo', 'triangle', 'red');
    if (after.connection && after.connection !== 'connected') {
      const cv = connectionView(after);
      return cv ? failure(cv.word, cv.icon, cv.tone) : failure('No se pudo', 'triangle', 'red');
    }
    if (errorSeq(after) > errorSeq(before)) {
      const code = after.last_error && after.last_error.code;
      const row = Object.prototype.hasOwnProperty.call(ENGINE_ERRORS, code) ? ENGINE_ERRORS[code] : ENGINE_ERRORS.failed;
      return failure(row[0], row[1], row[2]);
    }
    return { ok: true, say: okSay };
  }

  // The shortcut backend answers `set` with the status it ended in. «Cambiado» only when it is really active.
  const HOTKEY_SET_FAILS = Object.freeze({
    taken: 'Atajo ocupado: lo usa otra aplicación.', invalid: 'Atajo inválido: necesita Ctrl, Alt o Súper.',
    unsupported: 'Atajo sin soporte: no se pudo registrar.', permission_denied: 'Atajo sin permiso: rechazaste el permiso del sistema.',
  });
  function hotkeySetOutcome(view, typed) {
    if (!view || typeof view !== 'object') return { ok: false, say: 'No se pudo cambiar el atajo.' };
    if (Object.prototype.hasOwnProperty.call(HOTKEY_SET_FAILS, view.status)) return { ok: false, say: HOTKEY_SET_FAILS[view.status] };
    if (view.status === 'permission_pending') return { ok: null, say: 'Falta confirmar el permiso del sistema para cambiar el atajo.' };
    const combo = typeof view.combo === 'string' && view.combo ? view.combo : String(typed || '');
    return { ok: true, say: `Atajo cambiado a ${combo}.` };
  }

  // ---- drafts: what the human is typing survives a re-render --------------------------------------------------------
  // The panel rebuilds its DOM on every state push (the portal pushes every 400 ms while its dialog is open),
  // which used to wipe a half-typed key. Kept here, per field id, inside one «scope» (one prompt/flow); a
  // new scope starts empty so one prompt's key is never carried into the next. Memory only, never persisted.
  function makeDrafts() {
    let scopeId = '';
    let values = Object.create(null);
    return {
      get: id => values[id] || '',
      set(id, v) { values[id] = String(v); },
      clear(id) { delete values[id]; },
      scope(next) { if (next !== scopeId) { scopeId = next; values = Object.create(null); } },
      reset() { scopeId = ''; values = Object.create(null); },
    };
  }

  // ---- #384: the Dot's colour, chosen by the human (avatar-colors.js owns the contract) ------------------------------
  // Pure: the palette, the defaults, the validation all come from the injected
  // contract (`AbitoAvatarColors`); this only shapes rows the panel can render. With no real sub-Abito there
  // are no specialist rows: the panel never invents an identity, and a missing contract yields no control
  // rather than a broken one.
  function colorRows(prefs, identities, colors) {
    if (!colors || typeof colors.settingsRows !== 'function' || !Array.isArray(colors.PALETTE)) return [];
    const stored = prefs && typeof prefs === 'object' && prefs.avatarColors && typeof prefs.avatarColors === 'object'
      ? prefs.avatarColors : {};
    let entries = [];
    if (Array.isArray(identities)) {
      entries = identities.map(identity => typeof identity === 'string' ? { id: identity, name: identity } : identity)
        .filter(identity => identity && typeof identity.id === 'string');
    }
    return colors.settingsRows(entries.map(identity => identity.id), stored).map(row => {
      const identity = entries.find(identity => identity.id === row.id);
      const name = typeof identity.name === 'string' && identity.name ? identity.name : row.id;
      return { id: row.id, name, color: row.color, label: row.label, aria: `Color de ${name}: ${row.label}`,
        options: colors.PALETTE.map(color => ({
          color, label: colors.label(color), selected: color === row.color || !!(colors.normalizeChosenColor && colors.normalizeChosenColor(color) === colors.normalizeChosenColor(row.color)), aria: `${colors.label(color)} para ${name}`,
        })),
      };
    });
  }

  // Explicit public projection: never spread account/config objects containing private fields.
  function ownedAccounts(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.accounts)) return [];
    return snapshot.accounts.filter(a => a && typeof a.accountId === 'string' && a.config).map(a => ({
      accountId: a.accountId, provider: a.provider, hasCredential: a.hasCredential === true,
      config: { nombre: a.config.nombre, baseUrl: a.config.baseUrl, api: a.config.api,
        compat: Object.fromEntries(Object.entries(a.config.compat || {}).filter(([, v]) => typeof v === 'boolean')),
        models: Array.isArray(a.config.models) ? a.config.models.filter(m => typeof m === 'string') : [],
        defaultModel: a.config.defaultModel },
    }));
  }

  function soundGainProblem(text) {
    const n = Number(text);
    return String(text).trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 0.2
      ? '' : 'Ingresá un volumen entre 0 y 0,2.';
  }

  // #366 F093 — the page runs in window mode only inside the exact Rust-created
  // settings window (label "settings", the SAME page). Any other label — including
  // the island's own "main" and every look-alike — is island mode.
  function isSettingsWindow(label) {
    return label === 'settings';
  }

  // #366 F093 — the Ajustes → General toggle reads the effective placement from
  // the projection only: absent or false is the in-island default (#408), an
  // explicit true opts into the own window. Never coerces a foreign value.
  // #366 F094 — the quick panel: exactly the three most-used toggles, read from the
  // saved projection only (sound, theme mode, auto-close seconds), reusing the full
  // panel's own view-models so the two can never disagree.
  function quickPanelView(prefs) {
    const p = prefs && typeof prefs === 'object' ? prefs : {};
    return {
      sound: { on: p.sound === true },
      theme: themeView(p).options.map(o => ({ id: o.id, label: o.label, selected: o.selected === true, aria: o.aria })),
      autoCloseSeconds: islandInteractionView(p).autoCloseSeconds,
    };
  }

  function settingsWindowView(prefs) {
    const map = prefs && typeof prefs === 'object' ? prefs : {};
    return { on: map.settingsWindow === true };
  }

  // #336 F003/F004 — the typed interaction pair as the panel shows it: the
  // effective values behind the projection, each field falling back to the
  // public contract's default (15 seconds / hover off) on its own, never
  // coercing a foreign value. #438: 0 is «Nunca» — a real stored value, never clamped.
  function islandInteractionView(input) {
    const i = input || {};
    const seconds = i.autoCloseSeconds;
    return {
      autoCloseSeconds: Number.isInteger(seconds) && (seconds === 0 || (seconds >= 5 && seconds <= 120)) ? seconds : 15,
      openOnHover: i.openOnHover === true,
    };
  }

  // Canonical integer text only ('15', 15, ' 15 '): no floats, no exponents,
  // no signed forms, no coercion — 0 («Nunca») or the inclusive 5..120 range
  // of the wire (#438).
  function autoCloseProblem(text) {
    const raw = String(text).trim();
    const n = Number(raw);
    return /^\d+$/.test(raw) && Number.isSafeInteger(n) && (n === 0 || (n >= 5 && n <= 120))
      ? '' : 'Ingresá 0 (nunca) o un entero entre 5 y 120 segundos.';
  }

  function displayNameProblem(text) {
    if (Array.from(text).length > 80) return 'Usá hasta 80 caracteres.';
    if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return 'El nombre contiene caracteres de control.';
    return '';
  }

  return { PI_SECTIONS, KEY_IDS, keyRows, keyPayload, keyError, ownedAccounts, colorRows, soundGainProblem, gainPercent, autoCloseSegments, islandSizeSegments, islandSizeProblem, isSettingsWindow, settingsWindowView, quickPanelView, displayNameProblem, islandInteractionView, autoCloseProblem, commandOutcome, hotkeySetOutcome, makeDrafts, providerRows, cancelPlan, TABS, tabById, tabAlias, servicesGroupVisible, tabKeyTarget, METHOD_CARDS, providerList, loginPlan, pendingLogin, pendingLoginReady, connectedAccounts, AGENT_IDS, agentsView, directOutcome, agentActionFailure, planSummary, AGENTS_WAIT_MS, CONNECT_WAIT_MS, LOGOUT_WORD, SOUND_DEFAULT: false, connectionView, connectionCause, accountRows, loginMethods, createValidity,
    maskInput, promptView, replyValid, eventView, safeWebUrl, flowOutcome, connectorsView, soundDefault, generalView, captureCombo,
    maskInput, promptView, replyValid, eventView, safeWebUrl, flowOutcome, connectorsView, soundDefault, generalView, captureCombo,
    motorRowView, retryPayload,
    HOOK_ACTION_IDS, HOOK_NO_PREVIEW, HOOK_WAIT_MS, hookAsk, hookAskAction, hookPending, hookPlanView, hookPreview, hookVerdict,
    THEME_MODES, THEME_LABELS, themeView };
});
