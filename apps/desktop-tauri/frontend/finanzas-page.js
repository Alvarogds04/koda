'use strict';
/* K3-15 T6 (S8) — «Finanzas», the main page of an Abitobot. Design: design/isla-consola/02-visual-isla-y-estados.html,
   figura «Finanzas · la página del Abitobot»: header with back, avatar, name and @handle; this month's balance; a
   six-month chart; the last movements in euros; three quick actions; and the composer with the mention already in it.

   FRONTEND ONLY, TEST DATA ONLY (ODD L7/L9). Every number below is a fixture that ships with the page, `#finanzas-demo`
   says «Datos de prueba» on screen, and the page needs no server, no credential and no traffic to be drawn. It makes NO
   host call, NO daemon call and NO network call: the real connection, the server response handling and the live proof stay
   with K3-13. Opening it from the Abitobot rail is T5, so nothing here reads or owns a rail: the page is a public entry
   point (window.AbitoFinanzasPage.open()/close()) and the stylesheet decides how it looks from ONE attribute.

   Text is written with textContent only: rows, bars and buttons are nodes, never markup. */
(function () {
  const doc = document;
  const capsule = doc.getElementById('capsule');
  const page = doc.getElementById('finanzas-page');
  if (!capsule || !page) return;
  const $ = id => doc.getElementById(id);

  /* ---- the fixture (the board's own frame, nothing else) ------------------------------------------------
     A value in `amount` is the printed string; `cents` is the same number, for the chart's bar heights only. */
  const MODEL = Object.freeze({
    bot: Object.freeze({ name: 'Finanzas', handle: '@finanzas' }),
    balance: Object.freeze({ label: 'Este mes', value: '€ 1.284,50', note: '−8,2 % contra octubre · 3 movimientos nuevos' }),
    months: Object.freeze([
      Object.freeze({ label: 'junio', amount: '1.180,00', cents: 118000 }),
      Object.freeze({ label: 'julio', amount: '1.510,00', cents: 151000 }),
      Object.freeze({ label: 'agosto', amount: '1.020,00', cents: 102000 }),
      Object.freeze({ label: 'septiembre', amount: '1.760,00', cents: 176000 }),
      Object.freeze({ label: 'octubre', amount: '1.400,00', cents: 140000 }),
      Object.freeze({ label: 'noviembre', amount: '1.284,50', cents: 128450 }),
    ]),
    movements: Object.freeze([
      Object.freeze({ name: 'Supermercado Día · 12 nov', amount: '€ 42,30', dir: 'out' }),
      Object.freeze({ name: 'Suscripción de música · 11 nov', amount: '€ 4,20', dir: 'out' }),
      Object.freeze({ name: 'Sueldo · 1 nov', amount: '+ € 1.850,00', dir: 'in' }),
    ]),
    quick: Object.freeze(['+ Gasto', 'Categorías', 'Exportar']), // PLACEHOLDERS until K3-13 wires Finanzas: no handler, aria-disabled
    chartTitle: 'Últimos 6 meses',
    draft: '@finanzas ',
  });

  /** The chart's one accessible name: every month with its value, so the picture is never the only copy. */
  const CHART_ALT = `Gasto de los últimos seis meses, ${MODEL.months.map(m => `${m.label} ${m.amount} €`).join(', ')}; `
    + `${MODEL.months[MODEL.months.length - 1].label} es el mes en curso.`;

  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  let painted = false;
  let returnFocus = null;

  /** Bars, rows and quick actions: built once, from the closed fixture, with nodes and textContent. */
  function paint() {
    if (painted) return;
    painted = true;
    const chart = $('finanzas-chart');
    if (chart) {
      const max = MODEL.months.reduce((top, m) => Math.max(top, m.cents), 0) || 1;
      chart.setAttribute('role', 'img');
      chart.setAttribute('aria-label', CHART_ALT);
      const caption = el('span', 'fin-chart-title', MODEL.chartTitle);
      caption.setAttribute('aria-hidden', 'true');
      chart.appendChild(caption);
      MODEL.months.forEach((month, index) => {
        const bar = el('i');
        bar.setAttribute('aria-hidden', 'true');
        // the height is the data's, the colour and the radius are the stylesheet's (tokens only)
        bar.style.setProperty('--h', `${Math.max(6, Math.round((month.cents / max) * 100))}%`);
        if (index === MODEL.months.length - 1) bar.setAttribute('data-current', '');
        chart.appendChild(bar);
      });
    }
    const list = $('finanzas-movements');
    if (list) {
      for (const movement of MODEL.movements) {
        const row = el('li', 'fin-mov');
        row.appendChild(el('span', 'fin-mov-name', movement.name));
        const amount = el('span', 'fin-mov-amount', movement.amount);
        amount.setAttribute('data-dir', movement.dir);
        row.appendChild(amount);
        list.appendChild(row);
      }
    }
    const quick = $('finanzas-quick');
    if (quick) {
      MODEL.quick.forEach((label, index) => {
        const button = el('button', 'fin-action', label);
        button.type = 'button';
        button.id = `finanzas-q${index + 1}`;
        // R2-001: a placeholder is announced as one — focusable, never activatable, and the group's note says why
        button.setAttribute('aria-disabled', 'true');
        quick.appendChild(button);
      });
    }
    const input = $('finanzas-input');
    if (input) input.value = MODEL.draft;
    const balance = { label: $('finanzas-balance-label'), value: $('finanzas-balance-value'), note: $('finanzas-balance-note') };
    if (balance.label) balance.label.textContent = MODEL.balance.label;
    if (balance.value) balance.value.textContent = MODEL.balance.value;
    if (balance.note) balance.note.textContent = MODEL.balance.note;
    const title = $('finanzas-title');
    if (title) title.textContent = MODEL.bot.name;
    const handle = $('finanzas-handle');
    if (handle) handle.textContent = MODEL.bot.handle;
    page.dataset.bot = MODEL.bot.name.toLowerCase();
  }

  const isOpen = () => capsule.dataset.finanzas === 'open';

  /* ONE predicate for «the page is drawn here», and the stylesheet spells the very same one:
     #capsule[data-finanzas="open"][data-phase="expanded"][data-view="overview"] #finanzas-page.
     The page lives in the idle expanded overview and nowhere else: with the island folded, in the chat or in any other
     view there is no box to draw it in, so nothing is shown and nothing of the island is hidden (R2-002, R3-001).
     Keep the two in step: changing this line means changing those selectors. */
  const showsHere = () => capsule.dataset.phase === 'expanded' && capsule.dataset.view === 'overview';

  /** Open the page. It returns whether the page is drawn: outside that one state the answer is false and the attribute is
   *  never written, so the page can never hide content while nothing is displayed. */
  function open() {
    if (!showsHere()) return false;
    paint();
    if (!isOpen()) {
      const before = doc.activeElement;
      returnFocus = before && before !== doc.body ? before : null;
      capsule.dataset.finanzas = 'open';
    }
    page.scrollTop = 0;
    const body = $('finanzas-body');
    if (body) body.scrollTop = 0;
    const back = $('finanzas-back');
    if (back && typeof back.focus === 'function') back.focus();
    return true;
  }

  /** Close the page and give the focus back to the control that opened it. */
  function close() {
    if (!isOpen()) return false;
    delete capsule.dataset.finanzas;
    const target = returnFocus;
    returnFocus = null;
    if (target && doc.contains(target) && typeof target.focus === 'function') target.focus();
    return true;
  }

  // The back button is a real button, and closing is the only thing it does.
  const back = $('finanzas-back');
  if (back) back.addEventListener('click', () => { close(); });

  // Escape closes the page and nothing else: it is handled in the CAPTURE phase and stopped there, so the island's own
  // Escape (fold the island, or ask the host to close it) never runs behind an open page.
  doc.addEventListener('keydown', event => {
    if (!event || event.key !== 'Escape' || event.isComposing || !isOpen()) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    close();
  }, true);

  // The composer is a real form and the page is test data: a submit never leaves the page (and the send disc is disabled
  // by the markup, so it cannot even be attempted from the keyboard).
  const form = $('finanzas-composer');
  if (form) form.addEventListener('submit', event => { if (event && typeof event.preventDefault === 'function') event.preventDefault(); });

  // R3-001: the page follows the island. Folding it, switching to the chat or leaving the overview by any other means
  // closes the page and gives its focus rule back (close(), never a second close path), on the signal the island already
  // publishes: data-phase / data-view on #capsule, OBSERVED — never polled, never asked to the host, no timer.
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (isOpen() && !showsHere()) close(); })
      .observe(capsule, { attributes: true, attributeFilter: ['data-phase', 'data-view'] });
  }

  // A page that outlives the branch it belongs to is still honest: nothing is painted before it is opened.
  window.AbitoFinanzasPage = Object.freeze({ open, close, isOpen, model: MODEL });
})();
