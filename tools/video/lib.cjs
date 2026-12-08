// Shared rig: launch a swiftshader Chromium at the video's size, inject the virtual clock, open CORVO, wait for the city.
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const SITE = process.env.SITE || 'https://corvo-peach.vercel.app';
const W = +(process.env.VW || 1620), H = +(process.env.VH || 1080), DPR = +(process.env.DPR || 4 / 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
async function open({ query = '', hash = '' } = {}) {
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--js-flags=--max-old-space-size=6144'] });
  const ctx = await browser.newContext({ viewport: { width: 720, height: 480 }, deviceScaleFactor: DPR, locale: 'en-GB', timezoneId: 'Europe/Lisbon' });
  await ctx.addInitScript({ path: path.join(__dirname, 'vclock.js') });
  await ctx.addInitScript(() => { try { localStorage.setItem('corvo.lang', 'en'); } catch { } });
  const page = await ctx.newPage();
  const logs = []; page.on('console', (m) => { const t = m.type(); if (t === 'error' || t === 'warning') logs.push(t + ' ' + m.text().slice(0, 240)); });
  page.on('pageerror', (e) => logs.push('pageerror ' + String(e).slice(0, 300)));
  const url = `${SITE}/?stats&curtain=0&lang=en${query}${hash}`;
  log('goto', url);
  await page.goto(url, { timeout: 180000 });
  await page.addStyleTag({ content: '#stats{display:none!important}' }).catch(() => {});
  await page.waitForFunction(() => window.__ready && window.__dbg, null, { timeout: 900000, polling: 1000 });
  log('ready');
  // a frame drawn only to stream/upload tiles is wasted in swiftshader: while settling, the city's draw can be skipped
  await page.evaluate(() => { const R = window.__dbg.renderer, r0 = R.render.bind(R); R.render = (s, c) => { if (window.__noDraw && !(window.__globe && window.__globe.mode !== 'city')) return; r0(s, c); }; });
  await page.waitForFunction(() => window.__settle, null, { timeout: 120000, polling: 1000 }).catch(() => log('no settle'));
  await page.evaluate(() => { const l = document.getElementById('loading'); if (l) l.remove(); });
  await page.setViewportSize({ width: W, height: H }); await sleep(3000);
  log('sized', W, H, DPR);
  const cdp = await ctx.newCDPSession(page);
  return { browser, ctx, page, cdp, logs };
}
// wait (real time) until the visible tiles are in; extra zero-time frames pump GPU uploads
async function settle(page, { max = 120000, quiet = 3, keep = false } = {}) {
  const t0 = Date.now(); let ok = 0, last = null, waited = false;
  while (Date.now() - t0 < max) {
    const st = await page.evaluate(() => { const p = window.__photoPending?.(); const bz = window.__busy ? !!window.__busy() : false; const g = window.__globe; return { bz, n: p ? p.n : 0, list: p ? p.list.slice(0, 4) : [], gl: g && g.mode !== 'city' && !g.earth.settled() ? 1 : 0 }; });
    last = st;
    if (st.n === 0 && !st.gl && !st.bz) { if (++ok >= quiet) break; } else { ok = 0; waited = true; }
    if (!waited && ok) { await sleep(300); continue; }
    // undrawn frames keep the streaming going (virtual mode: zero-time steps, the clock does not move)
    await page.evaluate(async () => { window.__noDraw = true; if (window.__vc.virtual) { for (let k = 0; k < 6; k++) { if (window.__busy && window.__busy()) window.__vc.flushShort(5000); window.__vc.step(0); await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); } } });
    await sleep(st.n || st.bz || st.gl ? 150 : 60);
  }
  // the frame on screen was drawn before the wait: draw it again at the same instant
  if (keep) return { ok: ok >= quiet, ms: Date.now() - t0, last };
  await page.evaluate((w) => { window.__noDraw = false; if (w && window.__vc.virtual) { window.__vc.step(0); if (window.__P) window.__P(-1); } }, waited);
  return { ok: ok >= quiet, ms: Date.now() - t0, last };
}
const race = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + what)), ms))]);
async function shot(cdp, file, page) {
  for (let k = 0; k < 3; k++) {
    try {
      const r = await race(cdp.send('Page.captureScreenshot', { format: file.endsWith('.png') ? 'png' : 'jpeg', quality: 95, optimizeForSpeed: true }), 90000, 'shot');
      fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return;
    } catch (e) { log('shot retry', k, e.message); if (page) await page.evaluate(() => 0).catch(() => {}); }
  }
  throw new Error('screenshot failed: ' + file);
}
module.exports = { open, settle, shot, race, sleep, log, W, H, DPR, SITE };
