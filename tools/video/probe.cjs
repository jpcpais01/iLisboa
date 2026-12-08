// quick probe: node probe.cjs <script.js>  (script exports async (page, h) => {})
const L = require('./lib.cjs'); const path = require('path');
(async () => { const o = await L.open(); await o.page.addScriptTag({ path: path.join(__dirname, 'helpers.js') });
  try { await require(path.resolve(process.argv[2]))(o.page, { ...L, cdp: o.cdp }); } catch (e) { console.log('ERR', e.stack); }
  console.log(o.logs.filter((l) => !/Failed to load|toNonIndexed|Failed to fetch|GL Driver/.test(l)).slice(0, 30).join('\n')); await o.browser.close(); })();
