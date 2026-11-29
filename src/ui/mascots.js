// Regional mascots for the guide in the corner. Lisbon keeps the ceramic swallow (Alfacinha); around it, the region
// being looked at brings its own little glazed character, drawn in the same hand: chunky shapes, one big glinting
// eye, a blush, white glaze highlights, and the same part names so the shared animations (bob, blink, preen, flap
// in flight, feet tucked away) work on all of them.
//   MASCOTS[id] = { svg, pt: { name, sub, hello }, en: {…} }      regionAt(lat, lon, current) → id
//
// Parts every drawing may have: .wing (moves in idle preen + flight flap), .wing-b (only shown in flight),
// .foot (hidden in flight), .eye/.glint (blink), .blush, .shine. Each mascot sets its own pivots in assistant.css.

const svg = (id, body) => `<svg class="alf-svg m-${id}" viewBox="0 0 72 64" aria-hidden="true">${body}</svg>`;
const eye = (x, y, r = 3.6) => `<circle class="eye-w" cx="${x}" cy="${y}" r="${r}"/><circle class="eye" cx="${x - 0.4}" cy="${y + 0.2}" r="${(r * 0.64).toFixed(2)}"/><circle class="glint" cx="${x - 1.2}" cy="${y - 0.7}" r="${(r * 0.24).toFixed(2)}"/>`;
// a ring of spines around (cx, cy): n points between radius r0 and r1, a little uneven like a real urchin
const spines = (cx, cy, r0, r1, n) => {
  let d = '';
  for (let i = 0; i < n; i++) {
    const a0 = ((i - 0.5) / n) * Math.PI * 2, a1 = (i / n) * Math.PI * 2, a2 = ((i + 0.5) / n) * Math.PI * 2, r = r1 - (i % 3 === 1 ? 2.2 : 0);
    const p = (a, rr) => `${(cx + Math.cos(a) * rr).toFixed(1)} ${(cy + Math.sin(a) * rr).toFixed(1)}`;
    d += `${i ? 'L' : 'M'}${p(a0, r0)} L${p(a1, r)} L${p(a2, r0)} `;
  }
  return d + 'Z';
};

export const MASCOTS = {
  // ─── Lisboa: the Bordallo Pinheiro swallow ───
  lisboa: {
    svg: svg('lisboa', `
  <path class="tail" d="M44 35 C52 33 60 27 69 21 C64 30 62 33 59 36 C63 37 66 39 70 43 C61 43 52 42 44 40 Z"/>
  <g class="wing-b"><path d="M34 30 C42 18 52 13 62 12 C56 20 49 28 40 34 Z"/></g>
  <path class="body" d="M10 29 C10 19 17 13 25 13 C32 13 36 18 37 23 C42 24 47 28 49 34 C50 41 43 47 32 47 C20 47 10 40 10 29 Z"/>
  <path class="belly" d="M14 35 C18 43 26 46 34 45.6 C41 45.2 46 42 47 37 C41 41 33 42 25 40 C20 39 16 37 14 35 Z"/>
  <path class="throat" d="M11.5 31 C12.5 35 15.5 37 19 37.4 C17.8 34.6 16.6 32.4 15.8 30.4 Z"/>
  <path class="beak" d="M11 26.4 L3.6 28.6 L11.2 30.4 Z"/>
  <ellipse class="blush" cx="21.5" cy="31.5" rx="2.6" ry="1.5"/>
  ${eye(18.6, 24.2)}
  <g class="wing"><path d="M27 29 C33 25 42 25 50 29 C56 32 59 35 61 39 C53 38 45 38 38 37 C32 36 28 33 27 29 Z"/><path class="feather" d="M38 31.5 C44 31.5 50 33.5 55 36.5"/></g>
  <path class="shine" d="M17 16.5 C20.5 14.6 25 14.6 28 16.4"/><path class="shine s2" d="M38 26.5 C41 27.3 44 29 46 31.4"/>
  <path class="foot" d="M27 46.5 v3.6 M32 46.6 v3.6"/>`),
    pt: { name: 'Alfacinha', sub: 'a tua guia de Lisboa', hello: 'Olá! Sou a Alfacinha. Pergunta-me o que quiseres sobre Lisboa: transportes ao vivo, o tempo, os bairros, os monumentos…' },
    en: { name: 'Alfacinha', sub: 'your Lisbon guide', hello: "Olá! I'm Alfacinha. Ask me anything about Lisbon: live transport, the weather, neighbourhoods, landmarks…" },
  },

  // ─── Sintra: a little dragon in the Pena palace's red and ochre ───
  sintra: {
    svg: svg('sintra', `
  <path class="d-tail" d="M47 39 C56 42 63 39 64.5 32 C65.4 27.6 62.6 24.6 59.6 25.6"/>
  <path class="d-tip" d="M61.5 20.2 L56.4 24.4 L62.2 27.6 Z"/>
  <g class="wing-b"><path d="M37 27 C38 16 45 9 55 7.4 C53.6 12 54.6 15.6 52.4 19.6 C49.4 23 44 25.6 37 27 Z"/></g>
  <path class="d-spike" d="M31.5 19.4 L35.6 14.6 L37.4 21 Z M38.6 22.4 L43.6 18.6 L44.2 25.2 Z M45.4 27 L50.6 24.6 L50 31 Z"/>
  <ellipse class="d-body" cx="38.5" cy="36" rx="13.5" ry="10.6"/>
  <ellipse class="d-belly" cx="35.5" cy="40.4" rx="9" ry="6"/>
  <path class="d-band" d="M28.6 38.6 C32 40 37 40.2 41.8 39 M29.8 42.4 C33 43.4 37 43.4 40.6 42.6"/>
  <path class="d-horn" d="M18.8 15.4 L20.4 6.6 L25 14.4 Z M26.4 14.8 L30.8 7.8 L31.4 16.6 Z"/>
  <circle class="d-body" cx="23" cy="25" r="11.4"/>
  <ellipse class="d-body" cx="12.6" cy="29.6" rx="8" ry="6"/>
  <ellipse class="d-snout" cx="9.4" cy="31.6" rx="4.6" ry="3.2"/>
  <circle class="d-nostril" cx="6.6" cy="29.4" r="0.9"/>
  <path class="d-mouth" d="M5.6 33.2 C8.6 35 12.2 35 15.4 33.2"/>
  <ellipse class="blush" cx="19.6" cy="31.4" rx="2.6" ry="1.5"/>
  ${eye(19.4, 23.4)}
  <g class="wing"><path d="M33 31 C34.4 22.6 41.6 17 51.6 15.4 C50.2 20 51.6 23 49.6 27 C47 31 41 33.6 33 34 Z"/><path class="feather" d="M37 31 C40.6 26.4 44.6 22.6 50 19.6 M40.4 32.4 C44 30 46.6 27.6 49 24.4"/></g>
  <path class="shine" d="M16.2 16.6 C19.6 14.6 23.8 14.4 27 15.8"/><path class="shine s2" d="M40.6 27.4 C44 28 47 30 49 32.6"/>
  <path class="foot" d="M32 46 v4 M42 46 v4"/>`),
    pt: { name: 'Dragão da Pena', sub: 'o teu guia de Sintra', hello: 'Olá! Sou o Dragão da Pena, cá de cima da serra de Sintra. Pergunta-me o que quiseres: palácios, comboios, o tempo (há sempre um nevoeirozinho)…' },
    en: { name: 'Pena Dragon', sub: 'your Sintra guide', hello: "Olá! I'm the Pena Dragon, from up in the Sintra hills. Ask me anything: palaces, trains, the weather (there's always a bit of mist)…" },
  },

  // ─── Cascais / Estoril: a seagull in a Portuguese sailor's cap ───
  cascais: {
    svg: svg('cascais', `
  <path class="g-tail" d="M44 35 C51 34 57 31 63 27.6 C61.6 33 59 37 55 40.4 C51 41.4 47 41.2 44 40 Z"/>
  <path class="g-tip" d="M63 27.6 C61.6 33 59 37 55 40.4 C57.6 36.4 59.6 32.4 63 27.6 Z"/>
  <g class="wing-b"><path d="M34 30 C42 18 52 13 62 12 C56 20 49 28 40 34 Z"/><path class="g-tipb" d="M56 12.6 C58 12.2 60 12 62 12 C60 14.6 58.6 16.6 56.8 18.6 Z"/></g>
  <path class="g-body" d="M10 29 C10 19 17 13 25 13 C32 13 36 18 37 23 C42 24 47 28 49 34 C50 41 43 47 32 47 C20 47 10 40 10 29 Z"/>
  <path class="g-beak" d="M11 25.6 L2.6 28.4 C5 30.6 8 31.2 11.4 31 Z"/><circle class="g-spot" cx="5.4" cy="29.6" r="0.95"/>
  <ellipse class="blush" cx="21.5" cy="31.5" rx="2.6" ry="1.5"/>
  ${eye(18.6, 24.4)}
  <g class="wing"><path d="M27 29 C33 25 42 25 50 29 C56 32 59 35 61 39 C53 38 45 38 38 37 C32 36 28 33 27 29 Z"/><path class="g-tipw" d="M52 31.6 C56 33.6 59 35.8 61 39 C57.4 38.6 54.4 38.4 50.6 38 Z"/><path class="feather" d="M37 31.5 C43 31.5 47 32.6 50.6 34"/></g>
  <path class="g-ribbon" d="M32.4 16.6 L39.6 20.6 L37.6 22.6 L34.4 19.4 Z M33.4 17.4 L37.4 23.6 L35 24.4 L33 19.6 Z"/>
  <path class="g-crown" d="M12.4 14.8 C10.8 9.4 19.4 6.6 26.4 6.8 C33.6 7 39 9.6 37 14.4 C30 11.6 19.6 11.8 12.4 14.8 Z"/>
  <path class="g-band" d="M13.2 14.4 C19.8 11.4 29.6 11.4 35.6 14 L34.8 18.6 C28.6 16 20.4 16 14.6 18.8 Z"/>
  <path class="g-anchor" d="M24.6 13.2 v3.6 M23 15.6 C23.4 16.8 25.8 16.8 26.2 15.6 M23.6 13.8 h2"/>
  <path class="shine" d="M15.6 10.6 C19 8.8 24 8.2 28.6 8.6"/><path class="shine s2" d="M38 26.5 C41 27.3 44 29 46 31.4"/>
  <path class="foot" d="M27 46.5 v3.6 M32 46.6 v3.6"/>`),
    pt: { name: 'Gaivota Marinheira', sub: 'a tua guia de Cascais e Estoril', hello: 'Olá, marinheiro! Sou a Gaivota de Cascais. Pergunta-me o que quiseres: praias, comboios para Lisboa, o vento, o mar…' },
    en: { name: 'Sailor Gull', sub: 'your Cascais & Estoril guide', hello: "Ahoy! I'm the Cascais Gull. Ask me anything: beaches, trains to Lisbon, the wind, the sea…" },
  },

  // ─── Setúbal / Arrábida: a bottlenose dolphin of the Sado, leaping ───
  setubal: {
    svg: svg('setubal', `
  <path class="p-fluke" d="M57 30.4 C59.4 24.4 64.6 20.6 70 19.6 C67.8 24.4 67.8 27.4 69.8 31.6 C65.6 31.2 61.4 31.8 57 33.4 Z"/>
  <path class="p-fin" d="M32.6 18.4 C34.4 11.6 38.6 8.2 44.6 7.2 C42.2 11.4 42.2 15.4 44.4 19.8 Z"/>
  <path class="p-body" d="M3.6 33.4 C5.6 30.4 8.6 29.2 11.6 28.6 C15.6 20.4 25.6 16.4 35.6 17 C47.6 17.8 56.6 23.6 61 31.6 C58.6 32.8 56 33 53.6 32.8 C48 38 40 42 30 42.6 C22 43 15.4 40.4 12 37.4 C8.8 37.2 5.8 35.8 3.6 33.4 Z"/>
  <path class="p-belly" d="M11.4 36.4 C16.4 41 25.6 43.2 33.6 42.2 C41.6 41.2 48.6 38 53.6 32.8 C45.6 36.2 36 38 27 37.8 C21 37.6 15.8 37 11.4 36.4 Z"/>
  <path class="p-mouth" d="M4.6 33.8 C7.6 35 10.8 35.2 14 34.2"/>
  <ellipse class="blush" cx="19.6" cy="33.6" rx="2.6" ry="1.5"/>
  ${eye(17.4, 27.6, 3.3)}
  <g class="wing"><path d="M27.6 36.6 C27 41.6 24.6 45.6 20.6 48.4 C26.8 47.6 32 44.4 34 38.6 Z"/></g>
  <g class="wing-b"></g>
  <path class="shine" d="M19 21.4 C23.6 18.8 29.6 17.8 34.6 18.4"/><path class="shine s2" d="M45 21.6 C49 23.2 52.6 25.6 55 28.4"/>
  <g class="foot"><path class="p-wave" d="M14 53 C20 49.2 26 49.2 32 53 C38 56.8 44 56.8 50 53"/><circle class="p-drop" cx="11" cy="48.6" r="1.3"/><circle class="p-drop" cx="53.4" cy="48.2" r="1.1"/><circle class="p-drop" cx="49.4" cy="45.6" r="0.8"/></g>`),
    pt: { name: 'Roaz do Sado', sub: 'o teu guia de Setúbal e da Arrábida', hello: 'Olá! Sou o Roaz, um dos golfinhos que vivem no Sado. Pergunta-me o que quiseres: praias da Arrábida, o ferry para Tróia, o tempo…' },
    en: { name: 'Sado Dolphin', sub: 'your Setúbal & Arrábida guide', hello: "Olá! I'm Roaz, one of the dolphins who live in the Sado. Ask me anything: Arrábida's beaches, the Tróia ferry, the weather…" },
  },

  // ─── Barreiro / Seixal: a little steam engine of the old Sul e Sueste line, chimney in a sweep's top hat ───
  barreiro: {
    svg: svg('barreiro', `
  <g class="wing"><circle class="t-steam" cx="27.4" cy="7.2" r="3.6"/><circle class="t-steam" cx="33.6" cy="4.6" r="2.8"/><circle class="t-steam" cx="38.8" cy="3.4" r="2"/></g>
  <g class="wing-b"></g>
  <path class="t-cab" d="M43 14.6 H59.4 V43 H43 Z"/>
  <path class="t-roof" d="M41.4 12.4 H61 C61.6 12.4 62 12.8 62 13.4 V15.6 H40.4 V13.4 C40.4 12.8 40.8 12.4 41.4 12.4 Z"/>
  <rect class="t-window" x="46.4" y="18.4" width="9.6" height="9" rx="2"/>
  <path class="t-boiler" d="M16 22.6 H45 V41.4 H16 Z"/>
  <path class="t-hoop" d="M27 22.6 V41.4 M37 22.6 V41.4"/>
  <path class="t-dome" d="M30 22.8 C30 17.6 38 17.6 38 22.8 Z"/>
  <path class="t-hat" d="M19.2 22.8 L19.8 12.4 H27.8 L28.4 22.8 Z"/>
  <path class="t-hatband" d="M19.6 16.4 H28 V19 H19.4 Z"/>
  <path class="t-brim" d="M17 12.6 H30.6 C31.2 12.6 31.4 11.4 30.6 11 H17 C16.2 11.4 16.4 12.6 17 12.6 Z"/>
  <circle class="t-front" cx="15.4" cy="32" r="10.6"/>
  <circle class="t-face" cx="15.4" cy="32" r="8.4"/>
  <path class="t-beam" d="M4.6 42 H26.4 V45.6 H4.6 Z"/>
  <path class="t-mouth" d="M11.6 36.4 C13.6 38.2 17.2 38.2 19.2 36.4"/>
  <ellipse class="blush" cx="10" cy="34.6" rx="1.9" ry="1.2"/><ellipse class="blush" cx="20.8" cy="34.6" rx="1.9" ry="1.2"/>
  ${eye(12.2, 30.4, 2.6)}${eye(18.8, 30.4, 2.6)}
  <path class="shine" d="M20 25.6 C26 24.6 34 24.6 42 25.4"/><path class="shine s2" d="M8.6 26.8 C9.8 24.8 11.6 23.6 13.6 23.2"/>
  <g class="foot"><circle class="t-wheel" cx="24" cy="45" r="5"/><circle class="t-wheel" cx="37.6" cy="45" r="5"/><circle class="t-wheel" cx="52.6" cy="45.6" r="4"/>
    <circle class="t-hub" cx="24" cy="45" r="1.6"/><circle class="t-hub" cx="37.6" cy="45" r="1.6"/><circle class="t-hub" cx="52.6" cy="45.6" r="1.3"/><path class="t-rod" d="M24 45 H37.6"/></g>`),
    pt: { name: 'Vaporzinho', sub: 'o teu guia do Barreiro e do Seixal', hello: 'Pouca-terra, pouca-terra! Sou o Vaporzinho da linha do Barreiro. Pergunta-me o que quiseres: barcos para Lisboa, comboios, o tempo na Margem Sul…' },
    en: { name: 'Little Steamer', sub: 'your Barreiro & Seixal guide', hello: "Choo choo! I'm the Little Steamer of the Barreiro line. Ask me anything: ferries to Lisbon, trains, the weather on the south bank…" },
  },

  // ─── Mafra / Ericeira: a sea urchin (ouriço) surfing the Ericeira reef break ───
  ericeira: {
    svg: svg('ericeira', `
  <g class="wing"><path class="u-wave" d="M45 48.6 C48.6 36.4 58.6 29.6 69.4 34.6 C63.4 34.2 59.4 37.4 59.4 43 C59.4 45.4 60.4 47.2 62 48.6 Z"/><path class="u-foam" d="M69.4 34.6 C63.4 34.2 59.4 37.4 59.4 43 C57.2 38 61.4 32.4 69.4 34.6 Z"/></g>
  <g class="wing-b"></g>
  <path class="u-spine" d="${spines(29, 28.6, 11.6, 19, 18)}"/>
  <circle class="u-body" cx="29" cy="28.6" r="12.6"/>
  <path class="u-dots" d="M33 18.6 h0.01 M38.4 23.6 h0.01 M40 30.4 h0.01 M36.6 36.4 h0.01 M28 16.8 h0.01 M22.2 18.8 h0.01"/>
  <path class="u-board" d="M3.4 45.4 C12 40.6 48 39.4 66.4 44 C52 50.6 17 51.6 3.4 45.4 Z"/>
  <path class="u-stripe" d="M8 45.4 C22 43.2 46 42.6 61.6 44.6"/><path class="u-stripe2" d="M10.4 46.8 C24 45 46 44.6 59 46"/>
  <path class="u-mouth" d="M20.6 33.4 C22.6 35.6 26.2 35.6 28.2 33.4"/>
  <ellipse class="blush" cx="18.4" cy="31.8" rx="2.2" ry="1.3"/><ellipse class="blush" cx="31" cy="31.8" rx="2.2" ry="1.3"/>
  ${eye(20.8, 27, 3.1)}${eye(28.4, 26.6, 3.3)}
  <path class="shine" d="M20.4 20 C23.6 17.4 28 16.6 32 17.6"/>
  <g class="foot"><path class="u-spray" d="M2.6 40.2 l-1.6 -2 M5.6 38.6 l-0.6 -2.6 M64.4 49.4 l2.4 1.4"/></g>`),
    pt: { name: 'Ouriço Surfista', sub: 'o teu guia de Mafra e da Ericeira', hello: 'Boas ondas! Sou o Ouriço da Ericeira. Pergunta-me o que quiseres: o mar, o vento, o Palácio de Mafra, como chegar…' },
    en: { name: 'Surfing Urchin', sub: 'your Mafra & Ericeira guide', hello: "Good waves! I'm the Ericeira Urchin. Ask me anything: the surf, the wind, Mafra Palace, getting here…" },
  },

  // ─── Loures / Odivelas: a saloio donkey with a felt hat and striped saddlebags ───
  loures: {
    svg: svg('loures', `
  <path class="b-tail" d="M57.4 30 C62.4 30.6 64.6 35 63.6 40.4"/><path class="b-tuft" d="M63.6 39 C66.4 41 66 45 63 46.4 C61.4 44.6 61.4 41.4 63.6 39 Z"/>
  <path class="b-ear2" d="M24.8 16.6 C24.6 9.4 26.6 4.4 30.2 2.6 C31.6 7.6 30.4 13.4 28 18 Z"/>
  <path class="b-leg" d="M34 42 V50 M51 42 V50"/>
  <ellipse class="b-body" cx="44" cy="34.6" rx="15.6" ry="10"/>
  <path class="b-leg" d="M38.6 42.4 V50.6 M55.6 41.4 V49.6"/>
  <g class="foot"><path class="b-hoof" d="M32.2 49.2 h3.6 v2.2 h-3.6 Z M36.8 49.8 h3.6 v2.2 h-3.6 Z M49.2 49.2 h3.6 v2.2 h-3.6 Z M53.8 48.8 h3.6 v2.2 h-3.6 Z"/></g>
  <path class="b-blanket" d="M36 25.2 C41.6 23.2 49.6 23.2 55.2 25.6 L56.4 36.6 C49.6 39 41.6 39 34.8 36.8 Z"/>
  <path class="b-stripe" d="M35.4 29 C41.8 27.4 49.4 27.4 55.6 29.4 M35.2 33.2 C41.8 34.8 49.6 34.8 56 33"/>
  <path class="b-fringe" d="M35.6 37.4 v1.6 M39.4 38.2 v1.6 M43.2 38.6 v1.6 M47 38.6 v1.6 M50.8 38.2 v1.6 M54.6 37.4 v1.6"/>
  <path class="b-body" d="M22 20 C27 18.6 32 21 35.4 26 L37.6 33 C34 36.4 28 36 25 32.4 Z"/>
  <path class="b-mane" d="M23.6 18.6 C28.4 17.2 33.4 20.4 36.4 25.8 L34.4 26.6 C31.6 22.6 27.6 20.4 23.6 21 Z"/>
  <ellipse class="b-body" cx="19.6" cy="27" rx="10" ry="9.2"/>
  <ellipse class="b-muzzle" cx="11.4" cy="31.4" rx="7.2" ry="5.8"/>
  <circle class="b-nostril" cx="6.8" cy="30.2" r="0.95"/>
  <path class="b-mouth" d="M6.4 34 C8.6 35.4 11.6 35.6 14 34.4"/>
  <ellipse class="blush" cx="19.4" cy="31.8" rx="2.6" ry="1.5"/>
  ${eye(18.6, 24.4)}
  <g class="wing"><path class="b-ear" d="M17.6 18.4 C14.2 12 13.6 5.6 16 1.8 C20.2 4.6 22 11.4 21.4 18 Z"/><path class="b-inner" d="M17.8 15.6 C16 11.4 15.8 7.6 16.8 5.4 C18.8 7.6 19.8 11.4 19.6 15.4 Z"/></g>
  <path class="b-brim" d="M13 18.8 C16 17 27 17 30.4 18.8 C27 20.2 16 20.2 13 18.8 Z"/>
  <path class="b-crown" d="M16.6 18.4 C16.8 13.4 26.6 13.4 26.8 18.4 Z"/><path class="b-band" d="M16.7 16.6 H26.7 V18.4 H16.6 Z"/>
  <path class="shine" d="M23.4 20.6 C25.6 20.4 27.6 21 29 22"/><path class="shine s2" d="M40 26.4 C44 25.6 48 25.6 52 26.6"/>`),
    pt: { name: 'Burro Saloio', sub: 'o teu guia de Loures e Odivelas', hello: 'Olá, vizinho! Sou o Burro Saloio, das hortas de Loures e Odivelas. Pergunta-me o que quiseres: o Metro, os autocarros, o tempo, os sítios…' },
    en: { name: 'Saloio Donkey', sub: 'your Loures & Odivelas guide', hello: "Olá, neighbour! I'm the Saloio Donkey, from the market gardens of Loures and Odivelas. Ask me anything: the Metro, buses, the weather, places…" },
  },
};

// Where each mascot lives, as a few seats per region (town centres, lat/lon). Any point takes the region of the
// nearest seat, so places with no mascot of their own (Amadora, Oeiras, Almada, Montijo, the rest of Portugal) borrow
// their nearest neighbour's. Lisbon has extra seats so its own parishes stay Lisbon right up to the city limit.
const SEATS = {
  lisboa: [[38.7139, -9.1394], [38.6970, -9.2060], [38.7680, -9.0940], [38.7600, -9.1600], [38.7450, -9.1900], [38.7300, -9.1150], [38.7480, -9.1400], [38.7050, -9.1650], [38.7550, -9.2150], [38.7800, -9.1250]],
  sintra: [[38.7979, -9.3906], [38.7870, -9.3900], [38.7670, -9.2970], [38.7570, -9.2550], [38.7990, -9.4470], [38.7900, -9.3450], [38.8300, -9.3400], [38.7620, -9.4350]],
  cascais: [[38.6979, -9.4215], [38.7050, -9.3980], [38.6870, -9.3350], [38.7300, -9.4720], [38.7250, -9.3750], [38.7400, -9.4300]],
  setubal: [[38.5244, -8.8882], [38.4870, -8.9800], [38.5690, -8.9010], [38.4450, -9.1000], [38.4700, -8.9300]],
  barreiro: [[38.6630, -9.0720], [38.6400, -9.1010], [38.6200, -9.1150], [38.6500, -8.9900], [38.6050, -9.0700], [38.6350, -9.0400]],
  ericeira: [[38.9370, -9.3270], [38.9630, -9.4180], [38.9320, -9.2560], [38.8930, -9.3000], [38.9000, -9.4000]],
  loures: [[38.8310, -9.1680], [38.7930, -9.1830], [38.7940, -9.1050], [38.8970, -9.1180], [38.7740, -9.1970], [38.8170, -9.2100], [38.8650, -9.1050]],
};
const KX = Math.cos((38.72 * Math.PI) / 180);   // degrees of longitude are shorter here
const nearest = (lat, lon, seats) => { let best = Infinity; for (const [a, b] of seats) { const dx = (lon - b) * KX, dy = lat - a, d = dx * dx + dy * dy; if (d < best) best = d; } return Math.sqrt(best) * 111.2; };   // km

// Region at (lat, lon). With `current`, the border is sticky: another region must be clearly closer (by 15 % and
// 300 m) before it takes over, so sweeping along a boundary doesn't make the guide flicker between two mascots.
export function regionAt(lat, lon, current) {
  let id = 'lisboa', d = Infinity;
  for (const k in SEATS) { const dk = nearest(lat, lon, SEATS[k]); if (dk < d) { d = dk; id = k; } }
  if (current && current !== id && SEATS[current]) {
    const dc = nearest(lat, lon, SEATS[current]);
    if (d > dc * 0.85 || dc - d < 0.3) return current;
  }
  return id;
}
