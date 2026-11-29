// What a tree's scientific name tells an analyst: its colour group on the map, whether it is native to Portugal, on the
// national invasive list (Decreto-Lei 92/2019), how allergenic its pollen is (Portuguese aerobiology network RPA /
// SPAIC tables: 0 none … 3 high) and its typical mature height. Keyed by genus, a few by species.
export const GROUPS = [
  // id, label, colour (sRGB) — tuned to read on the warm diorama by day and on the lit city at night
  ['plat', 'Plátanos', '#e07a2f'],
  ['celt', 'Lódãos', '#c9b13a'],
  ['jac', 'Jacarandás', '#9b6ee8'],
  ['tip', 'Tipuanas', '#f2c94c'],
  ['palm', 'Palmeiras', '#ff6fa3'],
  ['pine', 'Pinheiros e coníferas', '#2f8f6b'],
  ['oak', 'Carvalhos e sobreiros', '#7a5a2e'],
  ['euc', 'Eucaliptos e acácias', '#38b2c9'],
  ['olea', 'Oliveiras e citrinos', '#97b54a'],
  ['broad', 'Outras folhosas', '#5fc46a'],
  ['unk', 'Espécie por identificar', '#b8bcc2'],
];
const G = Object.fromEntries(GROUPS.map((g, i) => [g[0], i]));
// traits: [group, native to Portugal, invasive (DL 92/2019), pollen 0–3, mature height m]; species first, then genus
const SPECIES = {
  'pinus pinea': ['pine', 1, 0, 1, 20], 'pinus pinaster': ['pine', 1, 0, 1, 25], 'pinus halepensis': ['pine', 0, 0, 1, 18],
  'quercus suber': ['oak', 1, 0, 2, 16], 'quercus rotundifolia': ['oak', 1, 0, 2, 14], 'quercus ilex': ['oak', 1, 0, 2, 15], 'quercus faginea': ['oak', 1, 0, 2, 18],
  'quercus robur': ['oak', 1, 0, 2, 25], 'quercus pyrenaica': ['oak', 1, 0, 2, 18], 'quercus coccifera': ['oak', 1, 0, 2, 4], 'quercus canariensis': ['oak', 1, 0, 2, 20],
  'chamaerops humilis': ['palm', 1, 0, 1, 3], 'olea europaea': ['olea', 1, 0, 3, 8], 'ceratonia siliqua': ['olea', 1, 0, 1, 9],
  'arbutus unedo': ['olea', 1, 0, 1, 7], 'laurus nobilis': ['olea', 1, 0, 1, 9], 'fraxinus angustifolia': ['broad', 1, 0, 2, 18],
  'ulmus minor': ['broad', 1, 0, 2, 20], 'populus alba': ['broad', 1, 0, 2, 22], 'populus nigra': ['broad', 1, 0, 2, 25], 'betula celtiberica': ['broad', 1, 0, 3, 15],
  'celtis australis': ['celt', 1, 0, 1, 18], 'pistacia lentiscus': ['broad', 1, 0, 1, 4], 'acer monspessulanum': ['broad', 1, 0, 1, 10],
  'pittosporum undulatum': ['broad', 0, 1, 1, 10], 'acer negundo': ['broad', 0, 1, 2, 15], 'ulmus pumila': ['broad', 0, 1, 2, 15],
  'robinia pseudoacacia': ['broad', 0, 1, 1, 18], 'ailanthus altissima': ['broad', 0, 1, 1, 18], 'leucaena leucocephala': ['broad', 0, 1, 1, 8],
  'ligustrum lucidum': ['broad', 0, 0, 3, 10], 'ligustrum japonicum': ['broad', 0, 0, 3, 6], 'cupressus lusitanica': ['pine', 0, 0, 3, 20],
  'morus alba': ['olea', 0, 0, 2, 10], 'morus nigra': ['olea', 0, 0, 2, 10],
};
const GENUS = {
  platanus: ['plat', 0, 0, 3, 25], celtis: ['celt', 0, 0, 1, 18], jacaranda: ['jac', 0, 0, 0, 12], tipuana: ['tip', 0, 0, 0, 18],
  phoenix: ['palm', 0, 0, 1, 12], washingtonia: ['palm', 0, 0, 1, 18], trachycarpus: ['palm', 0, 0, 1, 8], syagrus: ['palm', 0, 0, 1, 12], archontophoenix: ['palm', 0, 0, 1, 12],
  butia: ['palm', 0, 0, 1, 6], livistona: ['palm', 0, 0, 1, 12], howea: ['palm', 0, 0, 1, 10], jubaea: ['palm', 0, 0, 1, 15], brahea: ['palm', 0, 0, 1, 8], sabal: ['palm', 0, 0, 1, 10], dypsis: ['palm', 0, 0, 1, 8], chamaerops: ['palm', 1, 0, 1, 3],
  pinus: ['pine', 0, 0, 1, 20], cupressus: ['pine', 0, 0, 3, 18], chamaecyparis: ['pine', 0, 0, 3, 15], thuja: ['pine', 0, 0, 3, 12], platycladus: ['pine', 0, 0, 3, 10], juniperus: ['pine', 1, 0, 3, 6],
  taxus: ['pine', 1, 0, 2, 10], cedrus: ['pine', 0, 0, 1, 25], araucaria: ['pine', 0, 0, 1, 30], abies: ['pine', 0, 0, 1, 22], picea: ['pine', 0, 0, 1, 22], sequoia: ['pine', 0, 0, 1, 30],
  sequoiadendron: ['pine', 0, 0, 1, 30], taxodium: ['pine', 0, 0, 1, 25], ginkgo: ['pine', 0, 0, 1, 18], metasequoia: ['pine', 0, 0, 1, 25], cryptomeria: ['pine', 0, 0, 2, 25], podocarpus: ['pine', 0, 0, 1, 12],
  quercus: ['oak', 0, 0, 2, 18], eucalyptus: ['euc', 0, 0, 1, 30], corymbia: ['euc', 0, 0, 1, 25], acacia: ['euc', 0, 1, 2, 10],
  olea: ['olea', 0, 0, 3, 8], citrus: ['olea', 0, 0, 1, 5], ceratonia: ['olea', 1, 0, 1, 9], eriobotrya: ['olea', 0, 0, 1, 6], prunus: ['olea', 0, 0, 1, 7], malus: ['olea', 0, 0, 1, 6], pyrus: ['olea', 0, 0, 1, 8],
  punica: ['olea', 0, 0, 1, 5], persea: ['olea', 0, 0, 1, 12], morus: ['olea', 0, 0, 2, 10], cydonia: ['olea', 0, 0, 1, 5], diospyros: ['olea', 0, 0, 1, 8], arbutus: ['olea', 1, 0, 1, 7], laurus: ['olea', 1, 0, 1, 9],
  ailanthus: ['broad', 0, 1, 1, 18], robinia: ['broad', 0, 1, 1, 18], ligustrum: ['broad', 0, 0, 3, 6], fraxinus: ['broad', 0, 0, 2, 18],
  ulmus: ['broad', 0, 0, 2, 20], populus: ['broad', 0, 0, 2, 22], betula: ['broad', 0, 0, 3, 15], alnus: ['broad', 1, 0, 2, 15], salix: ['broad', 1, 0, 1, 10], carpinus: ['broad', 0, 0, 2, 15], fagus: ['broad', 0, 0, 2, 25], corylus: ['broad', 1, 0, 3, 5], castanea: ['broad', 1, 0, 2, 20],
  sorbus: ['broad', 1, 0, 1, 10], crataegus: ['broad', 1, 0, 1, 6], tamarix: ['broad', 1, 0, 1, 6], sambucus: ['broad', 1, 0, 1, 6], pistacia: ['broad', 1, 0, 1, 5], phillyrea: ['broad', 1, 0, 2, 6], myrtus: ['broad', 1, 0, 1, 4], viburnum: ['broad', 1, 0, 1, 4],
  tilia: ['broad', 0, 0, 1, 20], melia: ['broad', 0, 0, 1, 12], brachychiton: ['broad', 0, 0, 1, 15], schinus: ['broad', 0, 0, 2, 10], grevillea: ['broad', 0, 0, 1, 18], lagunaria: ['broad', 0, 0, 1, 12], koelreuteria: ['broad', 0, 0, 1, 10],
  cercis: ['broad', 1, 0, 1, 8], sophora: ['broad', 0, 0, 1, 15], styphnolobium: ['broad', 0, 0, 1, 15], liquidambar: ['broad', 0, 0, 1, 20], liriodendron: ['broad', 0, 0, 1, 25], magnolia: ['broad', 0, 0, 1, 15], ficus: ['broad', 0, 0, 1, 15],
  metrosideros: ['broad', 0, 0, 1, 12], casuarina: ['broad', 0, 0, 2, 18], lagerstroemia: ['broad', 0, 0, 1, 6], catalpa: ['broad', 0, 0, 1, 12], paulownia: ['broad', 0, 0, 1, 12], erythrina: ['broad', 0, 0, 1, 10], bauhinia: ['broad', 0, 0, 1, 8],
  gleditsia: ['broad', 0, 0, 1, 15], albizia: ['broad', 0, 0, 1, 10], aesculus: ['broad', 0, 0, 1, 20], juglans: ['broad', 0, 0, 2, 20], acer: ['broad', 0, 0, 2, 15], tecoma: ['broad', 0, 0, 1, 5], ceiba: ['broad', 0, 0, 1, 15], callistemon: ['broad', 0, 0, 1, 6],
  melaleuca: ['broad', 0, 0, 1, 8], photinia: ['broad', 0, 0, 1, 6], nerium: ['broad', 1, 0, 1, 4], hibiscus: ['broad', 0, 0, 1, 4], pittosporum: ['broad', 0, 0, 1, 8], cassia: ['broad', 0, 0, 1, 8], senna: ['broad', 0, 0, 1, 6],
};
const cache = new Map();
export function traits(sci) {
  const s = (sci || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ (x|×) /, ' '); if (cache.has(s)) return cache.get(s);
  const two = s.split(' ').slice(0, 2).join(' '), r = SPECIES[two] || GENUS[s.split(' ')[0]];
  const t = r ? { g: G[r[0]], native: !!r[1], invasive: !!r[2], pollen: r[3], h: r[4] } : { g: s && !/^(desconhecid|n[aã]o identific|indetermin|caldeira|sp\.?$|\?)/.test(s) ? G.broad : G.unk, native: null, invasive: false, pollen: null, h: 10 };
  cache.set(s, t); return t;
}
export const POLLEN = ['nulo', 'baixo', 'moderado', 'elevado'];
