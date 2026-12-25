// Aegis live vault read as a Vercel Node serverless function.
// Port of liveVault() from ../server.mjs. Read-only Soroban RPC simulation
// of state() + health_factor_bps(); no signing, no funds move, no secrets.
// The simulation endpoints (/api/state|crash|rescue|reset) are intentionally
// not ported: the frontend demo sim is client-side and never called them.
import { rpc, Contract, TransactionBuilder, Networks, scValToNative } from '@stellar/stellar-sdk';

const VAULT = process.env.AEGIS_VAULT || 'CBAQ2PP7K6E2QGVANAL52JBBVR7ZLGERPCLOJRONH5EHVY7XUWBUSZVC';
const VAULT_OWNER = process.env.AEGIS_VAULT_OWNER || 'GAFDUGHZPLAUJB2OU7EBQDHUHOP6BB2L2STTFOKT6WSE7XGBHSEUSGBO';
const stellarRpc = new rpc.Server(process.env.STELLAR_RPC || 'https://soroban-testnet.stellar.org');
const round2 = (n) => Math.round(n * 100) / 100;

// Module-level cache: best-effort on serverless (per instance), same 15s
// window as server.mjs.
let liveCache = { at: 0, data: null };

async function liveVault() {
  if (Date.now() - liveCache.at < 15_000 && liveCache.data) return liveCache.data;
  const src = await stellarRpc.getAccount(VAULT_OWNER);
  const call = async (fn) => {
    const tx = new TransactionBuilder(src, { fee: '100000', networkPassphrase: Networks.TESTNET })
      .addOperation(new Contract(VAULT).call(fn)).setTimeout(60).build();
    const sim = await stellarRpc.simulateTransaction(tx);
    if (sim.error) throw new Error(sim.error);
    return scValToNative(sim.result.retval);
  };
  const [state, hfBps] = [await call('state'), await call('health_factor_bps')];
  const n = (v) => Number(v) / 1e7;
  const data = { live: true, network: 'stellar-testnet', vault: VAULT, fetchedAt: new Date().toISOString(),
    hf: Number(hfBps) / 10000, triggerHf: Number(state.trigger_bps) / 10000,
    targetHf: Number(state.target_bps) / 10000, collateralXlm: n(state.collateral_qty),
    debtUsdc: n(state.debt), reserveUsdc: n(state.reserve), capUsdc: n(state.cap),
    spentUsdc: n(state.spent), capLeftUsdc: round2(n(state.cap) - n(state.spent)),
    rescues: Number(state.rescues), cooldownSecs: Number(state.cooldown_secs) };
  liveCache = { at: Date.now(), data };
  return data;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.writeHead(405, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ live: false, error: 'method not allowed' }));
  }
  try {
    const data = await liveVault();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(data));
  } catch (e) {
    res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ live: false, error: 'live vault read failed', detail: String(e.message || e).slice(0, 200) }));
  }
}
