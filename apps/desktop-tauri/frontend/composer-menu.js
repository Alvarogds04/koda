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

  /** The rows of the main column, as nodes. `glyph(name)` returns a node from the page's closed icon registry.
   *  T5c: a row that opens a submenu carries the board's own chevron IN its label («Modelo ›», «Abitobot ›»), so the visible
   *  copy of a row is exactly the copy the page hands over, in ONE text node — never a glyph invented here. */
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
      word.textContent = row.submenu ? `${row.label} ›` : row.label; // text, never markup
      if (row.submenu) word.id = 'pm-label-' + row.id; // the side panel is labelled BY this row
      label.append(word);
      button.append(label);
      main.append(button);
    }
    return main;
  }

  /**
   * One selectable row of a PICKER panel (T5c: «Abitobot ›» lists the Abitobots of the ONE model). The row is the page's own
   * node when it hands one over (`item.node`: the model's face and its badge, exactly the shape a rail item draws), then its
   * label. `aria-selected` marks the ACTIVE row — the one Enter would take — and no row is checked by default.
   */
  function pickerRow(doc, row, item, index) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'pm-i';
    button.id = `pm-opt-${row.id}-${index}`;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    if (item.id != null) button.dataset.itemId = String(item.id);
    if (item.node) button.append(item.node);
    const label = doc.createElement('span');
    label.className = 'pm-l';
    const word = doc.createElement('b');
    word.textContent = item.label;
    label.append(word);
    button.append(label);
    return button;
  }

  /** The rows of a picker panel, from the list the page hands over (the initial one, or the filtered one its own search returns).
   *  The first row is the active one, the empty line appears only when there is none, and the field points at the active row. */
  function paintItems(doc, row, panel, items) {
    const list = panel.querySelector('.pm-items');
    const none = panel.querySelector('.pm-empty');
    if (!list) return;
    const rows = Array.isArray(items) ? items.filter(item => item && typeof item.label === 'string') : [];
    list.replaceChildren(...rows.map((item, index) => pickerRow(doc, row, item, index)));
    list.hidden = rows.length === 0;
    if (none) none.hidden = rows.length > 0;
    const first = list.firstElementChild;
    if (first) first.setAttribute('aria-selected', 'true');
    const find = panel.querySelector('.pm-find');
    if (find) {
      if (first) find.setAttribute('aria-activedescendant', first.id);
      else find.removeAttribute('aria-activedescendant');
    }
  }

  /** The side panel of one submenu row (S6: a row with no data still opens). Its role follows its CONTENT: items →
   *  `menu` of `menuitemradio` rows; none → a plain `group` with the one line that says so (an ARIA menu without
   *  menuitems is not a menu), labelled by its row and described by the trigger while open (REG-001).
   *  T5c: a PICKER row (`picker: true`) draws a `group` with an optional search field and a `listbox` of `option` rows,
   *  because what it offers is a VALUE to insert into the draft, not a radio to check. */
  function buildPanel(doc, row) {
    const panel = doc.createElement('div');
    panel.className = row.picker === true ? 'pm-sub pm-pick' : 'pm-sub';
    panel.id = 'pm-sub-' + row.id;
    const items = Array.isArray(row.items) ? row.items.filter(item => item && typeof item.label === 'string') : [];
    panel.setAttribute('aria-labelledby', 'pm-label-' + row.id);
    if (row.picker === true) {
      panel.setAttribute('role', 'group');
      // the field is drawn only when the page hands a filter over: it is the page (the ONE model's own limit) that decides,
      // and the filtering is the page's own search (`row.filter.apply`) — this module never filters anything itself
      if (row.filter && typeof row.filter.apply === 'function') {
        const field = doc.createElement('div');
        field.className = 'pm-filter';
        const input = doc.createElement('input');
        input.type = 'search';
        input.className = 'pm-find';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.setAttribute('role', 'combobox');
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-expanded', 'true');
        input.setAttribute('aria-controls', 'pm-list-' + row.id);
        input.setAttribute('aria-label', String(row.filter.label || 'Buscar'));
        input.placeholder = String(row.filter.placeholder || '');
        field.append(input);
        panel.append(field);
      }
      const list = doc.createElement('div');
      list.className = 'pm-items';
      list.id = 'pm-list-' + row.id;
      list.setAttribute('role', 'listbox');
      // the list is named by the row that opened it (an IDREF): no second copy of the product word is ever drawn here
      list.setAttribute('aria-labelledby', 'pm-label-' + row.id);
      panel.append(list);
      const none = doc.createElement('p');
      none.className = 'pm-empty';
      none.id = 'pm-note-' + row.id;
      none.textContent = String(row.filter && row.filter.none ? row.filter.none : '');
      none.hidden = true;
      panel.append(none);
      paintItems(doc, row, panel, items);
      return panel;
    }
    panel.setAttribute('role', items.length ? 'menu' : 'group');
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
    /** T5c: the option rows of the open picker panel (empty on every other panel). */
    const panelOptions = () => { const p = panelEl(); return p ? Array.prototype.slice.call(p.querySelectorAll('[data-item-id]')) : []; };
    const panelFind = () => { const p = panelEl(); return p ? p.querySelector('.pm-find') : null; };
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
      // T5c: the picker's field is the page's own search; every keystroke asks it for the rows again (the mount never filters).
      // A picker WITHOUT a field (the list fits) hands the focus to its first option, so the arrows walk the rows.
      const find = panel.querySelector('.pm-find');
      if (find && data.filter && typeof data.filter.apply === 'function') {
        find.addEventListener('input', () => { paintItems(doc, data, panel, data.filter.apply(find.value)); });
        find.focus();
        return;
      }
      if (data.picker === true) {
        const first = panel.querySelector('[data-item-id]');
        if (first) { first.focus(); return; }
      }
      const line = panel.querySelector('.pm-empty');
      if (line && line.id) row.setAttribute('aria-describedby', line.id); // the trigger keeps the focus: it says why
      row.focus();
    };
    /** T5c: taking an option closes the whole menu and hands the choice to the page (its own insertion, no state here). */
    const pickOption = (option, panel) => {
      const row = panel ? descriptor(panel.id.replace(/^pm-sub-/, '')) : null;
      const id = option && option.dataset ? option.dataset.itemId : null;
      hide(false);
      if (row && id != null && typeof opts.onPick === 'function') opts.onPick(row.id, id);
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
      if (!node || !node.closest) return;
      // T5c: an option of the open picker IS the action (click and the keyboard end in the same place)
      const option = node.closest('[data-item-id]');
      if (option && menu.contains(option)) { pickOption(option, option.closest('.pm-sub')); return; }
      const row = node.closest('[data-menu-id]');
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
          const find = panelFind();
          const options = panelOptions();
          if (options.length && find && doc.activeElement === find) {
            // the field keeps the typing and the focus: the arrows move the ACTIVE row the field points at
            const here = options.findIndex(option => option.getAttribute('aria-selected') === 'true');
            const next = nextIndex(here < 0 ? 0 : here, options.length, key);
            for (const option of options) option.setAttribute('aria-selected', 'false');
            options[next].setAttribute('aria-selected', 'true');
            find.setAttribute('aria-activedescendant', options[next].id);
            return;
          }
          const items = options.length ? options : Array.prototype.slice.call(panelEl().querySelectorAll('[role="menuitemradio"]'));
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
        // T5c: an option of the open picker takes Enter (and Space) — the field's active row, or the focused one
        const panel = panelRow ? panelEl() : null;
        const find = panel ? panel.querySelector('.pm-find') : null;
        if (panel && find && doc.activeElement === find && key === 'Enter') {
          // R1-001 (native review of 952ed44): the field lives INSIDE the chat's form, so Enter is cancelled here ALWAYS —
          // with no option to take (a filter that matches nothing) the browser would otherwise implicitly submit the draft.
          event.preventDefault();
          const active = panelOptions().find(option => option.getAttribute('aria-selected') === 'true');
          if (!active) return;
          pickOption(active, panel);
          return;
        }
        const focused = doc.activeElement && doc.activeElement.closest ? doc.activeElement.closest('[data-item-id]') : null;
        if (panel && focused && panel.contains(focused)) {
          event.preventDefault();
          pickOption(focused, panel);
          return;
        }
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
