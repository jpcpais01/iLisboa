// Bottom-right corner: a live readout of the view (centre lat/lon, camera altitude, heading, tilt) that copies itself
// on a tap, a small ⓘ that holds the data credits the licences ask for, and a compass ring round Alfacinha's nest
// (rotates with the heading; a tap on the ring turns the view to face north).
//   const coords = initCoords({ camera, controls, canvas, origin, waterY, curve, attribution, invalidate, busy })
//   coords.update()   every frame (cheap: touches the DOM only when a shown value changes)
import * as THREE from 'three';
import './coords.css';
import { yieldToPanels } from './yield.js';

const PT = !/^en/i.test(navigator.language || 'pt');
const L = PT
  ? { copy: 'Copiar posição e link', copied: 'Copiado', fail: 'Não deu para copiar', info: 'Fontes dos dados', north: 'Apontar a norte', alt: 'Altitude', head: 'rumo', tilt: 'inclinação', credits: 'Dados e licenças', pts: ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'] }
  : { copy: 'Copy position and link', copied: 'Copied', fail: "Couldn't copy", info: 'Data sources', north: 'Face north', alt: 'Altitude', head: 'heading', tilt: 'tilt', credits: 'Data & licences', pts: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] };

// every source the map is drawn from, with the credit line its licence asks for
const SOURCES = [
  [['Ruas, edifícios, usos do solo', 'Streets, buildings, land use'], '© OpenStreetMap contributors', 'ODbL', 'https://www.openstreetmap.org/copyright'],
  [['Relevo', 'Terrain'], 'Copernicus DEM GLO-30 © DLR e.V., © Airbus Defence and Space GmbH, provided under COPERNICUS by the EU and ESA', '', 'https://spacedata.copernicus.eu/collections/copernicus-digital-elevation-model'],
  [['Alturas dos edifícios', 'Building heights'], 'LiDAR 2024 © Direção-Geral do Território', 'CC BY 4.0', 'https://cdd.dgterritorio.gov.pt/'],
  [['Resto de Portugal', 'Rest of Portugal'], 'Sentinel-2 cloudless 2024 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2024)', 'CC BY-NC-SA 4.0', 'https://s2maps.eu'],
  [['Relevo do país', 'Country terrain'], 'AWS Terrain Tiles (SRTM, GEBCO and others)', '', 'https://registry.opendata.aws/terrain-tiles/'],
  [['Fundo do Tejo', 'Tagus riverbed'], 'EMODnet Bathymetry', 'CC BY 4.0', 'https://emodnet.ec.europa.eu/en/bathymetry'],
  [['Tempo', 'Weather'], 'Open-Meteo · IPMA', 'CC BY 4.0', 'https://open-meteo.com/'],
];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sp = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');   // 12 400 (narrow no-break space, as printed in PT)
const altTxt = (m) => {   // 7 m · 345 m · 1 240 m · 12,4 km
  if (m >= 9950) return `${(m / 1000).toFixed(m < 99500 ? 1 : 0).replace('.', PT ? ',' : '.')} km`;
  const q = m < 100 ? 1 : m < 1000 ? 5 : 10;
  return `${sp(Math.round(m / q) * q)} m`;
};
const dms = (v, pos, neg) => {
  const a = Math.abs(v), d = Math.floor(a), mf = (a - d) * 60, m = Math.floor(mf), s = (mf - m) * 60;
  return `${d}°${String(m).padStart(2, '0')}′${s.toFixed(1).padStart(4, '0')}″${v >= 0 ? pos : neg}`;
};
const point = (h) => L.pts[Math.round(((h % 360) + 360) % 360 / 45) % 8];

export function initCoords({ camera, controls, canvas, origin, waterY = 0, curve = () => 0, invalidate, busy = () => false }) {
  // the local tangent plane of the pipeline (x east, -z north), inverted
  const p = (origin.lat * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p), mLon = 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p);
  const toLL = (x, z) => [origin.lat - z / mLat, origin.lon + x / mLon];

  // ─── the readout ───
  const box = document.createElement('div'); box.className = 'coords';
  box.innerHTML = `
    <button type="button" class="co-i" aria-label="${L.info}" title="${L.info}" aria-expanded="false"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.4v.2"/></svg></button>
    <button type="button" class="co-read" title="${L.copy}" aria-label="${L.copy}">
      <span class="co-ll"><b class="co-lat"></b><b class="co-lon"></b></span>
      <span class="co-sub"><span class="co-alt"></span><i>·</i><span class="co-hd"></span><i>·</i><span class="co-tl"></span></span>
      <span class="co-ok" aria-live="polite"></span>
    </button>
    <section class="co-sheet" role="dialog" aria-label="${L.credits}" hidden>
      <h3>${L.credits}</h3>
      <ul>${SOURCES.map(([what, who, lic, url]) => `<li><small>${esc(what[PT ? 0 : 1])}</small><a href="${url}" target="_blank" rel="noopener">${esc(who)}</a>${lic ? `<em>${lic}</em>` : ''}</li>`).join('')}</ul>
    </section>`;
  document.body.appendChild(box);
  const $ = (s) => box.querySelector(s);
  const el = { lat: $('.co-lat'), lon: $('.co-lon'), alt: $('.co-alt'), hd: $('.co-hd'), tl: $('.co-tl') }, read = $('.co-read'), ok = $('.co-ok'), sheet = $('.co-sheet'), info = $('.co-i');

  // ─── the compass: a glazed ring round the swallow's nest ───
  const nest = document.querySelector('.alf-nest');
  let rose = null, ring = null;
  if (nest) {
    ring = document.createElement('span'); ring.className = 'alf-compass';
    // 100 units = the ring's 88 px; the nest's rim is r 36.4, so the band runs r 36.4 → 50
    const ticks = Array.from({ length: 36 }, (_, i) => i * 10).filter((a) => a).map((a) => { const big = a % 90 === 0, mid = a % 30 === 0; return `<line class="${big ? 'b' : mid ? 'm' : ''}" x1="50" y1="${big ? 1.6 : 2.4}" x2="50" y2="${big ? 6.4 : mid ? 5.4 : 4.4}" transform="rotate(${a} 50 50)"/>`; }).join('');
    ring.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true">
      <circle class="band" cx="50" cy="50" r="43.2"/>
      <g class="rose">${ticks}<path class="needle" d="M50 0.6 L53.4 5.6 L46.6 5.6 Z"/><text class="n" x="50" y="13.2">N</text></g>
      <circle class="hit" cx="50" cy="50" r="44"/>
    </svg>`;
    nest.appendChild(ring);
    rose = ring.querySelector('.rose');
    const hit = ring.querySelector('.hit');
    hit.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); faceNorth(); });
    hit.addEventListener('pointerdown', (e) => e.stopPropagation());
    nest.title = nest.getAttribute('aria-label') || '';
    ring.setAttribute('title', L.north);
  }

  // ─── never on top of a card: the readout and the nest step aside whenever a panel opens under them (src/ui/yield.js) ───
  yieldToPanels([
    { el: box },
    ...(nest ? [{ el: nest, mark: nest.closest('.alf') || nest, pad: 12, round: true }] : []),
  ], { peers: '.hud, .sun, .dock-toggle, .alf-bird' });

  // ─── values ───
  const _d = new THREE.Vector3(), _u = new THREE.Vector3();
  function view() {
    camera.getWorldDirection(_d);
    let hx = _d.x, hz = _d.z;
    if (Math.hypot(hx, hz) < 1e-3) { _u.set(0, 1, 0).applyQuaternion(camera.quaternion); hx = _u.x; hz = _u.z; }   // straight down: the screen's up
    const head = ((Math.atan2(hx, -hz) * 180) / Math.PI + 360) % 360;
    const tilt = (Math.acos(THREE.MathUtils.clamp(-_d.y, -1, 1)) * 180) / Math.PI;   // 0 = straight down, as Google Earth
    const P = camera.position, T = controls.target;
    const alt = P.y - waterY + curve(P.x, -P.z);
    const [lat, lon] = toLL(T.x, T.z);
    return { head, tilt, alt, lat, lon };
  }
  let last = {}, lastRose = NaN;
  const set = (k, v) => { if (last[k] !== v) { last[k] = v; el[k].textContent = v; } };
  function update() {
    const v = view();
    set('lat', `${Math.abs(v.lat).toFixed(5)}° ${v.lat >= 0 ? 'N' : 'S'}`);
    set('lon', `${Math.abs(v.lon).toFixed(5)}° ${v.lon >= 0 ? 'E' : PT ? 'O' : 'W'}`);
    set('alt', `▲ ${altTxt(Math.max(0, v.alt))}`);
    set('hd', `${Math.round(v.head) % 360}° ${point(v.head)}`);
    set('tl', `${Math.round(v.tilt)}°`);
    if (rose && Math.abs(v.head - lastRose) > 0.05) { lastRose = v.head; rose.setAttribute('transform', `rotate(${-v.head} 50 50)`); ring.classList.toggle('north', Math.abs(((v.head + 540) % 360) - 180) < 0.6); }
  }

  // ─── tap: copy a tidy block (decimal + DMS coordinates, the view's numbers, and a link that opens this exact view) ───
  function text() {
    const v = view(), P = camera.position, T = controls.target;
    const link = `${location.origin}${location.pathname}#${[...P.toArray(), ...T.toArray()].map((n) => n.toFixed(1)).join(',')},${camera.fov.toFixed(1)}`;
    return [
      `${v.lat.toFixed(6)}, ${v.lon.toFixed(6)}`,
      `${dms(v.lat, 'N', 'S')} ${dms(v.lon, 'E', 'W')}`,
      `${L.alt} ${altTxt(Math.max(0, v.alt))} · ${L.head} ${Math.round(v.head) % 360}° ${point(v.head)} · ${L.tilt} ${Math.round(v.tilt)}°`,
      link,
    ].join('\n');
  }
  async function copy(s) {
    try { await navigator.clipboard.writeText(s); return true; } catch { /* older webviews */ }
    const ta = document.createElement('textarea'); ta.value = s; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0;top:0';
    document.body.appendChild(ta); ta.select(); let r = false; try { r = document.execCommand('copy'); } catch { r = false; } ta.remove(); return r;
  }
  let okT;
  read.onclick = async () => {
    const done = await copy(text());
    ok.textContent = done ? `✓ ${L.copied}` : L.fail;
    box.classList.add('flash'); clearTimeout(okT); okT = setTimeout(() => box.classList.remove('flash'), 1500);
    navigator.vibrate?.(8);
  };

  // ─── credits sheet ───
  const showSheet = (v) => { sheet.hidden = !v; info.setAttribute('aria-expanded', String(v)); box.classList.toggle('sheet', v); };
  info.onclick = (e) => { e.stopPropagation(); showSheet(sheet.hidden); };
  addEventListener('pointerdown', (e) => { if (!sheet.hidden && !box.contains(e.target)) showSheet(false); }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape') showSheet(false); });

  // ─── face north: orbit round the target, shortest way, ~0.7 s; any touch on the map lets go ───
  let anim = 0;
  function faceNorth() {
    if (busy()) return;
    const h = view().head, a0 = ((h + 540) % 360) - 180;   // (-180, 180]
    if (Math.abs(a0) < 0.5) { ring?.classList.remove('nudge'); void ring?.offsetWidth; ring?.classList.add('nudge'); return; }
    const off0 = camera.position.clone().sub(controls.target), t0 = performance.now(), dur = 420 + Math.abs(a0) * 2.4, id = ++anim, axis = new THREE.Vector3(0, 1, 0), aR = (a0 * Math.PI) / 180;
    const stop = () => { anim++; };
    canvas.addEventListener('pointerdown', stop, { once: true }); canvas.addEventListener('wheel', stop, { once: true });
    const step = (now) => {
      if (id !== anim) return;
      const k = Math.min(1, (now - t0) / dur), e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      camera.position.copy(controls.target).add(off0.clone().applyAxisAngle(axis, aR * e));
      camera.lookAt(controls.target); controls.update(); invalidate();
      if (k < 1) requestAnimationFrame(step);
      else { canvas.removeEventListener('pointerdown', stop); canvas.removeEventListener('wheel', stop); controls.dispatchEvent({ type: 'end' }); }
    };
    requestAnimationFrame(step);
  }

  update();
  return { update, faceNorth, text, el: box };
}
