// e2e on the live site: Câmaras → I love Lx → projection + real detector; screenshots + status JSON into out/
const { chromium } = require('playwright'); const fs = require('fs');
(async () => {
  fs.mkdirSync('out', { recursive: true });
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 640, height: 360 } });
  const logs = []; p.on('console', (m) => logs.push(m.type() + ' ' + m.text().slice(0, 300))); p.on('pageerror', (e) => logs.push('pageerror ' + String(e).slice(0, 300)));
  const site = process.env.SITE || 'https://corvo-peach.vercel.app';
  const fr = await (await fetch(`${site}/api/cameras?frame=yt-ilovelx`)).arrayBuffer(); fs.writeFileSync('out/frame.jpg', Buffer.from(fr));
  await p.goto(`${site}/?stats&cam=38.7125,-9.1340,1400,250,62`);
  await p.waitForFunction(() => window.__ready, null, { timeout: 600000 });
  const ok = await p.evaluate(async () => { const d = await window.__cams.load(); const n = {}; for (const c of d?.cams || []) n[c.src] = (n[c.src] || 0) + 1; return { list: !!d, bySource: n, sources: d?.sources }; });
  await p.evaluate(() => window.__cams.open('yt-ilovelx'));
  await p.waitForFunction(() => window.__cams.live3d?.status.dets || window.__cams.live3d?.status.error, null, { timeout: 300000 }).catch(() => {});
  const st = await p.evaluate(() => ({ on: window.__cams.on, status: window.__cams.live3d?.status, card: document.querySelector('.cam-3d')?.innerText }));
  fs.writeFileSync('out/live.json', JSON.stringify({ ok, st, logs: logs.filter((l) => /error|warn|ort|onnx/i.test(l)).slice(0, 40) }, null, 1));
  await p.screenshot({ path: 'out/ui.png', timeout: 180000 }).catch((e) => console.log('shot', e.message));
  await p.evaluate(() => window.__cams.live3d.viewFrom()); await p.waitForTimeout(15000);
  await p.screenshot({ path: 'out/from.png', timeout: 180000 }).catch((e) => console.log('shot', e.message));
  console.log(JSON.stringify({ ok, st }));
  await b.close();
})();
