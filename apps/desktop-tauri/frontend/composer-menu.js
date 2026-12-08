'use strict';
/* K3-15 T4a (S6, human: «esto de color verde y muestrame tambien los submenu que esto puede abrir, que sera,
   adjuntos, modelo o Abitobot», «esto prefiero un listado de un menu») — the «+» popover of the composer as a
   MENU LIST (design/isla-consola/04-visual-permisos-y-chat.html, D2), not a grid of cards.
   The rows are a closed descriptor the page hands over; this module never reads the page data and never makes
   markup (createElement + textContent only). It owns the one keyboard contract a menu has: Up/Down/Home/End move,
   Right/Enter open a submenu when the row has data, Left/Escape close it and the menu, Tab closes it, focus goes
   back to the «+», and a click outside closes it. Escape/arrows are consumed HERE: while the menu is open they
   must not reach the chat's own Escape (which folds the island).
   Pure view-model first (Node-testable), then the browser-only mount, like every other module in this folder.
   Run by test-node/composer-menu-check.cjs in real Chromium. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) { module.exports = Object.freeze(api); return; }
  root.AbitoComposerMenu = Object.freeze(api);
})(typeof self !== 'undefined' ? self : this, () => {
  /** The row a move lands on, clamped: Up at the first row and Down at the last one stay put (Home/End exist). */
  function nextIndex(index, count, key) {
    if (!Number.isFinite(count) || count <= 0) return -1;
    const from = Number.isFinite(index) && index >= 0 ? index : 0;
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    if (key === 'ArrowDown') return Math.min(count - 1, from + 1);
    if (key === 'ArrowUp') return Math.max(0, from - 1);
    return from;
  }

  /** The rows of the main column, as nodes. `glyph(name)` returns a node from the page's closed icon registry. */
  function build(doc, rows, glyph) {
    const main = doc.createElement('div');
    main.className = 'pm-main';
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || typeof row.id !== 'string' || typeof row.label !== 'string') continue;
      const button = doc.createElement('button');
      button.type = 'button';
      // R3-001 (T4b regression): `disabled` is part of this module's descriptor contract. A disabled row is drawn
      // muted and declared aria-disabled, stays focusable (arrow navigation walks over it, as ARIA menus do) and
      // never acts: no onSelect, no panel. The next unit's data-less rows rely on exactly this.
      button.className = row.disabled === true ? 'pm-i pm-set' : 'pm-i';
      button.setAttribute('role', 'menuitem');
      if (row.disabled === true) button.setAttribute('aria-disabled', 'true');
      button.dataset.menuId = row.id;
      if (row.submenu) {
        // REG-001: the popup is a MENU only once it holds menuitems; as a group the trigger is a disclosure.
        if (Array.isArray(row.items) && row.items.length) button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-controls', 'pm-sub-' + row.id);
        button.dataset.menuSubmenu = 'true';
      }
      const icon = typeof glyph === 'function' ? glyph(row.icon) : null;
      if (icon) { const slot = doc.createElement('span'); slot.className = 'ico'; slot.append(icon); button.append(slot); }
      const label = doc.createElement('span');
      label.className = 'pm-l';
      const word = doc.createElement('b');
      word.textContent = row.label; // text, never markup
      if (row.submenu) word.id = 'pm-label-' + row.id; // the side panel is labelled BY this row
      label.append(word);
      button.append(label);
      const go = row.submenu && typeof glyph === 'function' ? glyph('arrow-right') : null;
      if (go) { const chevron = doc.createElement('span'); chevron.className = 'pm-go'; chevron.setAttribute('aria-hidden', 'true'); chevron.append(go); button.append(chevron); }
      main.append(button);
    }
    return main;
  }

  /** The side panel of one submenu row (S6: a row with no data still opens). Its role follows its CONTENT: items →
   *  `menu` of `menuitemradio` rows; none → a plain `group` with the one line that says so (an ARIA menu without
   *  menuitems is not a menu), labelled by its row and described by the trigger while open (REG-001). */
  function buildPanel(doc, row) {
    const panel = doc.createElement('div');
    panel.className = 'pm-sub';
    panel.id = 'pm-sub-' + row.id;
    const items = Array.isArray(row.items) ? row.items.filter(item => item && typeof item.label === 'string') : [];
    panel.setAttribute('role', items.length ? 'menu' : 'group');
    panel.setAttribute('aria-labelledby', 'pm-label-' + row.id);
    if (!items.length) {
      const line = doc.createElement('p');
      line.className = 'pm-empty';
      line.id = 'pm-note-' + row.id;
      line.textContent = typeof row.empty === 'string' ? row.empty : ''; // the one visible line, from the page
      panel.append(line);
      return panel;
    }
    // R2-001: what a later unit must still add, once a source exists (none does: no list of connected models, no
    // installed bots): 1) a selection identifier per item and the onSelect payload that carries it; 2) the click and
    // the Enter/Space activation of a menuitemradio row — this renderer only DRAWS them, they are focusable and inert;
    // 3) the green check of the current choice. Nothing of that is built here.
    for (const item of items) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = item.checked === true ? 'pm-i on' : 'pm-i';
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', item.checked === true ? 'true' : 'false');
      const label = doc.createElement('span'); label.className = 'pm-l';
      const word = doc.createElement('b'); word.textContent = item.label;
      label.append(word); button.append(label); panel.append(button);
    }
    return panel;
  }

  /** Wire one «+» button to one menu. Returns { open, close } (idempotent), or null when the page lacks the nodes. */
  function mount(options) {
    const opts = options || {};
    const doc = opts.doc, button = opts.button, menu = opts.menu;
    if (!doc || !button || !menu) return null;
    menu.replaceChildren(build(doc, opts.rows, opts.glyph));
    let isOpen = false, index = -1;

    const rows = () => Array.prototype.slice.call(menu.querySelectorAll('[data-menu-id]'));
    // the cascade: the row whose side panel is open (design 04 D2), never more than one
    let panelRow = null;
    const panelEl = () => menu.querySelector('.pm-sub');
    const descriptor = id => (Array.isArray(opts.rows) ? opts.rows : []).find(row => row && row.id === id) || null;
    const closePanel = back => {
      if (!panelRow) return;
      const row = panelRow;
      panelRow = null;
      const panel = panelEl();
      if (panel) panel.remove();
      row.setAttribute('aria-expanded', 'false');
      row.removeAttribute('aria-describedby');
      menu.classList.remove('pm-cascade');
      if (back) row.focus();
    };
    const openPanel = row => {
      if (!row) return;
      closePanel(false);
      const data = descriptor(row.dataset.menuId);
      if (!data) return;
      const panel = buildPanel(doc, data);
      menu.append(panel);
      menu.classList.add('pm-cascade');
      panelRow = row;
      row.setAttribute('aria-expanded', 'true');
      const line = panel.querySelector('.pm-empty');
      if (line && line.id) row.setAttribute('aria-describedby', line.id); // the trigger keeps the focus: it says why
      row.focus();
    };
    const focusAt = at => {
      const list = rows();
      if (!list.length) return;
      index = Math.max(0, Math.min(list.length - 1, at));
      list[index].focus();
    };
    const show = () => {
      if (isOpen) return;
      isOpen = true;
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      focusAt(0);
    };
    const hide = back => {
      closePanel(false);
      if (!isOpen) { if (back) button.focus(); return; }
      isOpen = false;
      menu.hidden = true;
      index = -1;
      button.setAttribute('aria-expanded', 'false');
      if (back) button.focus();
    };
    const activate = row => {
      if (!row || row.getAttribute('aria-disabled') === 'true') return; // a disabled row never acts, and the menu stays
      // a submenu row opens its side panel — the panel is the row's own business, the menu stays open
      if (row.dataset.menuSubmenu === 'true') { openPanel(row); return; }
      const id = row.dataset.menuId;
      hide(true);
      if (typeof opts.onSelect === 'function') opts.onSelect(id);
    };

    button.addEventListener('click', event => {
      if (event && event.isTrusted !== true) return; // a script's click never opens a menu
      if (isOpen) hide(true); else show();
    });
    menu.addEventListener('click', event => {
      const node = event.target;
      const row = node && node.closest ? node.closest('[data-menu-id]') : null;
      if (!row || !menu.contains(row)) return;
      activate(row);
    });
    menu.addEventListener('keydown', event => {
      const list = rows();
      const at = list.indexOf(doc.activeElement);
      const key = event.key;
      const inside = panelRow && menu.contains(doc.activeElement);
      if (key === 'Tab') { hide(false); return; }
      if (key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        // the panel closes first; a second Escape closes the menu (and never folds the island: it stops here)
        if (panelRow) closePanel(true); else hide(true);
        return;
      }
      if (key === 'ArrowLeft') {
        event.preventDefault();
        if (panelRow) closePanel(true); else hide(true);
        return;
      }
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
        event.preventDefault();
        event.stopPropagation();
        // the open panel owns the arrows: they move among ITS rows, never back into the main column
        if (inside) {
          const items = Array.prototype.slice.call(panelEl().querySelectorAll('[role="menuitemradio"]'));
          if (!items.length) return;
          const here = items.indexOf(doc.activeElement);
          const next = nextIndex(here < 0 ? 0 : here, items.length, key);
          if (items[next]) items[next].focus();
          return;
        }
        focusAt(nextIndex(at, list.length, key));
        return;
      }
      if (key === 'ArrowRight') {
        // R3-001: Right only steps INTO a submenu. On «Adjuntar archivo» it used to run the row's action, so a stray
        // Right opened the file picker; Enter and Space are the keys that activate an ordinary row.
        const row = list[at];
        if (!row || row.dataset.menuSubmenu !== 'true') return;
        event.preventDefault();
        activate(row);
        return;
      }
      if (key === 'Enter' || key === ' ') {
        const row = list[at];
        if (!row) return;
        event.preventDefault();
        activate(row);
      }
    });
    doc.addEventListener('click', event => {
      if (!isOpen) return;
      const target = event.target;
      if ((target && menu.contains(target)) || (target && button.contains(target))) return;
      hide(false);
    }, true);

    return { open: show, close: () => hide(false) };
  }

  return { nextIndex, build, buildPanel, mount };
});
