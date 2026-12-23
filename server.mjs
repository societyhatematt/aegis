import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { freshState, healthFactor, applyRescue, evaluateRescue, CRASH_PRICE, TRIGGER_HF, TARGET_HF, round2 } from './lib/engine.mjs';

let state = freshState();
let log = [{ t: Date.now(), msg: 'simulation ready · HF ' + healthFactor(state).toFixed(2) + ' · trigger 1.20 · target 1.38 · cap 100 USDC' }];
const push = (msg) => { log.push({ t: Date.now(), msg }); log = log.slice(-40); };

function view() {
  return { simulation: true, live: false, triggerHf: TRIGGER_HF, targetHf: TARGET_HF, capLeft: round2(state.cap-state.spent), ...state, hf: round2(healthFactor(state)), log,
    verdict: evaluateRescue(state).ok ? 'rescue ready' : evaluateRescue(state).reason };
}

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown' };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (url.pathname === '/api/state') return json(view());
  if (url.pathname === '/api/crash' && req.method === 'POST') {
    state = { ...state, price: CRASH_PRICE, crashed: true };
    push(`⚠ simulated crash · XLM $0.40 → $${CRASH_PRICE} (−22.5%) · HF ${healthFactor(state).toFixed(2)} · trigger 1.20 crossed · liquidation at 1.00`);
    return json(view());
  }
  if (url.pathname === '/api/rescue' && req.method === 'POST') {
    const r = applyRescue(state);
    if (r.ok) { state = r.state; push(`✓ simulated rescue · repaid ${r.amount} USDC from capped reserve · HF ${r.hfBefore.toFixed(2)} → ${r.hfAfter.toFixed(2)}`); }
    else push(`✕ simulated rescue refused · ${r.reason}`);
    return json({ ...view(), result: { ok: r.ok, amount: r.amount || 0, reason: r.reason || null } });
  }
  if (url.pathname === '/api/reset' && req.method === 'POST') {
    state = freshState(); log = []; push('simulation reset · example position · 1,200 XLM collateral · 270 USDC debt · reserve 100 · cap 100');
    return json(view());
  }
  if (url.pathname === '/api/health') return json({ ok: true });
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    const file = await readFile(join(process.cwd(), 'public', path));
    res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream', 'cache-control': extname(path)==='.html' ? 'no-store' : 'public, max-age=3600' });
    res.end(file);
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(process.env.PORT || 3000, () => console.log('aegis on', process.env.PORT || 3000));
