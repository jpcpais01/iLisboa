// Emergency services for the Emergência layer: fire stations (bombeiros), ambulance bases, police (PSP/GNR) and
// hospital emergency departments (urgências), from the OSM extracts in data/raw.
//   node pipeline/emergency/stations.mjs   → public/layers/emergency.json
// Each entry: { k: 'fire' | 'amb' | 'police' | 'er', n: name, s: sub-kind, x, y } (local metres, x east, y north).
//   fire   s: 'rsb' Regimento de Sapadores (professional, Lisbon) | 'bv' bombeiros voluntários / mistos / municipais
//   amb    s: 'inem' | 'cvp' (Cruz Vermelha) — every bombeiros quartel also crews 112 ambulances, the client adds them
//   police s: 'psp' | 'gnr'
//   er     s: 'sns' public urgência | 'ped' public paediatric only | 'sub' public basic (SUB) | 'priv' private
// OSM tags hospitals' emergency=yes unevenly (CUF Tejo, Dona Estefânia, Luz Lisboa have none; Santa Cruz and Hospital
// do Mar have it but no walk-in urgência), so the urgência list is curated by name below and the tag is ignored.
import fs from 'node:fs';
import path from 'node:path';
import { loadOverpass, makeProjection } from '../lib/osm.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const proj = makeProjection(38.71375, -9.13975);

// hospitals with a 24 h urgência, matched on the OSM name (first match wins)
const ER = [
  [/^Hospital Santa Maria$/, 'sns', 'Hospital de Santa Maria'],
  [/^Hospital de São José$/, 'sns', 'Hospital de São José'],
  [/^Hospital São Francisco Xavier$/, 'sns', 'Hospital de São Francisco Xavier'],
  [/^Hospital Amadora-Sintra$/, 'sns', 'Hospital Fernando Fonseca (Amadora-Sintra)'],
  [/^Hospital Beatriz Ângelo$/, 'sns', 'Hospital Beatriz Ângelo (Loures)'],
  [/^Hospital Garcia de Orta$/, 'sns', 'Hospital Garcia de Orta (Almada)'],
  [/^Hospital de Cascais/, 'sns', 'Hospital de Cascais'],
  [/Hospital de Nossa Senhora do Rosário/, 'sns', 'Hospital do Barreiro'],
  [/Hospital de São Bernardo/, 'sns', 'Hospital de São Bernardo (Setúbal)'],
  [/Hospital (de )?Vila Franca de Xira/, 'sns', 'Hospital de Vila Franca de Xira'],
  [/Hospital Distrital do Montijo/, 'sub', 'Hospital do Montijo (urgência básica)'],
  [/^Serviço de Urgência Básica/, 'sub', 'SUB Sintra (urgência básica)'],
  [/^Hospital Dona Estefânia$/, 'ped', 'Hospital Dona Estefânia (pediátrica)'],
  [/^Hospital CUF Descobertas$/, 'priv', 'Hospital CUF Descobertas'],
  [/^Hospital CUF Tejo$/, 'priv', 'Hospital CUF Tejo'],
  [/^CUF Sintra$/, 'priv', 'Hospital CUF Sintra'],
  [/^Hospital da Luz Lisboa$/, 'priv', 'Hospital da Luz Lisboa'],
  [/^Hospital da Luz Oeiras$/, 'priv', 'Hospital da Luz Oeiras'],
  [/^Hospital da Luz - Setúbal$/, 'priv', 'Hospital da Luz Setúbal'],
  [/^Hospital dos Lusíadas$/, 'priv', 'Hospital Lusíadas Lisboa'],
  [/^Hospital Lusíadas Amadora$/, 'priv', 'Hospital Lusíadas Amadora'],
  [/^Hospital Cruz Vermelha$/, 'priv', 'Hospital da Cruz Vermelha'],
];
// police that answers 112 calls on the street: esquadras, postos, destacamentos, divisões. Not investigation,
// traffic, maritime, municipal, fiscal or administrative units.
const POLICE_NO = /Investiga|Judici|Marítim|Municipal|Florestal|Fiscal|Privada|Deontologia|Sociais|achados|Escola|Costeiro|Cavalo|Unidade|International|Laborat|Corrup|Capitania|Delega|Dire[cç]|Comando|Turismo|WEMOB|Proteção Civil|Atendimento|Corpo de Intervenção|Trânsito|Transportes|Intervenção|Headquarters|Colombo|Ponte 25/i;
const FIRE_NO = /AutoEuropa|Aeroporto/i;   // works and airport brigades don't turn out to the city

// 'Regimento de Sapadores Bombeiros - 3ª Companhia - Quartel de Alvalade' → 'Sapadores · Quartel de Alvalade'
function shortFire(n) {
  if (/Sapadores|Companhia/i.test(n) && !/Setúbal/.test(n)) {
    const q = n.match(/Quartel (d[aeo]s? )?[^-–]+$/i)?.[0] || n.match(/(Companhia de Intervenção Especial|\d\.?ª Companhia|Encarnação)/i)?.[0] || '';
    return `Sapadores · ${q.trim() || 'Regimento'}`;
  }
  return n.replace(/^Associação Humanitária (de |dos )?/i, '').replace(/^Bombeiros Voluntários/i, 'BV').trim();
}
function centre(e) {
  if (e.type === 'node') return proj.fwd(e.lat, e.lon);
  const pts = e.type === 'way' ? e.geometry : (e.members || []).filter((m) => m.role !== 'inner' && m.geometry).flatMap((m) => m.geometry);
  if (!pts?.length) return null;
  let x = 0, y = 0; for (const p of pts) { const [a, b] = proj.fwd(p.lat, p.lon); x += a; y += b; }
  return [x / pts.length, y / pts.length];
}

const out = [], seen = new Set(), wards = [];
for (const f of fs.readdirSync(path.join(ROOT, 'data/raw')).filter((f) => f.endsWith('.osm.json.gz')).sort()) {
  for (const e of loadOverpass(path.join(ROOT, 'data/raw', f))) {
    const t = e.tags || {}; if (!t) continue;
    const id = e.type[0] + e.id; if (seen.has(id)) continue;
    if (t.emergency === 'emergency_ward_entrance' && e.type === 'node') { seen.add(id); wards.push(proj.fwd(e.lat, e.lon)); continue; }
    const name = (t.name || '').trim(), op = t.operator || '';
    let k = null, s = '', n = name;
    if (t.amenity === 'fire_station') {
      if (FIRE_NO.test(name + ' ' + op)) continue;
      k = 'fire'; s = /Sapadores|Companhia/i.test(name) ? 'rsb' : 'bv'; n = shortFire(name) || 'Quartel de bombeiros';
    } else if (t.emergency === 'ambulance_station') {
      k = 'amb'; s = /Cruz Vermelha/i.test(name + op) ? 'cvp' : 'inem'; n = name || op || 'Base de ambulâncias';
      if (/^INEM$/.test(n)) n = 'Base INEM';
    } else if (t.amenity === 'police') {
      if (POLICE_NO.test(name)) continue;
      const gnr = /GNR|Guarda Nacional|Guada Nacional|Posto Territorial|Subdestacamento|Destacamento Territorial/i.test(name + ' ' + op);
      const psp = /PSP|Segurança Pública|Esquadra|Divisão Policial|Posto Policial/i.test(name + ' ' + op);
      if (!gnr && !psp && name) continue;   // named but neither force (e.g. a private security firm)
      k = 'police'; s = gnr ? 'gnr' : 'psp'; n = name || (gnr ? 'Posto da GNR' : 'Esquadra da PSP');
    } else if (t.amenity === 'hospital' || t.healthcare === 'hospital') {
      const m = ER.find(([re]) => re.test(name)); if (!m) continue;
      k = 'er'; s = m[1]; n = m[2];
    }
    if (!k) continue;
    const c = centre(e); if (!c) continue;
    seen.add(id);
    out.push({ k, n, s, x: Math.round(c[0]), y: Math.round(c[1]) });
  }
}
// one entry per place: the same station is often both a node and a building outline, or split across extracts
const keep = [];
for (const o of out) {
  const dup = keep.find((q) => q.k === o.k && Math.hypot(q.x - o.x, q.y - o.y) < (o.k === 'er' ? 600 : 120) && (o.k === 'er' ? q.n === o.n : true));
  if (!dup) keep.push(o);
}
// hospitals: drive to the urgência door when OSM marks it (within the campus)
for (const o of keep) if (o.k === 'er') {
  let best = null, bd = 450;
  for (const w of wards) { const d = Math.hypot(w[0] - o.x, w[1] - o.y); if (d < bd) { bd = d; best = w; } }
  if (best) { o.x = Math.round(best[0]); o.y = Math.round(best[1]); o.door = 1; }
}
keep.sort((a, b) => a.k.localeCompare(b.k) || a.n.localeCompare(b.n, 'pt'));
const count = {}; for (const o of keep) count[o.k + ':' + o.s] = (count[o.k + ':' + o.s] || 0) + 1;
fs.writeFileSync(path.join(ROOT, 'public/layers/emergency.json'), JSON.stringify({ t: new Date().toISOString().slice(0, 10), src: 'OpenStreetMap', stations: keep }));
console.log(count, keep.filter((o) => o.k === 'er').map((o) => o.n + (o.door ? ' (porta)' : '')));
