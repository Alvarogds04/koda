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
      button.className = row.disabled ? 'pm-i pm-set' : 'pm-i';
      button.setAttribute('role', 'menuitem');
      button.dataset.menuId = row.id;
      if (row.submenu) { button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false'); }
      if (row.disabled) button.setAttribute('aria-disabled', 'true');
      const icon = typeof glyph === 'function' ? glyph(row.icon) : null;
      if (icon) { const slot = doc.createElement('span'); slot.className = 'ico'; slot.append(icon); button.append(slot); }
      const label = doc.createElement('span');
      label.className = 'pm-l';
      const word = doc.createElement('b');
      word.textContent = row.label; // text, never markup
      label.append(word);
      button.append(label);
      const go = row.submenu && typeof glyph === 'function' ? glyph('arrow-right') : null;
      if (go) { const chevron = doc.createElement('span'); chevron.className = 'pm-go'; chevron.setAttribute('aria-hidden', 'true'); chevron.append(go); button.append(chevron); }
      main.append(button);
    }
    return main;
  }

  /** Wire one «+» button to one menu. Returns { open, close } (idempotent), or null when the page lacks the nodes. */
  function mount(options) {
    const opts = options || {};
    const doc = opts.doc, button = opts.button, menu = opts.menu;
    if (!doc || !button || !menu) return null;
    menu.replaceChildren(build(doc, opts.rows, opts.glyph));
    let isOpen = false, index = -1;

    const rows = () => Array.prototype.slice.call(menu.querySelectorAll('[data-menu-id]'));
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
      if (!isOpen) { if (back) button.focus(); return; }
      isOpen = false;
      menu.hidden = true;
      index = -1;
      button.setAttribute('aria-expanded', 'false');
      if (back) button.focus();
    };
    const activate = row => {
      if (!row || row.getAttribute('aria-disabled') === 'true') return;
      // a row with aria-haspopup opens its submenu: none of them has data yet (models in Rust, bots in the rail),
      // so the row is declared disabled above and this branch is reached only by «Adjuntar archivo».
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
      if (key === 'Tab') { hide(false); return; }
      if (key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide(true); return; }
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
        event.preventDefault();
        event.stopPropagation();
        focusAt(nextIndex(at, list.length, key));
        return;
      }
      if (key === 'ArrowLeft') { event.preventDefault(); hide(true); return; }
      if (key === 'ArrowRight' || key === 'Enter' || key === ' ') {
        const row = list[at];
        if (!row) return;
        if (row.getAttribute('aria-haspopup') === 'menu') {
          // nothing to open while the row has no data: the menu stays where it is
          if (row.getAttribute('aria-disabled') !== 'true') return;
          event.preventDefault();
          return;
        }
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

  return { nextIndex, build, mount };
});
