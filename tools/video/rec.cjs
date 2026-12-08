// Record one shot frame by frame on the virtual clock: node rec.cjs <shot id>  → $OUT/<id>.mp4 (+ first/mid/last stills)
const { open, settle, shot, race, sleep, log } = require('./lib.cjs'); const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
const OUT = process.env.OUT || 'out'; fs.mkdirSync(OUT, { recursive: true });
const id = process.argv[2]; const S = require('./shots/' + id + '.cjs');
const FR = +(process.env.FRAMES || S.frames), STRIDE = +(process.env.STRIDE || 1);
// a part of the shot (for parallel renders): frames [A, B) are captured; frames before A are stepped undrawn
const A = +(process.env.A || 0), B = Math.min(FR, +(process.env.B || FR)), TAG = A || B < FR ? `${id}-${A}` : id;
(async () => {
  const t0 = Date.now(); const { browser, page, cdp, logs } = await open({ query: S.query || '' });
  const meta = { id, frames: FR, waits: [], logs };
  try {
    await page.addScriptTag({ path: path.join(__dirname, 'helpers.js') });
    if (S.css) await page.addStyleTag({ content: S.css });
    await page.evaluate(`window.__F = ${S.frame.toString()}; window.__S = {}; window.__P = ${S.post ? S.post.toString() : "null"};`);
    if (S.setup) await S.setup(page, { sleep, log, settle });
    // prewarm in real time: visit the path so every tile it needs is in
    const pw = S.prewarm ?? [0, 0.25, 0.5, 0.75, 1];
    for (const u of pw) { const i = Math.round(u * (FR - 1)); await page.evaluate((i) => window.__F(i, true), i); await sleep(1500); const s = await settle(page, { max: 90000 }); log('prewarm', i, JSON.stringify(s).slice(0, 200)); }
    if (S.ready) await S.ready(page, { sleep, log, settle });
    await page.evaluate(() => window.__F(0, true));
    await sleep(1000); await settle(page, { max: 60000 });
    await page.evaluate(() => window.__vc.freeze());
    for (let k = 0; k < 100 && !(await page.evaluate(() => window.__vc.pending())); k++) await sleep(50);
    // draw frame 0's pose once before the loop (the first capture otherwise shows the last prewarm frame)
    for (let k = 0; k < 2; k++) { await page.evaluate(() => { window.__F(0, false); window.__vc.step(0); if (window.__P) window.__P(-1); }); await settle(page, { max: 60000, quiet: 1 }); }
    // watchdog: a frame stuck for a minute → pause the page and log where its JavaScript is
    await cdp.send('Debugger.enable'); let dog = null;
    cdp.on('Debugger.paused', (e) => { log('STUCK IN', e.callFrames.slice(0, 14).map((f) => `${f.functionName || '?'}@${f.url.split('/').pop()}:${f.location.lineNumber}:${f.location.columnNumber}`).join(' < ')); cdp.send('Debugger.resume').catch(() => {}); });
    const arm = () => { clearTimeout(dog); dog = setTimeout(() => { log('watchdog: slow frame (no pause: pausing seemed to kill the page)'); }, 60000); };
    page.on('crash', () => log('PAGE CRASHED')); page.on('framenavigated', (f) => { if (f === page.mainFrame()) log('NAVIGATED', f.url()); });
    const dir = `${OUT}/${TAG}`; fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < FR; i++) {
      const a = Date.now(); arm();
      if (i >= B) break;
      const skip = i < A; await page.evaluate((s) => { window.__noDraw = s; }, skip);
      await race(page.evaluate((i) => { window.__F(i, false); window.__vc.step(); if (window.__P) window.__P(i); }, i), 300000, 'step ' + i);
      if (skip) { await settle(page, { max: 60000, quiet: 1, keep: true }); if (i % 30 === 0) log(id, 'skip', i); continue; }
      const s = await settle(page, { max: 60000, quiet: 1 });
      if (s.ms > 500) meta.waits.push([i, s.ms, s.ok]); if (s.ms > 3000) log('wait', i, JSON.stringify(s).slice(0, 300));
      if (i % STRIDE === 0) await shot(cdp, `${dir}/${String(i / STRIDE | 0).padStart(5, '0')}.jpg`, page);
      clearTimeout(dog);
      if (i % 30 === 0 || Date.now() - a > 15000) log(id, 'frame', i, '/', FR, (Date.now() - a) + ' ms', s.ms);
    }
    meta.ms = Date.now() - t0;
    await new Promise((res, rej) => { const f = spawn('ffmpeg', ['-y', '-v', 'error', '-framerate', String(60 / STRIDE), '-start_number', String(Math.ceil(A / STRIDE)), '-i', `${dir}/%05d.jpg`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '10', '-pix_fmt', 'yuv420p', `${OUT}/${TAG}.mp4`], { stdio: 'inherit' }); f.on('error', rej); f.on('exit', (c) => (c ? rej(new Error('ffmpeg ' + c)) : res())); });
    const fl = fs.readdirSync(dir).sort(); for (const k of [0, fl.length >> 1, fl.length - 1]) fs.copyFileSync(`${dir}/${fl[k]}`, `${OUT}/${TAG}-f${fl[k]}`);
    fs.rmSync(dir, { recursive: true });
  } catch (e) { log('ERR', e.stack); meta.err = e.message; await shot(cdp, `${OUT}/${TAG}-err.jpg`).catch(() => {}); }
  fs.writeFileSync(`${OUT}/${TAG}.json`, JSON.stringify(meta, null, 1));
  await browser.close();
})();
