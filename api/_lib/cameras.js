// Public road cameras around Lisbon: who runs them, where they stand, which way they look.
// Only feeds their operators publish for anyone to watch; we show the operator's own image URL (never a copy) and credit them.
//  · Lusoponte (ponte 25 de Abril, ponte Vasco da Gama): lusoponte.pt/transito, JPEG stills refreshed every 60 s.
//    The site names the spot ("Acessos Norte", "Nó de Almada", "Viaduto Sul") but gives no coordinates: positions are ours, approximate.
//  · Brisa (A1, A2), as published by Via Verde (viaverde.pt › Informação de trânsito): coordinates from their camera list,
//    PNG stills about every minute. The header burnt into each image says which way it looks ("Orientação: Lisboa");
//    read by eye on 2026-11-29 — cameras without that line are pan-tilt and turn.
// Kept here (not only fetched) so the layer still knows every camera if the Via Verde list changes shape or blocks us.
export const LUSOPONTE = [
  // id, name, place, lat, lon, look (toward), image
  ['lp-p25n', 'Ponte 25 de Abril · Acessos Norte', 'Alcântara', 38.7128, -9.1786, null, 'https://www.lusoponte.pt/assets/cam1_P25_00001.jpg'],
  ['lp-p25s', 'Ponte 25 de Abril · Nó de Almada', 'Almada', 38.6648, -9.1722, null, 'https://www.lusoponte.pt/assets/cam2_P25_00001.jpg'],
  ['lp-pvgn', 'Ponte Vasco da Gama · Acessos Norte', 'Sacavém', 38.7884, -9.0978, null, 'https://www.lusoponte.pt/assets/cam1_PVG_00001.jpg'],
  ['lp-pvgs', 'Ponte Vasco da Gama · Viaduto Sul', 'Montijo', 38.7448, -8.9934, null, 'https://www.lusoponte.pt/assets/cam2_PVG_00001.jpg'],
];
// Brisa cameras within ~45 km, from Via Verde's list (2026-11-29). look: the end of the road it faces.
export const BRISA = [
  [225, 'A1', 'Sacavém/S. João da Talha', 38.80792, -9.10383, null],
  [217, 'A1', 'Nó de Stª Iria', 38.82371, -9.0992, 'Lisboa'],
  [203, 'A1', 'S. João da Talha/Stª Iria', 38.83165, -9.09709, 'Porto'],
  [226, 'A1', 'S. João da Talha/Stª Iria', 38.84131, -9.09424, 'Lisboa'],
  [227, 'A1', 'Stª Iria/Alverca', 38.85458, -9.08442, 'Porto'],
  [209, 'A1', 'Stª Iria/Alverca', 38.86939, -9.07116, 'Lisboa'],
  [201, 'A1', 'Stª Iria/Alverca', 38.87628, -9.06577, 'Lisboa'],
  [164, 'A1', 'Nó de Alverca', 38.89416, -9.0487, 'Lisboa'],
  [223, 'A1', 'Alverca/V. Franca Xira', 38.93418, -9.00561, null],
  [194, 'A1', 'Alverca/V. Franca Xira', 38.9434, -8.99849, 'Porto'],
  [204, 'A1', 'Alverca/V. Franca Xira', 38.96098, -8.98646, 'Lisboa'],
  [238, 'A1', 'V. Franca Xira/Carregado', 38.98769, -8.97068, null],
  [198, 'A1', 'V. Franca Xira/Carregado', 39.00631, -8.96701, null],   // header says "Orientação: Portagem PLLN": a toll plaza, side unknown
  [195, 'A1', 'Carregado/Aveiras', 39.0668, -8.93888, 'Porto'],
  [305, 'A2', 'Almada I', 38.65595, -9.16974, 'Lisboa'],
  [306, 'A2', 'Almada II', 38.65062, -9.16851, 'Lisboa'],
  [307, 'A2', 'Almada III', 38.64727, -9.1668, null],
  [308, 'A2', 'Almada/Fogueteiro I', 38.63611, -9.15187, 'Lisboa'],
  [309, 'A2', 'Almada/Fogueteiro II', 38.63132, -9.14501, 'Lisboa'],
  [7, 'A2', 'Almada/Fogueteiro V', 38.61635, -9.12356, 'Algarve'],
  [312, 'A2', 'Fogueteiro', 38.6138, -9.11748, 'Algarve'],
  [313, 'A2', 'Fogueteiro I', 38.61009, -9.1083, 'Lisboa'],
  [314, 'A2', 'Coina', 38.5797, -9.00645, null],
  [316, 'A2', 'Coina/Palmela II', 38.58288, -8.96675, null],
  [885, 'A2', 'Coina/Palmela III', 38.58428, -8.94738, null],
  [317, 'A2', 'Coina/Palmela IV', 38.58505, -8.90854, 'Lisboa'],
  [153, 'A2', 'Nó A2/A12', 38.58159, -8.86131, null],
  [319, 'A2', 'Nó A2/A12 II', 38.58399, -8.85147, null],
];
export const brisaImage = (id) => `https://s3.eu-west-1.amazonaws.com/brisa-vvservices-prod-images/CAM_${id}.png`;
export const VIAVERDE_LIST = 'https://www.viaverde.pt/DesktopModules/Traffic/Handlers/Api.ashx?action=cameras&lang=pt-PT';
export const RADIUS_KM = 45;
// City webcams streamed on YouTube. A browser can't read a YouTube player's pixels and YouTube blocks datacentre
// downloads, so what we can use is the stream's own live thumbnail (i.ytimg.com …/maxresdefault_live.jpg, 1280×720,
// refreshed by YouTube every few minutes). Position: solved against the LiDAR city (CORVO tools/cams), not published.
// The I love Lx camera turns between presets (Castelo, Baixa, Sé, Amoreiras…), named in the picture's caption.
export const YOUTUBE = [
  // id, name, place, lat, lon, videoId, channel link
  ['yt-ilovelx', 'I love Lx · Chiado', 'Chiado', 38.70913, -9.14164, 'tKIgNtEgLN0', 'https://www.youtube.com/@IloveLx'],
];
export const ytThumb = (v) => `https://i.ytimg.com/vi/${v}/maxresdefault_live.jpg`;
// pictures the frame proxy may fetch (by camera id): only these, never an arbitrary URL
export function frameSource(id) {
  const lp = LUSOPONTE.find((c) => c[0] === id); if (lp) return { url: lp[6], every: 60, lusoponte: true };
  const yt = YOUTUBE.find((c) => c[0] === id); if (yt) return { url: ytThumb(yt[5]), every: 150 };
  const m = /^br-(\d+)$/.exec(id); if (m) return { url: brisaImage(+m[1]), every: 60 };
  return null;
}
