// The layer dock: every layer in src/layers/registry.js, grouped (Ao vivo · Tempo · Cidade · Análise). The actions
// (Fotografia, Conduzir) are modes, not layers, so they get their own round buttons beside the "Camadas" pill
// (desktop: a row to its left; phones: a column under it, in thumb reach on the right edge). Built to stay calm at 25+ layers:
//   · groups fold (remembered); a folded group's header still shows how many of its layers are on, with their icons
//   · a search field finds a layer by name or by what it shows (accent-insensitive, PT or EN words from `about`)
//   · off layers are compact three-across tiles; a layer that is on becomes a full-width row with its status line
//   · legends live outside the panel and never get pushed off screen: the panel shrinks and scrolls instead
// Desktop: a panel under the "Camadas" button, open by default (remembered). Phones (≤600 px): a bottom sheet.
import { listLayers, listActions, onLayersChange, setLayer, GROUPS } from '../layers/registry.js';

const ICON_LAYERS = '<path d="M12 3.5 21 8l-9 4.5L3 8z"/><path d="m3.5 12 8.5 4.3 8.5-4.3"/><path d="m3.5 16 8.5 4.3 8.5-4.3"/>';
const ICON_SEARCH = '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>';
const svg = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? d; } catch { return d; } };

export function initDock() {
  const nav = document.createElement('nav');
  nav.className = 'dock'; nav.setAttribute('aria-label', 'Camadas');
  nav.innerHTML = `<div class="dock-bar"><div class="quick" role="group" aria-label="Modos"></div><button type="button" class="dock-toggle" aria-expanded="false" aria-controls="dock-panel">${svg(ICON_LAYERS)}<span>Camadas</span><b class="n" hidden></b><i class="chev"></i></button></div>
    <div class="dock-panel" id="dock-panel" role="region" aria-label="Camadas do mapa">
      <div class="dock-head"><i class="grab" aria-hidden="true"></i>
        <label class="dock-search">${svg(ICON_SEARCH)}<input type="search" placeholder="Procurar camada" aria-label="Procurar camada" enterkeyhint="search" autocomplete="off" spellcheck="false"><button type="button" class="clr" aria-label="Limpar" hidden>×</button></label>
        <button type="button" class="dock-off" hidden>Desligar tudo</button>
      </div>
      <div class="dock-body"></div>
      <p class="dock-none" hidden>Nenhuma camada com esse nome.</p>
    </div>
    <div class="dock-legends"></div>`;
  document.body.appendChild(nav);
  const $ = (s) => nav.querySelector(s);
  const toggle = $('.dock-toggle'), panel = $('.dock-panel'), body = $('.dock-body'), legends = $('.dock-legends');
  const search = $('.dock-search input'), clr = $('.dock-search .clr'), none = $('.dock-none'), offAll = $('.dock-off'), quick = $('.quick');

  // ─── open / closed ───
  const narrow = matchMedia('(max-width: 600px)');
  let open = narrow.matches ? false : load('ilisboa.dock', true) !== false;
  const setOpen = (v, save = true) => {
    open = v; nav.classList.toggle('open', v); toggle.setAttribute('aria-expanded', String(v));
    if (save && !narrow.matches) store('ilisboa.dock', v);
    if (!v && query) { search.value = ''; filter(); }
    fit();
  };
  toggle.addEventListener('click', () => setOpen(!open));
  // phones: a tap on the map folds the sheet away (the map is the point); a swipe down on its handle too
  addEventListener('pointerdown', (e) => { if (open && narrow.matches && !nav.contains(e.target)) setOpen(false, false); });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.activeElement === search && search.value) { search.value = ''; filter(); return; }
    if (e.key === 'Escape' && open && narrow.matches) setOpen(false, false);
    // "/" jumps to the search on a keyboard (unless typing somewhere already)
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable && !document.body.classList.contains('driving')) {
      e.preventDefault(); if (!open) setOpen(true); search.focus();
    }
  });
  { let y0 = null; const head = $('.dock-head');
    head.addEventListener('pointerdown', (e) => { if (narrow.matches && (e.target === head || e.target.classList.contains('grab'))) y0 = e.clientY; });
    addEventListener('pointerup', (e) => { if (y0 != null && e.clientY - y0 > 40) setOpen(false, false); y0 = null; }); }

  // ─── groups: fold state remembered; by default a group is open when something in it is on (and "Ao vivo" always) ───
  const folded = load('ilisboa.dock.folded', null);   // { group: true|false } once the user has touched a header
  const groups = new Map();
  function group(g) {
    let G = groups.get(g);
    if (G) return G;
    const s = document.createElement('section');
    s.dataset.g = g;
    s.innerHTML = `<button type="button" class="gh" aria-expanded="true"><i class="chev"></i><h2>${GROUPS[g] || g}</h2><span class="on-icons"></span><b class="cnt"></b></button><div class="grid"></div>`;
    G = { el: s, grid: s.querySelector('.grid'), head: s.querySelector('.gh'), folded: folded?.[g] ?? null };
    G.head.addEventListener('click', () => {
      G.folded = !isFolded(G, g);
      const f = load('ilisboa.dock.folded', {}); f[g] = G.folded; store('ilisboa.dock.folded', f);
      render();
    });
    groups.set(g, G);
    const order = Object.keys(GROUPS), rank = (k) => (order.indexOf(k) < 0 ? 99 : order.indexOf(k));
    const next = [...groups.entries()].filter(([k]) => k !== g && rank(k) > rank(g)).sort((a, b) => rank(a[0]) - rank(b[0]))[0]?.[1].el;
    body.insertBefore(s, next || null);
    return G;
  }
  const isFolded = (G, g) => (G.folded != null ? G.folded : !(g === 'live' || [...G.grid.children].some((t) => t.getAttribute('aria-pressed') === 'true')));

  // ─── search ───
  let query = '';
  function filter() {
    query = fold(search.value.trim());
    clr.hidden = !query;
    nav.classList.toggle('searching', !!query);
    render();
  }
  search.addEventListener('input', filter);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = body.querySelector('.tile:not([hidden])'); if (first) { first.click(); search.select(); } }
  });
  clr.addEventListener('click', () => { search.value = ''; filter(); search.focus(); });
  offAll.addEventListener('click', () => { for (const l of listLayers()) if (l.on) setLayer(l.id, false); });

  // ─── tiles ───
  const tiles = new Map(), legendEls = new Map();
  function render() {
    let n = 0, shown = 0;
    const all = listLayers();
    for (const l of all) {
      const G = group(l.group);
      let t = tiles.get(l.id);
      if (!t) {
        t = document.createElement('button');
        t.type = 'button'; t.className = 'tile'; t.dataset.id = l.id;
        t.innerHTML = `${svg(l.icon)}<span class="tx"><span class="t"></span><span class="s"></span></span>`;
        t.addEventListener('click', () => setLayer(l.id));
        G.grid.appendChild(t); tiles.set(l.id, t);
      }
      t.querySelector('.t').textContent = l.label;
      let st = ''; try { st = l.on ? l.status?.() || '' : ''; } catch { /* a layer's status must never break the dock */ }
      t.querySelector('.s').textContent = st;
      t.title = st ? `${l.label} · ${st}` : (l.about ? `${l.label} — ${l.about}` : l.label);
      t.setAttribute('aria-pressed', String(l.on));
      t.classList.toggle('wide', l.on);
      const hit = !query || fold(`${l.label} ${l.id} ${GROUPS[l.group] || ''} ${l.about || ''}`).includes(query);
      t.hidden = !hit; if (hit) shown++;
      if (l.on) n++;
      // legends: outside the panel, shown while the layer is on (also with the dock folded)
      if (l.legend) {
        let lg = legendEls.get(l.id);
        if (!lg) {
          lg = typeof l.legend === 'string' ? Object.assign(document.createElement('div'), { innerHTML: l.legend }) : l.legend;
          lg.classList.add('legend'); lg.dataset.layer = l.id; legendEls.set(l.id, lg); legends.appendChild(lg);
        }
        lg.hidden = !l.on;
      }
    }
    for (const [g, G] of groups) {
      const ts = [...G.grid.children], on = ts.filter((t) => t.getAttribute('aria-pressed') === 'true'), vis = ts.filter((t) => !t.hidden);
      const f = query ? false : isFolded(G, g);
      G.el.classList.toggle('folded', f); G.head.setAttribute('aria-expanded', String(!f));
      G.el.hidden = !vis.length;
      G.head.querySelector('.cnt').textContent = query ? vis.length : on.length ? `${on.length}/${ts.length}` : ts.length;
      G.head.querySelector('.cnt').classList.toggle('lit', !!on.length);
      // a folded group still says what is on in it: the icons of its active layers
      G.head.querySelector('.on-icons').innerHTML = f ? on.slice(0, 4).map((t) => t.querySelector('svg').outerHTML).join('') : '';
    }
    none.hidden = !query || shown > 0;
    offAll.hidden = n < 2 || !!query;
    nav.classList.toggle('many', all.length > 12);
    // modes (photo, drive): standalone buttons, always one tap away whatever the panel is doing
    for (const a of listActions()) {
      let b = quick.querySelector(`[data-a="${a.id}"]`);
      if (!b) {
        b = document.createElement('button'); b.type = 'button'; b.dataset.a = a.id;
        b.innerHTML = svg(a.icon);
        b.title = a.key ? `${a.label} (${a.key})` : a.label; b.setAttribute('aria-label', a.label);
        b.addEventListener('click', () => { if (narrow.matches && open) setOpen(false, false); a.run(); });
        quick.appendChild(b);
      }
      b.setAttribute('aria-pressed', String(!!a.active));
    }
    const nb = toggle.querySelector('.n');
    nb.hidden = !n; nb.textContent = n;
    fit();
  }

  // ─── room: the legends keep their height, the panel takes what's left (and scrolls) ───
  function fit() {
    // room under the button, down to whatever sits below in the same column (time slider, compass, coordinates…)
    const r = nav.getBoundingClientRect(), top = r.top;
    let floor = innerHeight - 76;
    const near = [...document.body.children].flatMap((el) => (el === nav ? [] : [el, ...el.children]));   // (fixed buttons can sit one level down, e.g. the assistant's)
    for (const el of near) {
      if (el.hidden || el.tagName === 'CANVAS') continue;
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || b.top < innerHeight * 0.45 || b.left > r.right || b.right < r.left) continue;
      if (getComputedStyle(el).position !== 'fixed') continue;
      floor = Math.min(floor, b.top - 8);
    }
    const avail = floor - top - 46;
    legends.style.maxHeight = ''; panel.style.maxHeight = '';
    if (narrow.matches) { legends.style.maxHeight = `${Math.max(120, avail - 6)}px`; return; }
    const ln = legends.childElementCount ? legends.offsetHeight : 0;
    if (!open) { legends.style.maxHeight = `${Math.max(120, avail)}px`; return; }
    const pn = panel.offsetHeight;
    if (pn + ln + 8 <= avail) return;   // everything fits
    // short window: the panel keeps at least ~55 % (or all it needs), the legends take the rest and scroll
    const ps = Math.min(pn, Math.max(avail * 0.55, avail - ln - 8));
    panel.style.maxHeight = `${Math.round(ps)}px`;
    if (ln) legends.style.maxHeight = `${Math.round(Math.max(90, avail - ps - 8))}px`;
  }
  addEventListener('resize', fit);
  new ResizeObserver(fit).observe(legends);
  narrow.addEventListener?.('change', () => setOpen(narrow.matches ? false : load('ilisboa.dock', true) !== false, false));

  let raf = 0;
  onLayersChange(() => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); });
  render();
  setOpen(open, false);
  return { open: () => setOpen(true), close: () => setOpen(false), search: (q) => { setOpen(true); search.value = q; filter(); } };
}
