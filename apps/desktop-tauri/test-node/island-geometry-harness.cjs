'use strict';
/* Real-layout harness: the REAL frontend (index.html + its CSS + its scripts) in headless Chromium, served over HTTP like the app's
   own protocol (ES module imports fail under file://), with a fake Tauri backend. It expands the island exactly as Rust does
   (window.__islandSetState('overview')) and lets a test feed sessions, notices, integrations and a pending question, then measure
   bounding boxes and hit-test with elementFromPoint. Pure-function tests cannot see overlaps: the first A+E build passed every
   suite and still drew «En reposo» over the mascot. Playwright is a dev tool of this machine: when it is absent the callers SKIP
   loudly (never pass silently). */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const frontend = path.join(__dirname, '..', 'frontend');

/** isla-cualquier-lado (L21, human «1»): a NEW question opens the folded (compact) island by itself, like a notice, so the Sileo
 *  toast is the signal only in the one case `revealByToast` leaves open — a phase the toast cannot classify (no ctx / unknown phase).
 *  The real island rewrites `data-phase` on every render (its own sync loop), so a forged value is gone within a second: this makes
 *  the phase unreadable to SCRIPTS while the attribute keeps its real value for the stylesheet, i.e. exactly that case and no other.
 *  Call it after the island is folded and BEFORE feeding the event, and never for a behaviour a classified phase decides. */
function unknownPhaseInPage() {
  const capsule = document.getElementById('capsule'), real = capsule.dataset;
  const view = new Proxy(real, {
    get: (target, key) => (key === 'phase' ? undefined : Reflect.get(target, key)),
    set: (target, key, value) => (key === 'phase' ? true : Reflect.set(target, key, value)),
  });
  Object.defineProperty(capsule, 'dataset', { configurable: true, get: () => view });
}

/** Undo unknownPhaseInPage: the element goes back to its real data-* map (a page shared by many scenarios needs this). */
function knownPhaseInPage() {
  // the own accessor shadows Element.prototype's `dataset`, so deleting it restores the real map
  if (Object.getOwnPropertyDescriptor(document.getElementById('capsule'), 'dataset')) delete document.getElementById('capsule').dataset;
}

function findPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_PATH, path.join(process.env.HOME || '', '.local/lib/node_modules/playwright'), 'playwright', 'playwright-core'].filter(Boolean);
  for (const c of candidates) { try { return require(c); } catch { /* next */ } }
  return null;
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
// abito-pausa (human, 0.1.2: integrations are paused in this version, frontend/paused.js): the GitHub / service cards these checks
// measure are switched off by the real product. A scenario that exercises them (`github`, `declared`) serves paused.js with
// `integrations` removed from PAUSED, so the layout is still verified for the version that turns them back on. Nothing else changes.
const needsIntegrations = scenario => Boolean(scenario.github || scenario.declared || scenario.focusGithub);
const unknownPhase = async page => {
  await page.evaluate(unknownPhaseInPage);
  // the toast repaints on its own events: re-emit the page's OWN question snapshot (the fake host answers `view`) so the new phase
  // takes effect now and nothing else in the page is touched.
  await page.evaluate(() => window.__TAURI__.core.invoke('question_action', { payload: { action: 'view' } }).then(v => window.__emit('question:state', v)));
};
function serve(scenario = {}) {
  const server = http.createServer((req, res) => {
    const f = path.join(frontend, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
    if (!f.startsWith(frontend) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    let body = fs.readFileSync(f);
    if (path.basename(f) === 'paused.js' && needsIntegrations(scenario)) {
      const text = body.toString('utf8'), live = text.replace(/,\s*'integrations'(?=\s*\])|'integrations',\s*/, '');
      if (live === text) throw new Error('paused.js no longer lists integrations: update the harness unpause rule');
      body = Buffer.from(live);
    }
    res.end(body);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const SESSIONS = [
  { id: 's-0000000a', kind: 'codex', cwd: 'proyecto-beta', state: 'sleeping', origin: null },
  { id: 's-0000000b', kind: 'claude-code', cwd: 'api', state: 'running', origin: null },
  { id: 's-0000000c', kind: 'pi', cwd: 'workspace', state: 'sleeping', origin: null },
  { id: 's-0000000d', kind: 'gemini', cwd: 'web', state: 'sleeping', origin: null },
  { id: 's-0000000e', kind: 'opencode', cwd: 'docs', state: 'sleeping', origin: null },
];
const UUID = '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6b';

/** scenario = { sessions: [...]|[], notices: n, engine: 'down'|'account'|null, github: bool, question: 'plain'|'approval'|null, finished: text|null } */
/* CI 43338707770 (island node shard 3, Windows): island-geometry-check failed opening its page with
   net::ERR_NO_BUFFER_SPACE, the same Chromium network-buffer error test-node/avisos-interaction-check.cjs already
   retries (a95d396): three Windows shards drive one runner's Chromium at once, and a page that cannot be fetched is
   SETUP, never a verdict. Opening is retried once and every assertion still runs (twice if needed); a broken layout
   fails both times, exactly as before. A failed attempt also releases its server and its browser HERE: a leaked http
   server is what made the avisos twin hang until the 420 s shard cap instead of reporting the real error. */
const TRANSIENT_PAGE_OPEN = /net::ERR_NO_BUFFER_SPACE|net::ERR_NETWORK_CHANGED|net::ERR_CONNECTION_RESET/;

async function open(scenario = {}) {
  let last;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try { return await openOnce(scenario); } catch (error) {
      last = error;
      if (attempt === 2 || !TRANSIENT_PAGE_OPEN.test(String((error && error.message) || error))) throw error;
      console.error(`island-geometry harness: retrying a page that failed to load: ${(error && error.message) || error}`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  throw last;
}

/** One attempt: the server, the browser and every SETUP step. It owns no verdict, and a failed attempt frees what it opened. */
async function openOnce(scenario) {
  const pw = findPlaywright();
  if (!pw) return null;
  const server = await serve(scenario);
  let browser;
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    browser = await pw.chromium.launch({ args: ['--no-sandbox'] });
    // K3-15 T10b (S15): the ONE native window is 792x580 (geometry::ISLAND_WINDOW), the canvas 760x540 plus its air. The page draws
    // its card inside that window, so the harness's own window is that box.
    const page = await browser.newPage({ viewport: { width: 792, height: 580 } });
    return await setup({ scenario, server, base, browser, page });
  } catch (error) {
    await browser?.close().catch(() => {});
    server.close();
    throw error;
  }
}

/** Everything once the page exists: init script, navigation and the waits the island needs. Still setup, never an assertion. */
async function setup({ scenario, server, base, browser, page }) {
  await page.addInitScript(({ scenario, SESSIONS, UUID }) => {
    const listeners = {};
    const sessions = scenario.manyPi ? Array.from({ length: 14 }, (_, i) => ({ id: 's-' + (0x100 + i).toString(16).padStart(8, '0'), kind: 'pi', cwd: 'proyecto-' + i, state: i === 0 ? 'running' : 'sleeping', origin: null })) : scenario.sessions === undefined ? SESSIONS : scenario.sessions;
    const notices = scenario.noticeRows || Array.from({ length: scenario.notices || 0 }, (_, i) => ({ id: `n${i + 1}`, title: scenario.noticeTitle || 'Pi terminó su turno', detail: `Resultado número ${i + 1}`, severity: 'info', kind: 'settled', expiresAt: Date.now() + 600000, agent: 'pi', projectName: 'workspace' }));
    if (scenario.finishedCard) notices.push({ id: UUID, title: 'Pi terminó su turno', detail: scenario.finishedText || 'Migración aplicada, 14 tests pasan.', severity: 'info', kind: 'settled', expiresAt: Date.now() + 600000, agent: scenario.finishedCard, projectName: 'api' });
    const snap = { state: 'expanded', notices, card: null, request: null, revision: 1, motionOverride: false, unavailable: scenario.unavailable === true, connections: scenario.engine === 'down' ? 0 : 1 };
    if (scenario.bridgeCard) snap.card = { operation: 'bash: npm run build', reason: null, state: 'pending', expires_at: new Date(Date.now() + 600000).toISOString() };
    const accounts = scenario.engine === 'account' ? [] : [{ configured: true, local: false }];
    const connection = scenario.engine === 'down' ? 'no_daemon' : 'connected';
    const OPT = (i, label, description = '') => ({ index: i, label, description });
    const pending = scenario.question === 'form' ? {
      id: UUID, kind: 'question', agent: 'pi', agent_label: 'Pi', project_name: 'e1-ajustes', text: 'Configurar', allow_free_text: false, options: [], expires_at: Date.now() + 600000, free_text_max: 4000,
      form: [{ header: 'Editor', text: '¿Cuál es tu editor favorito?', options: [OPT(0, 'vim'), OPT(1, 'emacs'), OPT(2, 'vscode')], multi_select: false, allow_free_text: false },
        { header: 'Extras', text: '¿Qué extras?', options: [OPT(0, 'eslint'), OPT(1, 'prettier')], multi_select: true, allow_free_text: true }],
    } : scenario.question === 'multi' ? {
      id: UUID, kind: 'question', agent: 'pi', agent_label: 'Pi', project_name: 'e1-ajustes', text: '¿Qué querés instalar?', allow_free_text: true, multi_select: true,
      options: [OPT(0, 'eslint'), OPT(1, 'prettier'), OPT(2, 'vitest')], expires_at: Date.now() + 600000, free_text_max: 4000,
    } : scenario.question ? {
      id: UUID, kind: scenario.question === 'approvalPi' ? 'approval' : 'question', agent: scenario.question === 'approval' ? 'claude-code' : 'pi', agent_label: 'Pi', project_name: 'api',
      text: scenario.question === 'approvalPi' ? '¿Me das permiso para ejecutar: rm -rf build/ && npm run build?' : scenario.question === 'approval' ? 'Claude Code asks permission: Bash: rm -rf build/ && npm run build' : '¿Qué editor preferís?',
      options: scenario.question === 'approvalPi' ? [{ index: 0, label: 'Aprobar', description: '' }, { index: 1, label: 'Rechazar', description: '' }] : scenario.question === 'approval' ? [{ index: 0, label: 'Allow once', description: '' }, { index: 1, label: 'Deny', description: '' }] : [{ index: 0, label: 'vim', description: scenario.described ? 'modal, ya lo usás en el servidor' : '' }, { index: 1, label: 'emacs', description: scenario.described ? 'extensible, más pesado' : '' }, { index: 2, label: 'vscode', description: '' }],
      allow_free_text: scenario.question !== 'approval' && scenario.question !== 'approvalPi', expires_at: Date.now() + 600000, free_text_max: 2000,
    } : null;
    // K3-15 T5b (S2): the Abitobots list the island's left rail draws is the imported model's FIXTURE (island-abitobots.js,
    // SAMPLE.bots), so a scenario that needs a shorter or a longer rail says so — `abitobots: { keep, extra }` — and the list is
    // adjusted the moment index.html defines window.AbitoBots (the model loads before island-rails-mount.js paints the rail). The
    // model file is never touched and the seam lives in this harness only.
    if (scenario.abitobots) {
      let real;
      const tune = value => {
        const list = value && value.SAMPLE && Array.isArray(value.SAMPLE.bots) ? value.SAMPLE.bots : null;
        if (!list) return;
        const keep = Number.isFinite(scenario.abitobots.keep) ? scenario.abitobots.keep : list.length;
        list.splice(Math.max(0, Math.min(list.length, keep)));
        for (const bot of scenario.abitobots.extra || []) list.push({ ...bot });
      };
      Object.defineProperty(window, 'AbitoBots', { configurable: true, get: () => real, set: value => { real = value; tune(value); } });
    }
    // K3-15 T10b: the work area the page reads for its scale/fit decisions is the SCREEN's, not the window's. Chromium headless reports
    // the viewport as the screen; a scenario that needs a wide (or narrow) monitor says so here, and every other scenario keeps it.
    if (scenario.screenW || scenario.screenH) {
      if (scenario.screenW) Object.defineProperty(window.screen, 'availWidth', { configurable: true, get: () => scenario.screenW });
      if (scenario.screenH) Object.defineProperty(window.screen, 'availHeight', { configurable: true, get: () => scenario.screenH });
    }
    window.__TAURI__ = {
      core: { invoke: async (cmd, args) => {
        const a = args && args.payload && args.payload.action;
        try { (window.__allCalls ||= []).push({ cmd, payload: args && args.payload ? structuredClone(args.payload) : null }); } catch { /* recording only (HU-073): never changes a response */ }
        if (cmd === 'settings_window_action') return { open: true };
        if (cmd === 'island_shape') { (window.__shapes = window.__shapes || []).push(args.payload); return {}; }
        if (cmd === 'desktop_action') {
          (window.__desktopCalls ||= []).push(structuredClone(args.payload));
          // the host's own dismissals: one id removes exactly that notice, no id removes the first (M2/#437), then the new snapshot is pushed
          if (a === 'dismiss') {
            const id = args.payload.id; const at = id ? snap.notices.findIndex(n => n.id === id) : 0;
            if (at >= 0) snap.notices.splice(at, 1);
            snap.revision += 1; queueMicrotask(() => window.__emit('desktop:state', structuredClone(snap)));
          }
          if (a === 'autoClose') { (window.__autoCloses = window.__autoCloses || []).push(performance.now()); if (!window.__refuseClose) { snap.state = 'compact'; snap.revision += 1; queueMicrotask(() => window.__islandSetState && window.__islandSetState('compact')); } else throw new Error('pendiente'); }
          // opt-in (island-koda-open-check): the real host folds on `close`, which the fold button sends; the fake otherwise ignores it
          if (a === 'close' && scenario.closeFolds) { snap.state = 'compact'; snap.revision += 1; queueMicrotask(() => window.__islandSetState && window.__islandSetState('compact')); }
          if (a === 'expand') { snap.state = 'expanded'; snap.revision += 1; queueMicrotask(() => window.__islandSetState && window.__islandSetState('overview')); }
          return structuredClone(snap);
        }
        if (cmd === 'agent_action') {
          // welcome-minikodas T3: the folded `minikodas` view the Rust client hands the page for the read-only `minikodas_list` ask
          if (a === 'minikodas_list' && scenario.minikodas) return { connection, accounts, minikodas: { items: structuredClone(scenario.minikodas), truncated: false } };
          if (a === 'sessions_list') return { connection, accounts, sessions: { rows: sessions, truncated: false } };
          // K2-13 T6b-1 «Hoy»: the folded `hoy` view the Rust client hands the page, plus the daemon's closed refusal.
          // A decision is ASYNCHRONOUS, like the real path (AgentConn::command in agentconn.rs hands back the view at
          // WRITE time and the daemon's answer arrives later as `agent:state`, which settings.js documents too):
          // `hoy_approve` / `hoy_reject` answer with the state BEFORE the decision, then mutate the stored item and push
          // the new state out after `hoyReplyDelay` ms. `hoySilent` is a daemon that never answers.
          if (scenario.hoy && (a === 'view' || a === 'hoy_list' || a === 'hoy_approve' || a === 'hoy_reject')) {
            const hoy = window.__hoy || (window.__hoy = { items: (scenario.hoy || []).map(i => ({ ...i })), truncated: scenario.hoyTruncated === true });
            const err = window.__hoyErr || (window.__hoyErr = scenario.hoyError ? { ...scenario.hoyError } : { code: null, n: 0 });
            if (scenario.hoyDown) return { connection: 'no_daemon', accounts: [], hoy: structuredClone(hoy), last_error: { ...err } };
            const state = () => ({ connection, accounts, hoy: structuredClone(hoy), last_error: { ...err } });
            if (a === 'hoy_list' && scenario.hoyListRefuse) {
              err.code = scenario.hoyListRefuse; err.n = (err.n || 0) + 1;
              return state();
            }
            if (a === 'hoy_approve' || a === 'hoy_reject') {
              const want = a === 'hoy_approve' ? 'approved' : 'rejected';
              const id = args.payload && args.payload.id;
              const reply = state();
              const apply = () => {
                const item = hoy.items.find(i => i.id === id);
                if (scenario.hoyRefuse) { err.code = scenario.hoyRefuse; err.n = (err.n || 0) + 1; }
                else if (item && item.status === 'pending') {
                  item.status = want; item.decidedAt = new Date().toISOString();
                  // the daemon's next `hoy` frame is sorted pending-first: a decided row SINKS. A page that re-sorts on
                  // it puts a different proposal under the cursor (the verifier's B1).
                  if (scenario.hoyResort !== false) hoy.items.sort((x, y) => (x.status === 'pending' ? 0 : 1) - (y.status === 'pending' ? 0 : 1));
                } else { err.code = 'not_pending'; err.n = (err.n || 0) + 1; }
                window.__emit('agent:state', state());
              };
              const delay = Number.isFinite(scenario.hoyReplyDelay) ? scenario.hoyReplyDelay : 15;
              if (!scenario.hoySilent) setTimeout(apply, delay);
              return reply;
            }
            return state();
          }
          return { connection, accounts };
        }
        if (cmd === 'prefs_action') return { sound: true, declaredPills: scenario.declared ? scenario.declared : scenario.github ? ['integration_github'] : [], mainPill: 'abito', pillColors: {}, avatarColors: {}, autoCloseSeconds: 0, openOnHover: false, islandSize: scenario.islandSize };
        if (cmd === 'github_action' && scenario.githubData === 'real') {
          // the shape src/github.rs serialises (what the validator's fake `gh` produces): PRs carry `repo`/`isDraft`/`review`, mainCI rows carry repo+branch
          const pr = { id: 'fixture/repo#42', title: 'Fixture PR', url: 'https://github.com/fixture/repo/pull/42', repo: 'fixture/repo', number: 42, isDraft: false, ci: 'failure', review: 'pending', headSha: null };
          return a === 'refresh' && args.payload.section === 'pulse'
            ? { available: true, pulse: { login: 'validator', myPRs: [pr], toReview: [], mainCI: [{ repo: 'fixture/repo', url: 'https://github.com/fixture/repo', branch: 'main', ci: 'success', headSha: null }], fetchedAt: 1 }, stats: { totalStars: 18, totalRepos: 23 } }
            : { available: true, activity: { weeks: [{ days: [{ date: '2026-01-04', count: 17, level: 3, weekday: 0 }] }], total: 17 } };
        }
        if (cmd === 'github_action') return scenario.githubData
          ? (a === 'refresh' && args.payload.section === 'pulse'
            ? { available: true, pulse: { login: 'abito', myPRs: [{ number: 1, title: 'fix', url: 'https://github.com/o/r/pull/1', ci: 'failing' }], toReview: [], mainCI: [{ name: 'ci', state: 'success' }] }, stats: null }
            : { available: true, activity: { weeks: [], total: 18 } })
          : { available: false, reason: 'gh_missing' };
        if (cmd === 'question_action') {
          // answering consumes the pending question and the host reports «answered» (the producer's ack), like the real receiver
          if (a === 'answer' || a === 'decline' || a === 'text' || a === 'answer_many' || a === 'answer_form') { window.__answered = true; const v = { available: true, pending: null, queued: [], queued_count: 0, deliveries: [], notice: 'sent' }; setTimeout(() => window.__emit('question:state', { ...v, notice: 'answered' }), 20); return v; }
          return { available: true, pending: window.__answered ? null : pending, queued: [], queued_count: 0, deliveries: [], notice: window.__answered ? 'answered' : null };
        }
        if (cmd === 'chat_action') { if (a === 'back') { (window.__chatCalls ||= []).push('back'); queueMicrotask(() => window.__islandSetView && window.__islandSetView('overview')); } return {}; }
        if (cmd === 'focus_host') { (window.__focusCalls ||= []).push(args.payload); if (scenario.focusRefuse) return new Promise((_, reject) => setTimeout(() => reject({ code: 'denied', message: scenario.focusRefuse }), Number(scenario.focusRefuseDelay) || 0)); return {}; }
        if (cmd === 'island_window_height') {
          // the host never gives back less than the fixed window (geometry::clamp_window_height >= ISLAND_WINDOW.1)
          window.__grantedWindowHeight = scenario.windowCap || Math.max(580, (args.payload && args.payload.h) || 580);
          return { h: window.__grantedWindowHeight };
        }
        return {};
      } },
      event: { listen: async (name, fn) => { (listeners[name] ||= []).push(fn); return () => {}; } },
    };
    window.__emit = (name, payload) => (listeners[name] || []).forEach(fn => fn({ payload }));
    // K2-01b: `scenario.css` (test-only) is applied before the island renders, to stand in for another system font
    // (the island must hold with ANY font: Noto here, DejaVu on the Ubuntu runner, SF on macOS, Segoe on Windows).
    if (scenario.css) document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = scenario.css; document.head.appendChild(st); });
  }, { scenario, SESSIONS, UUID });
  if (scenario.fakeClock) await page.clock.install({ time: 0 }); // time still flows; runFor() jumps it (before any page script runs)
  await page.goto(`${base}/index.html`);
  if (scenario.theme) await page.evaluate(t => { document.documentElement.dataset.theme = t; }, scenario.theme);
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__islandSetState('overview'));
  if (scenario.chat) { await page.evaluate(() => window.__islandSetView('chat', 504, 460)); await page.waitForTimeout(800); }
  // S32: every declared service that has a card counts as «seen» (the host answered for it), so its pill shows as a row
  if (scenario.declared) await page.evaluate(ids => document.dispatchEvent(new CustomEvent('abito:integration-seen', { detail: { ids, source: 'integrations' } })), scenario.declared);
  if (scenario.github) await page.evaluate(() => document.dispatchEvent(new CustomEvent('abito:integration-seen', { detail: { ids: ['integration_github'], source: 'github' } })));
  if (scenario.focusGithub) { await page.waitForTimeout(600); await page.evaluate(() => document.getElementById('pill-choice-integration_github')?.click()); }
  await page.waitForTimeout(scenario.quick ? 1800 : 4200); // spring + the ticker's first poll (`quick`: measurements that only need the card, not the first ticker poll)
  // K2-13 T6b-1: «Hoy» opens from its header tab once the island finished expanding (the header is only shown then).
  // Playwright's click is a trusted input event, which is what the mount requires.
  if (scenario.hoyTab) {
    await page.waitForFunction(() => document.getElementById('capsule').dataset.phase === 'expanded', null, { timeout: 15000 });
    await page.waitForTimeout(200);
    await page.click('#open-hoy');
    await page.waitForTimeout(scenario.hoyWait || 700);
  }
  if (scenario.finishedCard && !scenario.noLane) { await page.evaluate(id => window.__emit('desktop:notice-open', { id, kind: 'finished' }), UUID); await page.waitForTimeout(1500); }
  if (scenario.question) {
    await page.waitForTimeout(600);
    // The mock host grants the requested height; reflect that grant in the actual
    // viewport, as the native host does. Otherwise newly spaced controls can be
    // inside the card but outside the stale 340px test window.
    const height = await page.evaluate(() => window.__grantedWindowHeight || 580);
    await page.setViewportSize({ width: 792, height: Math.max(580, height) });
    await page.waitForTimeout(150);
  }
  return {
    page,
    measure: sel => page.evaluate(selector => [...document.querySelectorAll(selector)].map(el => {
      const b = el.getBoundingClientRect(), s = getComputedStyle(el);
      return { id: el.id || el.className || el.tagName, left: b.left, top: b.top, right: b.right, bottom: b.bottom, w: b.width, h: b.height,
        shown: s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0 && b.width > 0 && b.height > 0, text: (el.textContent || '').trim().slice(0, 40) };
    }), sel),
    /** the element that actually receives a click at the centre of each match (innermost), and whether it is the match itself/inside it */
    hit: sel => page.evaluate(selector => [...document.querySelectorAll(selector)].filter(el => {
      const b = el.getBoundingClientRect(); if (b.width <= 0 || b.height <= 0 || getComputedStyle(el).display === 'none') return false;
      // a control inside a scrolling list that is scrolled out of view is reached by scrolling, not by a click at its (clipped) box
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if (o === 'auto' || o === 'scroll' || o === 'hidden') { const pb = p.getBoundingClientRect(); if (b.bottom > pb.bottom + 0.5 || b.top < pb.top - 0.5) return false; }
        if (p.id === 'capsule') break;
      }
      return true;
    }).map(el => {
      const b = el.getBoundingClientRect(); const x = b.left + b.width / 2, y = b.top + b.height / 2;
      const top = document.elementFromPoint(x, y);
      return { id: el.id || el.className, ok: !!top && (top === el || el.contains(top)), at: [Math.round(x), Math.round(y)], got: top ? (top.id || top.className || top.tagName) : null };
    }), sel),
    // Sample both sides of every horizontal edge, not just centres. Scroll each row
    // into view so clipped rows are tested too; outside samples may hit a gap,
    // but must never hit this row (nor may inside samples hit its neighbour).
    hitEdges: sel => page.evaluate(async selector => {
      const rows = [...document.querySelectorAll(selector)], hits = [];
      for (const [index, el] of rows.entries()) {
        if (!el.getBoundingClientRect().height || getComputedStyle(el).display === 'none') continue;
        el.scrollIntoView({ block: 'nearest' });
        await new Promise(resolve => requestAnimationFrame(resolve));
        const b = el.getBoundingClientRect();
        for (const x of [b.left + 1, (b.left + b.right) / 2, b.right - 1]) {
          for (const [y, inside] of [[b.top - 1, false], [b.top + 1, true], [b.bottom - 1, true], [b.bottom + 1, false]]) {
            const top = document.elementFromPoint(x, y), own = !!top && (top === el || el.contains(top));
            hits.push({ row: index, at: [x, y], inside, ok: inside === own, got: top?.closest(selector)?.textContent?.trim() || top?.id || top?.tagName });
          }
        }
      }
      return hits;
    }, sel),
    screenshot: file => page.screenshot({ path: file }),
    close: async () => { try { await browser.close(); } finally { server.close(); } },
  };
}
/** Go to the Agentes / Avisos tab with a REAL click. On the Inicio the pager dots are hidden (welcome-home: the dock below Koda is the navigation there),
 *  so use the dock icon when it is on screen and the dot everywhere else. */
async function goTab(page, id, opts) {
  const label = { agentes: 'Agentes', avisos: 'Avisos' }[id];
  const dock = label && page.locator(`#nusa-panel .nusa-dock button[aria-label="${label}"]`);
  if (dock && await dock.count() && await dock.first().isVisible()) return page.click(`#nusa-panel .nusa-dock button[aria-label="${label}"]`);
  return page.click(`#nusa-tab-${id}`, opts);
}
module.exports = { open, findPlaywright, unknownPhase, unknownPhaseInPage, knownPhaseInPage, goTab };
