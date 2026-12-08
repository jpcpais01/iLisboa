// Virtual clock for frame-exact recording (injected before the app's own scripts).
// LIVE mode: time is real (the app loads, streams, settles as usual).
// VIRTUAL mode (__vc.freeze()): performance.now, Date, timers and requestAnimationFrame all run on a virtual clock that only
// moves when the recorder calls __vc.step(ms): every frame of the video is exactly 1000/60 ms apart whatever it costs to draw.
// CSS animations/transitions follow the same clock (paused and seeked each step).
(() => {
  if (window.__vc) return;
  const P = performance, pnow = P.now.bind(P), D = Date, dnow = D.now.bind(D);
  const nST = setTimeout.bind(window), nCT = clearTimeout.bind(window), nRAF = requestAnimationFrame.bind(window);
  let virtual = false, vt = 0, epochOff = dnow() - pnow();   // Date = epochOff + clock()
  const clock = () => (virtual ? vt : pnow());
  P.now = clock;
  class VDate extends D { constructor(...a) { if (a.length === 0) super(epochOff + clock()); else super(...a); } static now() { return Math.floor(epochOff + clock()); } }
  VDate.UTC = D.UTC; VDate.parse = D.parse;
  window.Date = VDate;
  // timers: one queue on the active clock
  let seq = 1; const T = new Map();
  // lim: only timers created before this pass (a callback that re-arms a 0 ms timer runs again next pass, not forever)
  const run = (lim = Infinity) => {
    for (let guard = 0; guard < 10000; guard++) {
      let best = null; const now = clock();
      for (const t of T.values()) if (t.id < lim && t.due <= now && (!best || t.due < best.due || (t.due === best.due && t.id < best.id))) best = t;
      if (!best) return;
      if (best.iv != null) best.due += Math.max(best.iv, 1); else T.delete(best.id);
      try { typeof best.fn === 'function' ? best.fn(...best.args) : (0, eval)(best.fn); } catch (e) { console.error(e); }
    }
  };
  const arm = (t) => { if (!virtual) nST(run, Math.max(0, t.due - pnow())); };
  window.setTimeout = (fn, ms = 0, ...args) => { const t = { id: seq++, due: clock() + Math.max(0, +ms || 0), fn, args, iv: null }; T.set(t.id, t); arm(t); return t.id; };
  window.setInterval = (fn, ms = 0, ...args) => { const iv = Math.max(4, +ms || 0); const t = { id: seq++, due: clock() + iv, fn, args, iv }; T.set(t.id, t); arm(t); return t.id; };
  window.clearTimeout = window.clearInterval = (id) => { T.delete(id); };
  // interval re-arm in live mode
  const liveTick = () => { if (!virtual) { run(); let m = Infinity; for (const t of T.values()) m = Math.min(m, t.due); } nST(liveTick, 16); };
  nST(liveTick, 16);
  // rAF
  let rq = [], rseq = 1;
  window.requestAnimationFrame = (f) => { const id = rseq++; if (virtual) rq.push([id, f]); else nRAF((ts) => { if (virtual) rq.push([id, f]); else if (!cancelled.has(id)) f(pnow()); }); return id; };
  const cancelled = new Set();
  window.cancelAnimationFrame = (id) => { cancelled.add(id); rq = rq.filter((x) => x[0] !== id); };
  // CSS / Web animations on the virtual clock
  const anim = () => {
    for (const a of document.getAnimations()) {
      if (a.__v0 == null) { a.__v0 = vt - (a.currentTime || 0); try { a.pause(); } catch { } }
      try { a.currentTime = vt - a.__v0; } catch { }
    }
  };
  const vids = () => document.querySelectorAll('video');
  window.__vc = {
    get virtual() { return virtual; }, get t() { return clock(); },
    freeze() { if (virtual) return; vt = pnow(); virtual = true; for (const v of vids()) try { v.pause(); } catch { } anim(); },
    thaw() { if (!virtual) return; epochOff = epochOff + vt - pnow(); virtual = false; for (const a of document.getAnimations()) { try { a.play(); } catch { } } for (const t of T.values()) arm(t); const q = rq; rq = []; for (const [id, f] of q) nRAF(() => !cancelled.has(id) && f(pnow())); },
    // advance by ms: timers due in between fire in order, then one animation frame runs at the new time
    step(ms = 1000 / 60) {
      const end = vt + ms, lim = seq;
      for (let g = 0; g < 2000; g++) { let m = Infinity; for (const t of T.values()) if (t.id < lim) m = Math.min(m, t.due); if (m > end) break; vt = Math.max(vt, m); run(lim); }
      vt = end; run(lim);
      const q = rq; rq = [];
      for (const [id, f] of q) { if (cancelled.has(id)) continue; try { f(vt); } catch (e) { console.error(e); } }
      anim();
      return q.length;
    },
    // while the recorder waits on async app work (no clock movement), short one-shot timers it awaits fire early
    flushShort(max = 400) {
      for (let g = 0; g < 50; g++) { const lim = seq; const due = [...T.values()].filter((t) => t.iv == null && t.id < lim && t.due <= vt + max).sort((a, b) => a.due - b.due || a.id - b.id); if (!due.length) return; for (const t of due) { T.delete(t.id); try { typeof t.fn === 'function' ? t.fn(...t.args) : (0, eval)(t.fn); } catch (e) { console.error(e); } } }
    },
    pending: () => rq.length,
    timers: () => T.size,
  };
})();
