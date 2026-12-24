// Aegis keeper — polls the vault health factor on Stellar testnet and
// submits rescue() when HF <= trigger. The vault re-checks everything
// onchain; a lying or buggy keeper cannot exceed the cap or withdraw.
// The keeper needs only its own funded testnet account for fees — it is
// NOT the vault owner and holds no authority over the position.
// Usage: AEGIS_VAULT=C... AEGIS_KEEPER_SECRET=S... node keeper/keeper.mjs
//        AEGIS_KEEPER_ONCE=1 ... node keeper/keeper.mjs   (single tick, exit)
import { rpc, Contract, TransactionBuilder, Networks, Keypair, scValToNative } from '@stellar/stellar-sdk';

const VAULT = process.env.AEGIS_VAULT;
const RPC = process.env.STELLAR_RPC || 'https://soroban-testnet.stellar.org';
const ONCE = process.env.AEGIS_KEEPER_ONCE === '1';
if (!VAULT) { console.error('set AEGIS_VAULT'); process.exit(1); }
if (!process.env.AEGIS_KEEPER_SECRET) { console.error('set AEGIS_KEEPER_SECRET (testnet keeper key)'); process.exit(1); }
const server = new rpc.Server(RPC);
const kp = Keypair.fromSecret(process.env.AEGIS_KEEPER_SECRET);
console.log('keeper account', kp.publicKey());

async function buildCall(fn) {
  const src = await server.getAccount(kp.publicKey());
  return new TransactionBuilder(src, { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(VAULT).call(fn)).setTimeout(120).build();
}
async function simulate(fn) {
  const tx = await buildCall(fn);
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(fn + ' simulate: ' + sim.error);
  return { tx, sim, value: scValToNative(sim.result.retval) };
}

async function tick() {
  const hfBps = Number((await simulate('health_factor_bps')).value);
  const state = (await simulate('state')).value;
  console.log(new Date().toISOString(), 'HF', (hfBps / 10000).toFixed(2),
    'trigger', (Number(state.trigger_bps) / 10000).toFixed(2));
  if (hfBps > Number(state.trigger_bps)) { console.log('healthy — no rescue'); return null; }
  console.log('trigger crossed — submitting rescue() from keeper account');
  const { tx, sim } = await simulate('rescue');
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') throw new Error('rescue send: ' + JSON.stringify(sent.errorResult));
  let got;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    got = await server.getTransaction(sent.hash);
    if (got.status !== 'NOT_FOUND') break;
  }
  if (got.status !== 'SUCCESS') throw new Error('rescue tx ' + sent.hash + ' status ' + got.status);
  const repaid = got.returnValue ? Number(scValToNative(got.returnValue)) / 1e7 : null;
  console.log('rescue tx', sent.hash, 'SUCCESS repaid', repaid, 'USDC');
  return { hash: sent.hash, repaid };
}

const result = await tick().catch((e) => { console.error(e.message); if (ONCE) process.exit(1); return null; });
if (ONCE) { console.log(JSON.stringify({ keeper: kp.publicKey(), rescue: result })); process.exit(0); }
setInterval(() => tick().catch((e) => console.error(e.message)), 10_000);
