'use strict';
/* K3-12 T8 · the Abitobots rail of the island (odd/tasks/k3-12-abitobots-ui.md S1-S8; design/abitobots/03-isla-b-raiz.html,
   direction B «Isla con raíl»; contract: PROTOCOL-abitobots-draft.md v0 §3/§4). PURE model first (Node-testable, no DOM):
   the closed vocabularies (ring §3.1, permissions §3), the face rule (O5: initials or ONE emoji, never a URL), the @ / skill
   popup of the composer (§4: only a token that STARTS with the trigger opens it — «a@b» is an address, not a mention), the
   pick that replaces that token, the cleaning of every string that will reach textContent (the whole Cf category, the Cc
   controls and Zl/Zp, like the Hoy model), the model weights of the install preview and the sample data the view is drawn
   from (no engine: JC-36/38/39 do not exist yet, so nothing here reads or sends a frame). The mount lives in
   island-abitobots-mount.js. Classic script (window.AbitoBots) and test-node module, the same shape as island-nusa.js. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AbitoBots = Object.freeze(api);
})(typeof self !== 'undefined' ? self : this, () => {
  // ---- the closed vocabularies ------------------------------------------------------------------------------------
  // §3.1: five ring values and nothing else. A value the page does not know is NEVER a state (S7, strict reading of L3):
  // the row still draws, the ring does not.
  const RINGS = Object.freeze(['working', 'waiting', 'done', 'idle', 'error']);
  const RING_WORD = Object.freeze({
    working: 'Trabajando ahora',
    waiting: 'Espera tu sí',
    done: 'Terminó',
    idle: 'Sin novedad',
    error: 'Falló la última vez',
  });
  // §3: the four permissions, in the wire's canonical order, and their Spanish words. «Ejecutar sin confinar» is NOT one
  // of them: it is the artboard's separate, advanced switch and this preview never grants it.
  const PERMS = Object.freeze([
    Object.freeze(['read', 'Leer']),
    Object.freeze(['write', 'Escribir']),
    Object.freeze(['network', 'Red']),
    Object.freeze(['execute', 'Ejecutar']),
  ]);

  // ---- text: everything drawn goes through here first -------------------------------------------------------------
  // The whole Unicode Cf category (bidi overrides, zero-width, word joiners, tag letters, soft hyphens…), the Cc controls
  // and the U+2028/U+2029 separators. A control becomes a space (it separated words); a format character is deleted (it
  // spoofed one). Same rule as the Hoy rows, so the rail cannot draw something «Hoy» would have cleaned.
  const FORMAT_CHARS = /[\p{Cf}\u2028\u2029]/gu;
  const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
  function clean(text, max) {
    const s = String(text == null ? '' : text).replace(FORMAT_CHARS, '').replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
    const a = Array.from(s);
    const cap = Number.isFinite(max) && max > 1 ? max : 120;
    return a.length > cap ? `${a.slice(0, cap - 1).join('').trimEnd()}…` : s;
  }

  // ---- the ring ---------------------------------------------------------------------------------------------------
  /**
   * §3.1: the ring of a row, from the closed five. A ring the page does not know draws nothing at all — `''` — instead of
   * `idle`: a state is never invented. When the field is ABSENT the contract says the ring is derived from `running` and
   * `lastRun.outcome`, which are always on the wire; an unknown outcome falls back to `idle` (nothing to say).
   */
  function ringFor(bot) {
    if (!bot || typeof bot !== 'object') return '';
    if (RINGS.includes(bot.ring)) return bot.ring;
    if (bot.ring != null && bot.ring !== '') return '';
    if (bot.running === true) return 'working';
    const outcome = bot.lastRun && typeof bot.lastRun === 'object' ? bot.lastRun.outcome : '';
    if (outcome === 'failed') return 'error';
    if (outcome === 'done') return 'done';
    return 'idle';
  }

  // ---- O5: the face -----------------------------------------------------------------------------------------------
  /**
   * Initials, or the one emoji the row sent. A URL, a path and an address are not faces: the engine never sends one and
   * the page never fetches one, so anything with `/ \ . : @` falls back to the initials of the name.
   */
  function avatarFor(bot) {
    const raw = clean(bot && bot.avatar, 8);
    if (raw && !/[/\\.:@]/.test(raw)) return raw;
    const words = clean(bot && bot.name, 80).split(' ').filter(Boolean);
    const initials = (words[0] ? Array.from(words[0])[0] : '') + (words[1] ? Array.from(words[1])[0] : '');
    return (initials || '?').toUpperCase();
  }

  // ---- permissions ------------------------------------------------------------------------------------------------
  /** The granted permissions, in canonical order, as Spanish words. An unknown id is ignored, never drawn; «sin confinar» is never granted. */
  function grantedPerms(bot) {
    const raw = bot && Array.isArray(bot.permissions) ? bot.permissions : [];
    return PERMS.filter(([id]) => raw.includes(id)).map(([, label]) => label);
  }
  /** The one line under a contact: what it is, then what it can do — never an approval and never a button. */
  function permLine(bot) {
    const granted = grantedPerms(bot);
    return granted.length ? granted.join(' · ') : 'Sin permisos: no sale de su carpeta';
  }
  /** The model the row runs on: the engine's own pair, `local` when it runs on this computer. */
  function modelLine(bot) {
    const m = bot && bot.model;
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || m.id.trim() === '') return '';
    return `${clean(m.id, 60)}${m.local === true ? ' · local' : ''}`;
  }
  const unreadFor = bot => (bot && Number.isFinite(bot.unread) && bot.unread > 0 ? Math.min(99, Math.floor(bot.unread)) : 0);

  // ---- sizes (the install preview, artboard frame 4) ---------------------------------------------------------------
  const MiB = 1024 * 1024;
  /** Bytes as the artboard says them: «640 MB», «1,5 GB» (a comma, rioplatense). Never a raw byte count. */
  function fmtBytes(n) {
    const v = typeof n === 'number' ? n : NaN;
    if (!Number.isFinite(v) || v < 0) return '';
    if (v >= 1024 * MiB) return `${(Math.round((v / (1024 * MiB)) * 10) / 10).toFixed(1).replace('.', ',')} GB`;
    if (v >= MiB) return `${Math.round(v / MiB)} MB`;
    if (v === 0) return '0 MB';
    return `${Math.round(v / 1024)} KB`;
  }
  /**
   * The sentence under the install preview. The weight is said ONCE (the artboard's D9): what is left to download, and
   * that the model is stored once and shared by every bot that needs it. A finished install says so instead.
   */
  function installNote(install) {
    const i = install && typeof install === 'object' ? install : {};
    if (i.state === 'done') return 'Instalado · lo usan todos los bots que lo necesiten.';
    const total = typeof i.bytesTotal === 'number' ? i.bytesTotal : NaN;
    const done = typeof i.bytesDone === 'number' ? i.bytesDone : NaN;
    const tail = 'se guarda una sola vez y lo usan todos los bots que lo necesiten.';
    if (!Number.isFinite(total) || total <= 0) return `Se guarda una sola vez y lo usan todos los bots que lo necesiten.`;
    const head = Number.isFinite(done) && done > 0 ? `Bajando ${fmtBytes(done)} de ${fmtBytes(total)}` : `A descargar: ${fmtBytes(total)}`;
    return `${head} · ${tail}`;
  }

  /**
   * The two model rows of the artboard's install preview (D9): what runs on this computer is shared and weighs nothing to
   * download; the voice-to-text model says its own weight. The catalogue itself is not on the wire yet, so these are the
   * design's rows and the caller only ever draws them from a preview it was given.
   */
  function installRows(install) {
    const i = install && typeof install === 'object' ? install : {};
    const rows = [{ name: 'Qwen4', detail: 'en tu equipo, ya está', chip: 'Compartido · 0 MB' }];
    if (i.model === 'parakeet') rows.push({ name: 'Parakeet', detail: 'voz a texto', chip: fmtBytes(i.bytesTotal) });
    return rows;
  }

  // ---- the composer: @ mentions and / skills (§4) -----------------------------------------------------------------
  // A popup exists only for a token that STARTS with the trigger, and only when the character before that trigger is a
  // boundary: the start of the text, a whitespace, or an opening bracket / quote / dash. That is what keeps «a@b»,
  // «alvaro@abitog.com», «hola/co», «./scripts/x» and «https://x.example» out of the list.
  const OPENERS = new Set(['(', '[', '{', '«', '"', "'", '¡', '¿', '—', '–', '…', ',', ';']);
  const NONE = Object.freeze({ kind: '', trigger: '', query: '', start: -1, end: -1 });
  const isSpace = ch => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';
  const boundary = (text, i) => i === 0 || isSpace(text[i - 1]) || OPENERS.has(text[i - 1]);
  /**
   * What the composer shows above itself for the text and the caret it has right now. `kind` is `mention` for `@`,
   * `skill` for `/`, `''` for nothing; `query` is what is typed after the trigger; `start`/`end` are the token's bounds
   * so a pick can replace it.
   */
  function popupFor(text, caret) {
    const s = String(text == null ? '' : text);
    const at = Number.isFinite(caret) ? Math.max(0, Math.min(s.length, Math.floor(caret))) : s.length;
    if (at === 0) return NONE;
    let from = at;
    while (from > 0 && !isSpace(s[from - 1])) from -= 1;
    let start = -1;
    for (let i = from; i < at; i += 1) {
      if (s[i] !== '@' && s[i] !== '/') continue;
      if (!boundary(s, i)) continue;
      start = i;
      break;
    }
    if (start < 0) return NONE;
    const query = s.slice(start + 1, at);
    if (query.length > 64 || /[\s]/.test(query)) return NONE;
    return { kind: s[start] === '@' ? 'mention' : 'skill', trigger: s[start], query, start, end: at };
  }
  /**
   * The composer's text after a pick: the token becomes `@Label ` or `/skill `, with the caret after that one space.
   * A pick with nothing to type changes nothing. The label is cleaned first, so no format character is ever typed in.
   */
  function applyPick(text, popup, pick) {
    const s = String(text == null ? '' : text);
    const p = popup && popup.kind ? popup : popupFor(s, s.length);
    if (!p.kind || !pick || typeof pick !== 'object') return { text: s, caret: s.length };
    const label = clean(p.kind === 'skill' ? pick.id : pick.label != null ? pick.label : pick.id, 80);
    if (!label) return { text: s, caret: s.length };
    const token = (p.kind === 'skill' ? '/' : '@') + label;
    const start = Number.isInteger(p.start) && p.start >= 0 ? p.start : 0;
    const end = Number.isInteger(p.end) && p.end >= start ? p.end : s.length;
    return { text: s.slice(0, start) + token + ' ' + s.slice(end), caret: start + token.length + 1 };
  }

  // the artboard's three headers, in its order, over the closed kinds of §4
  const MENTION_GROUPS = Object.freeze([
    Object.freeze({ title: 'Bots', kinds: Object.freeze(['abitobot']) }),
    Object.freeze({ title: 'Grupos y rutinas', kinds: Object.freeze(['group', 'routine']) }),
    Object.freeze({ title: 'Conectores', kinds: Object.freeze(['connector']) }),
  ]);
  const fold = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const matches = (label, query) => !query || fold(label).startsWith(fold(query));
  /**
   * The rows of the popup, grouped as the artboard draws them. An empty group is not drawn; a candidate whose kind is
   * not in the closed four is skipped (S7: the row, never the list). The `/` popup offers the open bot's own skills.
   */
  function popupGroups(popup, bot) {
    if (!popup || !popup.kind || !bot || typeof bot !== 'object') return [];
    if (popup.kind === 'skill') {
      const skills = Array.isArray(bot.skills) ? bot.skills : [];
      const items = skills
        .filter(s => s && typeof s.id === 'string' && s.id !== '')
        .map(s => ({ kind: 'skill', id: s.id, label: `/${s.id}`, detail: clean(s.description, 40) }))
        .filter(i => matches(i.id, popup.query));
      return items.length ? [{ title: `Skills de ${clean(bot.name, 40) || 'este bot'}`, items }] : [];
    }
    const candidates = Array.isArray(bot.mentions) ? bot.mentions : [];
    return MENTION_GROUPS.map(g => ({
      title: g.title,
      items: candidates
        .filter(c => c && typeof c === 'object' && g.kinds.includes(c.kind) && typeof c.label === 'string' && c.label !== '')
        .map(c => ({ kind: c.kind, id: typeof c.id === 'string' ? c.id : '', label: clean(c.label, 80), detail: clean(c.detail, 40) }))
        .filter(i => i.label !== '' && matches(i.label, popup.query)),
    })).filter(g => g.items.length > 0);
  }

  // ---- sample data (no engine: every frame of the family is a fixture until JC-36/38/39 land) ----------------------
  // The five contacts of the artboard in rioplatense voseo, with the ids, models, rings and permissions of the
  // `abitobots` fixture frame: Koda is one more contact, as an `agent` row (§3).
  const SAMPLE = {
    bots: [
      { id: 'agent:koda', kind: 'agent', name: 'Koda', avatar: 'K', ring: 'idle', status: 'active', unread: 0,
        role: 'Te ordeno el día y les paso el trabajo a los bots.',
        model: { provider: 'anthropic', id: 'claude-sonnet-4-5', local: false } },
      { id: 'finanzas', kind: 'abitobot', name: 'Finanzas', avatar: 'F', ring: 'waiting', status: 'active', unread: 2,
        role: 'Sigue tus posiciones y te cuenta qué cambió', official: true,
        model: { provider: 'local-abito', id: 'qwen4:8b', local: true },
        permissions: ['read', 'network'], skills: [
          { id: 'cotizaciones', description: 'precio de lo que seguís' },
          { id: 'resumen-semana', description: 'cómo te fue' },
          { id: 'dividendos', description: 'próximos cobros' },
        ] },
      { id: 'noticias', kind: 'abitobot', name: 'Noticias', avatar: 'N', ring: 'done', status: 'active', unread: 0,
        role: 'Titulares de lo que seguís', official: false,
        model: { provider: 'local-abito', id: 'qwen4:8b', local: true },
        permissions: ['read'], skills: [{ id: 'titulares', description: 'lo nuevo de tus posiciones' }] },
      { id: 'nutricion', kind: 'abitobot', name: 'Nutrición', avatar: 'N', ring: 'idle', status: 'draft', unread: 0,
        role: 'Armá tu menú semanal y la lista del súper', official: true,
        model: { provider: 'local-abito', id: 'qwen4:8b', local: true },
        permissions: ['read', 'write'], skills: [
          { id: 'menu-semanal', description: 'el menú de la semana' },
          { id: 'lista-super', description: 'lo que hay que comprar' },
        ] },
      { id: 'casa', kind: 'abitobot', name: 'Casa', avatar: 'C', ring: 'idle', status: 'active', unread: 0,
        role: 'Te avisa el clima y lo que hay que sacar', official: false,
        model: { provider: 'local-abito', id: 'qwen4:8b', local: true },
        permissions: ['read', 'network'], skills: [{ id: 'clima', description: 'el tiempo de mañana' }] },
    ],
    // §4 candidates of `abitobot_mentions` (the fixture frame), already filtered by the engine; the page only groups them
    mentions: [
      { kind: 'abitobot', id: 'noticias', label: 'Noticias', detail: 'bot' },
      { kind: 'group', id: 'manana', label: 'Mañana', detail: 'grupo' },
      { kind: 'routine', id: 'resumen-8', label: 'Resumen de las 8', detail: 'rutina' },
      { kind: 'connector', id: 'telegram', label: 'Telegram', detail: 'conector' },
    ],
    // the install preview of frame 4: the `abitobot_install` fixture, Parakeet 640 MB, nothing downloaded yet by this file
    install: { preview: 'pv-3f2a9c1d5e7b8a40', state: 'downloading', model: 'parakeet', bytesDone: 209715200, bytesTotal: 671088640 },
    chats: {
      'agent:koda': [
        { who: 'Koda', me: false, at: '2026-12-06T11:02:00.000Z',
          parts: [{ t: 'Tenés dos cosas para decidir en «Hoy» y un resumen de Noticias esperando.' }] },
        { who: 'Vos', me: true, at: '2026-12-06T11:03:00.000Z', parts: [{ t: 'Mostrame lo de Finanzas cuando termine.' }] },
      ],
      finanzas: [
        { who: 'Finanzas', me: false, at: '2026-12-06T11:00:07.000Z',
          parts: [{ t: 'ASML subió 2,1 % en la semana. Lo dejé anotado en ' }, { t: 'Resumen de las 8', men: true }, { t: '.' }],
          sub: 'El cambio está en la sección «Seguimiento» de la web.' },
        { who: 'Vos', me: true, at: '2026-12-06T11:01:00.000Z', parts: [{ t: 'Pasale la lista a ' }, { t: '@', men: true }] },
        { who: 'Finanzas', me: false, at: '2026-12-06T11:04:00.000Z',
          parts: [{ t: 'Listo, ya se la pasé a Noticias. Si querés te la mando por Telegram a las 8.' }] },
      ],
      noticias: [
        { who: 'Noticias', me: false, at: '2026-12-06T11:04:00.000Z',
          parts: [{ t: 'ASML: la UE aprobó nuevos cupos de exportación. Sobre SAN no hay nada nuevo. Lo dejé en ' },
            { t: 'Resumen de las 8', men: true }, { t: '.' }] },
      ],
      nutricion: [
        { who: 'Nutrición', me: false, at: '2026-12-06T10:40:00.000Z',
          parts: [{ t: 'Te armé el menú de la semana y la lista del súper. Fijate si te sirve.' }] },
        { card: 'install', at: '2026-12-06T10:41:00.000Z', install: { preview: 'pv-3f2a9c1d5e7b8a40', state: 'downloading', model: 'parakeet', bytesDone: 209715200, bytesTotal: 671088640 }, percent: 31 },
      ],
      casa: [
        { who: 'Casa', me: false, at: '2026-12-06T09:30:00.000Z', parts: [{ t: 'Mañana llueve a la tarde: sacá la ropa temprano.' }] },
      ],
    },
  };
  const mentionsFor = bot => (Array.isArray(bot && bot.mentions) ? bot.mentions : SAMPLE.mentions);
  const bots = () => SAMPLE.bots;
  const findBot = id => SAMPLE.bots.find(b => b.id === id) || null;
  const logFor = id => (Array.isArray(SAMPLE.chats[id]) ? SAMPLE.chats[id] : []);
  /** §3/§4: the rows of the popup for the open contact, with the sample candidates when the row carries none. */
  const popupGroupsFor = (popup, bot) => popupGroups(popup, bot ? { ...bot, mentions: mentionsFor(bot) } : null);

  // ---- the wire timestamps: iso in, local HH:MM out (S8) -----------------------------------------------------------
  const pad = n => String(n).padStart(2, '0');
  /** An ISO-8601 timestamp as the island's own local time. Anything that is not a date draws nothing at all. */
  function stamp(iso) {
    if (typeof iso !== 'string' || iso === '') return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  return { RINGS, RING_WORD, PERMS, ringFor, avatarFor, grantedPerms, permLine, modelLine, unreadFor,
    clean, fmtBytes, installNote, installRows, popupFor, applyPick, popupGroups: popupGroupsFor, stamp,
    SAMPLE, bots, findBot, logFor };
});
