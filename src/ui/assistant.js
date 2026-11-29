// Alfacinha: the Lisbon guide in the corner. A little ceramic swallow (the Bordallo Pinheiro andorinhas on Lisbon's
// façades) perches bottom right; a tap and it flies toward the middle and opens a calm chat. Answers stream from
// /api/assistant (Claude with the app's own data as tools + web search); it can move the camera, switch layers and
// follow vehicles, which happens here.
//   initAssistant({ camera, controls, canvas, marks, live, hud, ll, mobile })
// "Ask the map": layers register analysis tools (registerLayer({ ask }) / registerAskTool, src/layers/registry.js); they're
// sent with each question, and when the model calls one the turn pauses, the tool runs here and the turn resumes.
import { setLayer, listLayers, listAskTools, getAskTool, geo } from '../layers/registry.js';
import { createLabels } from '../layers/labels.js';
import { MASCOTS, regionAt } from './mascots.js';
import './assistant.css';

const PT = !/^en/i.test(navigator.language || 'pt');
const T = PT ? {
  title: 'Alfacinha', sub: 'a tua guia de Lisboa', ph: 'Pergunta sobre Lisboa…', hello: 'Olá! Sou a Alfacinha. Pergunta-me o que quiseres sobre Lisboa: transportes ao vivo, o tempo, os bairros, os monumentos…',
  tips: ['Onde anda o elétrico 28?', 'Vai chover hoje?', 'Mostra-me o Castelo', 'Qual a freguesia mais densa?', 'Há aviões a aterrar?'],
  open: 'Falar com a Alfacinha', close: 'Fechar', reset: 'Nova conversa', send: 'Enviar', thinking: 'a pensar', back: 'Toca para voltar à conversa',
  busy: 'Estou com muita gente a perguntar ao mesmo tempo. Tenta outra vez daqui a um minuto.', minute: 'Muitas perguntas seguidas! Dá-me um minuto para respirar.', day: 'Por hoje já falámos muito. Volta amanhã!',
  off: 'Ainda estou a acordar: o assistente não está configurado neste site.', fail: 'Perdi o fio à meada. Tenta outra vez?', retry: 'Tentar outra vez', sources: 'Fontes',
} : {
  title: 'Alfacinha', sub: 'your Lisbon guide', ph: 'Ask about Lisbon…', hello: "Olá! I'm Alfacinha. Ask me anything about Lisbon: live transport, the weather, neighbourhoods, landmarks…",
  tips: ['Where is tram 28 now?', 'Will it rain today?', 'Show me the castle', 'Densest parish?', 'Any planes landing?'],
  open: 'Talk to Alfacinha', close: 'Close', reset: 'New chat', send: 'Send', thinking: 'thinking', back: 'Tap to go back to the chat',
  busy: 'Lots of people are asking right now. Try again in a minute.', minute: 'Lots of questions in a row! Give me a minute.', day: "We've talked a lot today. Come back tomorrow!",
  off: "I'm still waking up: the assistant isn't configured on this site.", fail: 'I lost the thread. Try again?', retry: 'Try again', sources: 'Sources',
};

// the guide's look comes from the region being viewed: Lisbon's ceramic swallow, or a neighbour's mascot (./mascots.js)
export const BIRD = MASCOTS.lisboa.svg;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// tiny, safe markdown: paragraphs, - lists, 1. lists, **bold**, *italic*, `code`, [text](https://…)
function md(src) {
  const inline = (s) => esc(s)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = []; let list = null;
  for (const line of String(src).split('\n')) {
    const ul = /^\s*[-•*]\s+(.*)/.exec(line), ol = /^\s*\d+[.)]\s+(.*)/.exec(line);
    if (ul || ol) { const tag = ul ? 'ul' : 'ol'; if (!list || list.tag !== tag) { if (list) out.push(`</${list.tag}>`); list = { tag }; out.push(`<${tag}>`); } out.push(`<li>${inline((ul || ol)[1])}</li>`); continue; }
    if (list) { out.push(`</${list.tag}>`); list = null; }
    if (line.trim()) out.push(`<p>${inline(line.replace(/^#+\s*/, ''))}</p>`);
  }
  if (list) out.push(`</${list.tag}>`);
  return out.join('');
}

const KEY = 'ilisboa.alfacinha';
export function initAssistant({ camera, controls, canvas = document.querySelector('canvas'), marks, live, hud, ll, mobile }) {
  const root = document.createElement('div'); root.className = 'alf';
  root.innerHTML = `
    <button type="button" class="alf-nest" aria-label="${T.open}"><span class="alf-slot"></span></button>
    <section class="alf-panel" role="dialog" aria-label="${T.title}" hidden>
      <header class="alf-head"><span class="alf-perch"></span>
        <div class="alf-name"><b>${T.title}</b><small>${T.sub}</small></div>
        <button type="button" class="alf-reset" title="${T.reset}" aria-label="${T.reset}"><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4"/></svg></button>
        <button type="button" class="alf-x" title="${T.close}" aria-label="${T.close}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </header>
      <div class="alf-body"><div class="alf-log" aria-live="polite"></div><div class="alf-rail" aria-hidden="true"><i></i></div></div>
      <form class="alf-form"><textarea rows="1" maxlength="1000" placeholder="${T.ph}" enterkeyhint="send"></textarea>
        <button type="submit" class="alf-send" aria-label="${T.send}"><svg viewBox="0 0 24 24"><path d="M5 12h12M12 6l6 6-6 6"/></svg></button></form>
    </section>
    <button type="button" class="alf-peek" hidden></button>
    <div class="alf-bird"><div class="alf-who">${BIRD}</div></div>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const nest = $('.alf-nest'), panel = $('.alf-panel'), log = $('.alf-log'), form = $('.alf-form'), ta = $('textarea'), bird = $('.alf-bird'), peek = $('.alf-peek');

  // ─── history (this browser only) ───
  let msgs = [];
  try { msgs = JSON.parse(localStorage.getItem(KEY) || '[]').filter((m) => m && typeof m.content === 'string').slice(-24); } catch { msgs = []; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(msgs.slice(-24))); } catch { /* private mode */ } };

  function bubble(role, html, cls = '') {
    const el = document.createElement('div'); el.className = `alf-m ${role} ${cls}`; el.innerHTML = html; log.appendChild(el); return el;
  }
  function render() {
    log.innerHTML = '';
    bubble('a', md(who().hello), 'hello');
    for (const m of msgs) bubble(m.role === 'user' ? 'u' : 'a', m.role === 'user' ? `<p>${esc(m.content)}</p>` : md(m.content) + (m.sources?.length ? srcs(m.sources) : ''));
    if (!msgs.length) {
      const t = document.createElement('div'); t.className = 'alf-tips';
      t.innerHTML = T.tips.map((q) => `<button type="button">${esc(q)}</button>`).join('');
      t.onclick = (e) => { const b = e.target.closest('button'); if (b) ask(b.textContent); };
      log.appendChild(t);
    }
    scroll(true);
  }
  const srcs = (list) => `<div class="alf-src"><span>${T.sources}</span>${list.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(host(s.url))}</a>`).join('')}</div>`;
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  let stick = true;
  log.addEventListener('scroll', () => { stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40; });
  // chat-style: pinned to the newest message. Opening / sending jumps there instantly; streaming follows smoothly
  // unless the reader has scrolled up to read something older
  const scroll = (force) => {
    if (!force && !stick) return;
    log.scrollTo({ top: log.scrollHeight, behavior: force ? 'instant' : 'smooth' });
    if (force) { stick = true; requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; }); }
  };

  // ─── opening: the swallow flies from its nest to the panel's perch ───
  let open = false, flying = null;
  const place = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  // where the perch will be once the panel has settled (offsets ignore the panel's opening transform)
  const perchAt = () => { const h = $('.alf-head'), p = $('.alf-perch'); return { x: panel.offsetLeft + h.offsetLeft + p.offsetLeft, y: panel.offsetTop + h.offsetTop + p.offsetTop }; };
  function flyBird(from, to, dur, done) {
    flying?.cancel();
    const dx = to.x - from.x, dy = to.y - from.y, lift = -Math.min(120, 40 + Math.hypot(dx, dy) * 0.22);
    bird.style.left = `${to.x}px`; bird.style.top = `${to.y}px`;
    bird.classList.add('fly'); if (dx > 0) bird.classList.add('east'); else bird.classList.remove('east');
    flying = bird.animate([
      { transform: `translate(-50%,-50%) translate(${-dx}px,${-dy}px) scale(1)` },
      { transform: `translate(-50%,-50%) translate(${-dx * 0.45}px,${-dy * 0.45 + lift}px) scale(1.18)`, offset: 0.5 },
      { transform: 'translate(-50%,-50%) translate(0,0) scale(1)' },
    ], { duration: dur, easing: 'cubic-bezier(.45,.05,.3,1)' });
    flying.onfinish = () => { bird.classList.remove('fly', 'east'); flying = null; done?.(); };
  }
  function sit() {   // park the bird on its current spot without animation
    const pk = root.classList.contains('peeking') && peek.getBoundingClientRect();
    const to = pk ? { x: pk.left + 34, y: pk.top + pk.height / 2 } : open ? perchAt() : place($('.alf-slot'));
    bird.style.left = `${to.x}px`; bird.style.top = `${to.y}px`;
    bird.classList.toggle('perched', open);
  }
  // wide screens: the chat docks on the right edge where the layer dock lives, so the dock folds away while it's open
  // (and comes back after); opening the dock while chatting closes the chat
  const dock = document.querySelector('.dock'), dockBtn = dock?.querySelector('.dock-toggle'), wide = matchMedia('(min-width: 641px)');
  let dockWas = false, dockBusy = false;
  const foldDock = (v) => { if (!dockBtn || !wide.matches) return; if (v) { dockWas = dock.classList.contains('open'); if (dockWas) { dockBusy = true; dockBtn.click(); dockBusy = false; } } else if (dockWas && !dock.classList.contains('open')) { dockBusy = true; dockBtn.click(); dockBusy = false; dockWas = false; } };
  if (dock) new MutationObserver(() => { if (!dockBusy && open && wide.matches && dock.classList.contains('open')) { dockWas = false; setOpen(false); } }).observe(dock, { attributes: true, attributeFilter: ['class'] });
  function setOpen(v) {
    if (v === open) return;
    foldDock(v);
    const from = place(bird);
    open = v; root.classList.toggle('open', v); peek.hidden = true;
    if (v) {
      panel.hidden = false; render(); panel.classList.remove('in'); void panel.offsetWidth;
      setTimeout(() => panel.classList.add('in'), 120);
      flyBird(from, perchAt(), 820, () => { bird.classList.add('perched'); if (!mobile) ta.focus(); });
    } else {
      panel.classList.remove('in'); bird.classList.remove('perched'); ta.blur();
      flyBird(from, place($('.alf-slot')), 760);
      setTimeout(() => { if (!open) panel.hidden = true; }, 320);
    }
  }
  // ─── hand-made scrollbar: a glazed cobalt pill on a dotted rail (the native one is hidden) ───
  const rail = $('.alf-rail'), thumb = rail.firstElementChild;
  let idle;
  function railSync(show) {
    const H = log.clientHeight, S = log.scrollHeight, over = S - H > 2;
    rail.classList.toggle('off', !over); if (!over) return;
    const rh = rail.clientHeight, th = Math.max(28, (rh * H) / S), y = ((rh - th) * log.scrollTop) / (S - H);
    thumb.style.height = `${th}px`; thumb.style.transform = `translateY(${y}px)`;
    if (show) { rail.classList.add('on'); clearTimeout(idle); idle = setTimeout(() => rail.classList.remove('on'), 1300); }
  }
  log.addEventListener('scroll', () => railSync(true), { passive: true });
  new ResizeObserver(() => { if (stick) log.scrollTop = log.scrollHeight; railSync(); }).observe(log);
  new MutationObserver(() => railSync()).observe(log, { childList: true, subtree: true, characterData: true });
  thumb.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation(); thumb.setPointerCapture(e.pointerId); rail.classList.add('drag'); log.style.scrollBehavior = 'auto';
    const y0 = e.clientY, s0 = log.scrollTop, k = (log.scrollHeight - log.clientHeight) / Math.max(1, rail.clientHeight - thumb.offsetHeight);
    const mv = (ev) => { log.scrollTop = s0 + (ev.clientY - y0) * k; };
    const up = () => { rail.classList.remove('drag'); log.style.scrollBehavior = ''; thumb.removeEventListener('pointermove', mv); thumb.removeEventListener('pointerup', up); thumb.removeEventListener('pointercancel', up); railSync(true); };
    thumb.addEventListener('pointermove', mv); thumb.addEventListener('pointerup', up); thumb.addEventListener('pointercancel', up);
  });
  rail.addEventListener('pointerdown', (e) => {   // a click on the rail pages toward it
    if (e.target !== rail) return;
    const r = thumb.getBoundingClientRect();
    log.scrollBy({ top: (e.clientY < r.top ? -1 : 1) * log.clientHeight * 0.85, behavior: 'smooth' });
  });

  nest.onclick = () => setOpen(true);
  bird.onclick = () => { if (!open) setOpen(true); else if (root.classList.contains('peeking')) unpeek(); };
  $('.alf-x').onclick = () => setOpen(false);
  $('.alf-reset').onclick = () => { if (busy) ctl?.abort(); msgs = []; save(); render(); ta.focus(); };
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && open && document.activeElement === ta) setOpen(false); });
  addEventListener('resize', () => { if (!flying) sit(); });
  addEventListener('alf:resit', () => { if (!flying) sit(); });   // the nest moved (e.g. it rises above the Medir panel on phones)
  requestAnimationFrame(sit);
  // phones: when something is shown on the map, the sheet folds down to a peek so the city is visible
  function peekAt(text) {
    if (!mobile && innerWidth > 640) return;
    root.classList.add('peeking'); panel.classList.remove('in');
    setTimeout(() => { if (root.classList.contains('peeking')) { panel.hidden = true; sit(); } }, 300);
    peek.hidden = false; peek.innerHTML = `<span>${esc(text.replace(/[*_`#]/g, '').slice(0, 140))}${text.length > 140 ? '…' : ''}</span><small>${T.back}</small>`;
    requestAnimationFrame(() => { const pk = peek.getBoundingClientRect(); flyBird(place(bird), { x: pk.left + 34, y: pk.top + pk.height / 2 }, 600); });
  }
  function unpeek() { const from = place(bird); root.classList.remove('peeking'); peek.hidden = true; panel.hidden = false; void panel.offsetWidth; panel.classList.add('in'); flyBird(from, perchAt(), 600); scroll(true); }
  peek.onclick = unpeek;

  // ─── the keyboard on phones: keep the sheet above it ───
  const vv = window.visualViewport;
  if (vv) {
    const fit = () => { const kb = Math.max(0, innerHeight - vv.height - vv.offsetTop); root.style.setProperty('--kb', `${kb}px`); if (open && !flying) sit(); };
    vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
  }
  ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(110, ta.scrollHeight)}px`; });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  form.onsubmit = (e) => { e.preventDefault(); const q = ta.value.trim(); if (q && !busy) { ta.value = ''; ta.style.height = 'auto'; ask(q); } };

  // ─── what the viewer is doing, for "aqui" questions ───
  function state() {
    const t = controls.target, g = viewPoint(), [lat, lon] = toLatLon(g.x, g.y);
    const f = live.following;
    return {
      view: { lat, lon, range: Math.round(Math.hypot(camera.position.x - g.x, camera.position.z + g.y, camera.position.y - g.z) || camera.position.distanceTo(t)) },
      guide: region,
      live: hud.live(), hour: hud.live() ? null : hhmm(hud.hour()),
      selected: marks.selected?.name || null, following: f ? `${f.key} ${f.id}` : null,
      layers: listLayers().filter((l) => l.on).map((l) => l.id), lang: navigator.language || 'pt-PT',
      catalog: listLayers().map((l) => ({ id: l.id, label: l.label, about: l.about || '', on: l.on, status: safe(l.status) })),
    };
  }
  const safe = (f) => { try { return String(f?.() || '').slice(0, 80); } catch { return ''; } };
  const toolDefs = () => listAskTools().map(({ name, description, input_schema, label }) => ({ name, description, input_schema, label }));
  async function runLocal(c) {   // a browser tool the model called: its result goes back as JSON
    const t = getAskTool(c.name);
    if (!t) return { id: c.id, content: JSON.stringify({ error: `no tool ${c.name} in this browser` }), is_error: true };
    try {
      if (t.layer) setLayer(t.layer, true);   // its data loads with the layer, and the user sees what is being measured
      const r = await Promise.race([Promise.resolve().then(() => t.run(c.input || {})), new Promise((_, no) => setTimeout(() => no(new Error('timed out after 20 s')), 20000))]);
      const out = JSON.stringify(r ?? null);
      return { id: c.id, content: out.length > 12000 ? out.slice(0, 12000) + '…(cut)' : out, is_error: !!r?.error };
    } catch (e) { return { id: c.id, content: JSON.stringify({ error: String(e?.message || e) }), is_error: true }; }
  }

  // ─── pins: numbered results of an analysis, standing on the ground ───
  const pinLabels = createLabels(camera, canvas, 'alf-pins');
  let pins = [], pinRaf = 0;
  function setPins(list = []) {
    pins = list;
    pinLabels.set(list.map((p) => {
      const v = ll(p.lat, p.lon), x = v.x, y = -v.z, z = (live.ground?.at?.(x, y) ?? 0) + 3;
      return { x, y, z, maxD: 60000, cls: 'alf-pin', html: `<b>${p.n}</b><span>${esc(p.label)}</span>`, onClick: () => marks.flyTo(x, y, 450, { orbit: true }) };
    }));
    pinLabels.show(list.length > 0);
    cancelAnimationFrame(pinRaf);
    const tick = () => { pinLabels.update(); if (pins.length) pinRaf = requestAnimationFrame(tick); };
    if (list.length) tick();
  }
  function framePins(list) {
    const ps = list.map((p) => { const v = ll(p.lat, p.lon); return [v.x, -v.z]; });
    const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    marks.flyTo(cx, cy, Math.min(12000, Math.max(ps.length > 1 ? 700 : 450, ext * 1.25 + 300)), { orbit: true });
  }
  const o = ll(0, 0), e1 = ll(0, 0.01), n1 = ll(0.01, 0);   // the viewer's tangent plane, inverted from two probes
  const mLon = (e1.x - o.x) / 0.01, mLat = -(n1.z - o.z) / 0.01, lat0 = o.z / mLat, lon0 = -o.x / mLon;
  const toLatLon = (x, y) => [lat0 + y / mLat, lon0 + x / mLon].map((v) => Math.round(v * 1e5) / 1e5);
  geo.toLatLon = toLatLon; geo.toLocal = (lat, lon) => { const v = ll(lat, lon); return [v.x, -v.z]; };
  const hhmm = (h) => { const H = Math.floor(h), M = Math.round((h - H) * 60); return `${String(H % 24).padStart(2, '0')}:${String(M % 60).padStart(2, '0')}`; };

  // ─── the guide changes with the region in view ───
  // The spot that matters is where the centre of the screen meets the ground (not the point under the camera: a
  // tilted view from Lisbon can be looking at Almada). March the view ray down onto the terrain; looking at the
  // horizon, take the ground ~25 km out along it. A region must hold for a moment before the mascot swaps, and
  // regionAt() keeps borders sticky, so sweeping the view never makes it flicker.
  const ray = { x: 0, y: 0, z: 0 };
  function viewPoint() {
    const c = camera.position, t = controls.target, gz = (x, y) => live.ground?.at?.(x, y) ?? 0;
    let dx = t.x - c.x, dy = -(t.z - c.z), dz = t.y - c.y; const n = Math.hypot(dx, dy, dz) || 1; dx /= n; dy /= n; dz /= n;
    const cx = c.x, cy = -c.z, cz = c.y, far = 25000;
    let prev = 0, hit = -1;
    for (let s = 40; s <= far; s *= 1.18) { if (cz + dz * s <= gz(cx + dx * s, cy + dy * s)) { hit = s; break; } prev = s; }
    if (hit < 0) { const s = dz < 0 ? Math.min(far, -cz / dz) : far; ray.x = cx + dx * s; ray.y = cy + dy * s; ray.z = 0; return ray; }
    for (let i = 0; i < 10; i++) { const m = (prev + hit) / 2; if (cz + dz * m <= gz(cx + dx * m, cy + dy * m)) hit = m; else prev = m; }
    ray.x = cx + dx * hit; ray.y = cy + dy * hit; ray.z = cz + dz * hit; return ray;
  }
  let region = 'lisboa', want = null, wantT = 0, swapping = null;
  const who = () => MASCOTS[region][PT ? 'pt' : 'en'];
  const nameEl = $('.alf-name b'), subEl = $('.alf-name small'), whoEl = $('.alf-who');
  function label() {
    const w = who(); nameEl.textContent = w.name; subEl.textContent = w.sub;
    panel.setAttribute('aria-label', w.name); nest.setAttribute('aria-label', PT ? `Falar com: ${w.name}` : `Talk to ${w.name}`);
    const h = log.querySelector('.alf-m.hello'); if (h) h.innerHTML = md(w.hello);
  }
  function swapTo(id, instant) {
    if (id === region) return;
    region = id; root.dataset.guide = id;
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) { whoEl.innerHTML = MASCOTS[id].svg; label(); return; }
    swapping?.cancel();
    // the old one spins away into a little burst of glaze, the new one pops out of it
    const poof = document.createElement('i'); poof.className = 'alf-poof'; bird.appendChild(poof);
    poof.animate([{ transform: 'translate(-50%,-50%) scale(0.3)', opacity: 0.9 }, { transform: 'translate(-50%,-50%) scale(1.5)', opacity: 0 }], { duration: 520, delay: 160, easing: 'cubic-bezier(.2,.8,.3,1)' }).onfinish = () => poof.remove();
    swapping = whoEl.animate([{ transform: 'scale(1) rotate(0)', opacity: 1 }, { transform: 'scale(0.15) rotate(-35deg)', opacity: 0 }], { duration: 200, easing: 'cubic-bezier(.5,0,.9,.4)' });
    swapping.onfinish = () => {
      whoEl.innerHTML = MASCOTS[region].svg; label();
      swapping = whoEl.animate([
        { transform: 'scale(0.2) rotate(20deg)', opacity: 0 }, { transform: 'scale(1.18) rotate(-4deg)', opacity: 1, offset: 0.6 },
        { transform: 'scaleX(1.06) scaleY(0.92)', offset: 0.8 }, { transform: 'scale(1) rotate(0)', opacity: 1 },
      ], { duration: 460, easing: 'cubic-bezier(.3,.7,.4,1)' });
      swapping.onfinish = () => { swapping = null; };
    };
  }
  function watchRegion(first) {
    if (document.hidden) return;
    const g = viewPoint(), [lat, lon] = toLatLon(g.x, g.y), id = regionAt(lat, lon, region);
    if (first) { swapTo(id, true); return; }
    if (id === region) { want = null; return; }
    const now = performance.now();
    if (want !== id) { want = id; wantT = now; return; }
    if (now - wantT > 650 && !flying) { want = null; swapTo(id); }
  }
  label(); watchRegion(true); setInterval(watchRegion, 250);

  // ─── actions the assistant asks for ───
  const SCALE = { street: 350, neighbourhood: 1100, city: 4200 };
  function act(a, lastText) {
    if (a.type === 'show') {
      const ok = a.qid && marks.select(a.qid, { orbit: true });
      if (!ok && isFinite(a.lat)) { const p = ll(a.lat, a.lon); marks.flyTo(p.x, -p.z, SCALE[a.scale] || 1100, { orbit: true }); }
      peekAt(lastText() || a.label || '');
    } else if (a.type === 'mark') {
      setPins(a.places || []); if (a.places?.length) framePins(a.places);
      peekAt(lastText() || a.title || '');
    } else if (a.type === 'layer') setLayer(a.layer, a.on);
    else if (a.type === 'follow') {
      if (a.kind !== 'planes') setLayer(a.kind, true);   // planes always fly; their toggle is only the markers
      let n = 0; const tick = () => { live.follow(a.kind, a.id); if (!live.following && n++ < 20) setTimeout(tick, 400); };
      tick(); peekAt(lastText() || '');
    }
  }

  // ─── asking ───
  let busy = false, ctl = null;
  async function ask(q) {
    if (busy) return;
    if (root.classList.contains('peeking')) unpeek();
    busy = true; root.classList.add('busy');
    log.querySelector('.alf-tips')?.remove();
    msgs.push({ role: 'user', content: q }); save();
    bubble('u', `<p>${esc(q)}</p>`); stick = true; scroll(true);
    const el = bubble('a', '<div class="alf-status"><i></i><i></i><i></i><span></span></div>', 'live');
    const status = el.querySelector('.alf-status span'); status.textContent = T.thinking;
    let text = '', sources = [], pending = [], gotText = false;
    const paint = () => { el.innerHTML = md(text) + (pending.length ? `<div class="alf-status"><i></i><i></i><i></i><span>${esc(pending[pending.length - 1])}</span></div>` : '') + (sources.length ? srcs(sources) : ''); scroll(); };
    ctl = new AbortController();
    const fail = (msg, retry) => {
      el.classList.add('err'); el.innerHTML = `<p>${esc(msg)}</p>` + (retry ? `<button type="button" class="alf-retry">${T.retry}</button>` : '');
      if (retry) el.querySelector('button').onclick = () => { el.remove(); msgs.pop(); log.lastElementChild?.remove(); ask(q); };
      msgs.pop(); save();
    };
    setPins([]);
    try {
      const base = { messages: msgs.map(({ role, content }) => ({ role, content })), state: state(), tools: toolDefs() };
      let body = base;
      for (let hop = 0; hop < 5; hop++) {
        const r = await fetch('/api/assistant', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          fail(r.status === 429 ? T[j.scope] || T.minute : r.status === 503 ? T.off : T.fail, r.status >= 500 && r.status !== 503);
          return;
        }
        const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', pause = null;
        for (;;) {
          const { value, done } = await rd.read(); if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const line = buf.slice(0, i).replace(/^data: /, ''); buf = buf.slice(i + 2);
            let ev; try { ev = JSON.parse(line); } catch { continue; }
            if (ev.t === 'text') { text += ev.d; gotText = true; pending = []; paint(); }
            else if (ev.t === 'tool') { pending.push(ev.label); paint(); }
            else if (ev.t === 'action') act(ev, () => text.trim());
            else if (ev.t === 'sources') { sources = ev.list || []; paint(); }
            else if (ev.t === 'client') pause = ev;
            else if (ev.t === 'error') { if (!text) { fail(ev.msg === 'busy' ? T.busy : T.fail, true); return; } }
          }
        }
        if (!pause) break;
        // the model asked for tools that run here, on the map's own data: run them, then let it carry on
        const results = await Promise.all(pause.calls.map(runLocal));
        if (text && !text.endsWith('\n')) text += '\n\n';
        body = { ...base, state: state(), resume: { token: pause.token, results } };
      }
      if (!text.trim()) { fail(T.fail, true); return; }
      pending = []; paint(); el.classList.remove('live');
      msgs.push({ role: 'assistant', content: text.trim(), sources }); save();
    } catch (err) {
      if (err.name !== 'AbortError') fail(T.fail, true); else el.remove();
    } finally { busy = false; ctl = null; root.classList.remove('busy'); }
  }

  return { get guide() { return region; }, setGuide: (id) => { if (MASCOTS[id]) swapTo(id); }, open: () => setOpen(true), close: () => setOpen(false), ask: (q) => { setOpen(true); setTimeout(() => ask(q), 500); }, get isOpen() { return open; } };
}
