import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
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
  const publicDir = join(process.cwd(), 'public');
  const filePath = normalize(join(publicDir, path));
  const notFound = () => {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found — Aegis</title><link rel="icon" href="/logo.png"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FAF6EC;color:#14120F;font-family:system-ui,sans-serif;text-align:center;padding:24px}.card{max-width:520px}.brand{display:inline-flex;align-items:center;gap:10px;text-decoration:none;color:#14120F;font-weight:800;font-size:24px}.brand img{width:44px;height:44px;border-radius:50%;object-fit:cover}h1{font-size:52px;letter-spacing:-.04em;margin:28px 0 10px}p{color:#6b6455;line-height:1.6}a.btn{display:inline-block;margin-top:18px;background:#14120F;color:#FAF6EC;text-decoration:none;padding:14px 24px;border-radius:999px;font-weight:700}.k{font-family:monospace;letter-spacing:.24em;color:#5B4BFF;font-size:12px}</style></head><body><main class="card"><a class="brand" href="/" aria-label="Aegis home"><img src="/logo.png" alt="">Aegis</a><div class="k" style="margin-top:34px">404 · NO POSITION HERE</div><h1>Before liquidation,<br>head home.</h1><p>That page does not exist. The Aegis demo and real Blend testnet proof are on the home page.</p><a class="btn" href="/">Back to Aegis demo</a></main></body></html>`);
  };
  if (filePath !== publicDir && !filePath.startsWith(publicDir + sep)) return notFound();
  try {
    const file = await readFile(filePath);
    res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream', 'cache-control': extname(path)==='.html' ? 'no-store' : 'public, max-age=3600' });
    res.end(file);
  } catch { notFound(); }
}).listen(process.env.PORT || 3000, () => console.log('aegis on', process.env.PORT || 3000));
