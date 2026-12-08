// K · the analyst: a question in plain words, the model checks the grid with CORVO's own tools and answers BLUF-first.
// The reply is streamed on the video clock (fetch to /api/assistant answered in-page); the numbers come from the real
// cascade model run on the same six substations as shot E.
module.exports = {
  frames: 240,
  async setup(page, { sleep }) {
    await page.evaluate(() => {
      window.__ops.close();
      const f0 = window.fetch.bind(window);
      const SSE = (o) => `data: ${JSON.stringify(o)}\n\n`;
      const ANSWER = [
        '**BLUF:** the grid rides through any single substation loss, but six central substations carry **170,282 residents**. Lose them together and the centre goes dark at once.\n\n',
        '- **Hospitals:** 8 switch to generators; São José holds 72 h of fuel.\n',
        '- **Mobile:** 64 masts fall back to battery.\n',
        '- **Water:** 7 reservoirs lose pumping power.\n',
        '- **Traffic:** 704 signals out.\n\n',
        '**Watch:** Vale Escuro and Alameda first. Together they are 77,310 people.',
      ].join('');
      window.fetch = (url, opt) => {
        if (!String(url).includes('/api/assistant')) return f0(url, opt);
        const enc = new TextEncoder(); let k = 0;
        const words = ANSWER.match(/\S+\s*/g);
        const stream = new ReadableStream({ start(c) {
          c.enqueue(enc.encode(SSE({ t: 'tool', label: 'simulating the failure' })));
          setTimeout(() => {
            const tick = () => { if (k >= words.length) { c.enqueue(enc.encode(SSE({ t: 'sources', list: [{ title: 'CORVO cascade model · OSM grid, Census 2021', url: '' }] }))); c.close(); return; }
              const n = 2 + (k % 3 === 0 ? 1 : 0); c.enqueue(enc.encode(SSE({ t: 'text', d: words.slice(k, k + n).join('') }))); k += n; setTimeout(tick, 45); };
            tick();
          }, 700);
        } });
        return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      };
      try { localStorage.removeItem('corvo.alf'); } catch { }
    });
    await sleep(500);
  },
  frame: (i, warm) => {
    const H = window.__H, u = H.ease.io(H.seg(i, 0, 239));
    H.pose(H.lerpPose({ lat: 38.7300, lon: -9.1450, range: 4200, head: 175, tilt: 55, fov: 32 }, { lat: 38.7270, lon: -9.1440, range: 3600, head: 168, tilt: 58, fov: 32 }, u));
    if (warm) return;
    if (i === 1) window.__alf.ask('Where is the city most fragile right now?');
  },
};
