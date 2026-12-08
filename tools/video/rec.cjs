// Record one shot frame by frame on the virtual clock: node rec.cjs <shot id>  → $OUT/<id>.mp4 (+ first/mid/last stills)
const { open, settle, shot, sleep, log } = require('./lib.cjs'); const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
const OUT = process.env.OUT || 'out'; fs.mkdirSync(OUT, { recursive: true });
const id = process.argv[2]; const S = require('./shots/' + id + '.cjs');
const FR = +(process.env.FRAMES || S.frames), STRIDE = +(process.env.STRIDE || 1);
(async () => {
  const t0 = Date.now(); const { browser, page, cdp, logs } = await open({ query: S.query || '' });
  const meta = { id, frames: FR, waits: [], logs };
  try {
    await page.addScriptTag({ path: path.join(__dirname, 'helpers.js') });
    if (S.css) await page.addStyleTag({ content: S.css });
    await page.evaluate(`window.__F = ${S.frame.toString()}; window.__S = {};`);
    if (S.setup) await S.setup(page, { sleep, log, settle });
    // prewarm in real time: visit the path so every tile it needs is in
    const pw = S.prewarm ?? [0, 0.25, 0.5, 0.75, 1];
    for (const u of pw) { const i = Math.round(u * (FR - 1)); await page.evaluate((i) => window.__F(i, true), i); await sleep(1500); const s = await settle(page, { max: 90000 }); log('prewarm', i, JSON.stringify(s).slice(0, 200)); }
    if (S.ready) await S.ready(page, { sleep, log, settle });
    await page.evaluate(() => window.__F(0, true));
    await sleep(1000); await settle(page, { max: 60000 });
    await page.evaluate(() => window.__vc.freeze());
    for (let k = 0; k < 100 && !(await page.evaluate(() => window.__vc.pending())); k++) await sleep(50);
    const dir = `${OUT}/${id}`; fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < FR; i++) {
      const a = Date.now();
      await page.evaluate((i) => { window.__F(i, false); window.__vc.step(); }, i);
      const s = await settle(page, { max: 60000, quiet: 1 });
      if (s.ms > 500) meta.waits.push([i, s.ms, s.ok]); if (s.ms > 3000) log('wait', i, JSON.stringify(s).slice(0, 300));
      if (i % STRIDE === 0) await shot(cdp, `${dir}/${String(i / STRIDE | 0).padStart(5, '0')}.jpg`);
      if (i % 30 === 0) log(id, 'frame', i, '/', FR, (Date.now() - a) + ' ms');
    }
    meta.ms = Date.now() - t0;
    await new Promise((res, rej) => { const f = spawn('ffmpeg', ['-y', '-v', 'error', '-framerate', String(60 / STRIDE), '-i', `${dir}/%05d.jpg`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '10', '-pix_fmt', 'yuv420p', `${OUT}/${id}.mp4`], { stdio: 'inherit' }); f.on('exit', (c) => (c ? rej(new Error('ffmpeg ' + c)) : res())); });
    const n = fs.readdirSync(dir).length; for (const k of [0, n >> 1, n - 1]) fs.copyFileSync(`${dir}/${String(k).padStart(5, '0')}.jpg`, `${OUT}/${id}-${k}.jpg`);
    fs.rmSync(dir, { recursive: true });
  } catch (e) { log('ERR', e.stack); meta.err = e.message; await shot(cdp, `${OUT}/${id}-err.jpg`).catch(() => {}); }
  fs.writeFileSync(`${OUT}/${id}.json`, JSON.stringify(meta, null, 1));
  await browser.close();
})();
