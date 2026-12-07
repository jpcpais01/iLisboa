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
  await page.waitForFunction(() => window.__settle, null, { timeout: 120000, polling: 1000 }).catch(() => log('no settle'));
  await page.evaluate(() => { const l = document.getElementById('loading'); if (l) l.remove(); });
  await page.setViewportSize({ width: W, height: H }); await sleep(3000);
  log('sized', W, H, DPR);
  const cdp = await ctx.newCDPSession(page);
  return { browser, ctx, page, cdp, logs };
}
// wait (real time) until the visible tiles are in; extra zero-time frames pump GPU uploads
async function settle(page, { max = 120000, quiet = 3 } = {}) {
  const t0 = Date.now(); let ok = 0, last = null;
  while (Date.now() - t0 < max) {
    const st = await page.evaluate(() => { const p = window.__photoPending?.(); const g = window.__globe; return { n: p ? p.n : 0, list: p ? p.list.slice(0, 4) : [], gl: g && g.mode !== 'city' && !g.earth.settled() ? 1 : 0 }; });
    last = st;
    if (st.n === 0 && !st.gl) { if (++ok >= quiet) return { ok: true, ms: Date.now() - t0 }; } else ok = 0;
    await page.evaluate(() => window.__vc.virtual ? window.__vc.step(0) : 0);
    await sleep(400);
  }
  return { ok: false, ms: Date.now() - t0, last };
}
async function shot(cdp, file) {
  const r = await cdp.send('Page.captureScreenshot', { format: file.endsWith('.png') ? 'png' : 'jpeg', quality: 95, optimizeForSpeed: true });
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
}
module.exports = { open, settle, shot, sleep, log, W, H, DPR, SITE };
