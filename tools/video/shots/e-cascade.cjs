// E · DROP: coordinated failure of central Lisbon's substations, one per beat; the city's lights go out sector by sector,
// then the clock runs on (1 h, 4 h) and feeder switching claws some back.
module.exports = {
  frames: 300,
  prewarm: [0, 0.5, 1],
  async setup(page, { sleep }) {
    await page.evaluate(() => { window.__ops.close(); window.__infra.sim.open(); });
    await sleep(3000);
  },
  frame: (i, warm) => {
    const H = window.__H, S = window.__S;
    const u = H.ease.io(H.seg(i, 0, 299));
    H.pose(H.lerpPose({ lat: 38.7205, lon: -9.1390, h: 40, range: 3400, head: 172, tilt: 62, fov: 32 }, { lat: 38.7225, lon: -9.1405, range: 2500, head: 160, tilt: 66, fov: 32 }, u));
    if (warm) return;
    const T = ['Vale Escuro', 'Alameda', 'Praça da Figueira', 'São Ciro', 'Arco do Carvalhão', 'Entecampos'];
    const beat = 37.47;   // 0.6245 s
    const run = (targets, hours) => { S.pending = true; window.__infra.sim.askTools()[0].run({ targets, hours }).then((o) => { S.last = o; S.pending = false; }).catch(() => { S.pending = false; }); };
    window.__busy = () => S.pending;
    for (let k = 0; k < T.length; k++) if (i === Math.round(k * beat)) run(T.slice(0, k + 1), 0);
    if (i === Math.round(8 * beat)) run(T, 0.5);
    if (i === Math.round(12 * beat)) run(T, 1);
  },
};
