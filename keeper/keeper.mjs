// Aegis keeper — polls the vault health factor on Stellar testnet and
// submits rescue() when HF <= trigger. The vault re-checks everything
// onchain; a lying or buggy keeper cannot exceed the cap or withdraw.
// Usage: AEGIS_VAULT=C... AEGIS_KEEPER_SECRET=S... node keeper/keeper.mjs
import { rpc, Contract, TransactionBuilder, Networks, Keypair, scValToNative } from '@stellar/stellar-sdk';

const VAULT = process.env.AEGIS_VAULT;
const RPC = process.env.STELLAR_RPC || 'https://soroban-testnet.stellar.org';
if (!VAULT) { console.error('set AEGIS_VAULT'); process.exit(1); }
const server = new rpc.Server(RPC);
const kp = process.env.AEGIS_KEEPER_SECRET ? Keypair.fromSecret(process.env.AEGIS_KEEPER_SECRET) : null;

async function simulate(fn) {
  const src = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(src, { fee: '100000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(VAULT).call(fn)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(sim.error);
  return { tx, sim };
}

async function tick() {
  const { sim } = await simulate('health_factor_bps');
  const hfBps = Number(scValToNative(sim.result.retval));
  console.log(new Date().toISOString(), 'HF', (hfBps / 10000).toFixed(2));
  const st = await simulate('state');
  const state = scValToNative(st.sim.result.retval);
  if (hfBps <= Number(state.trigger_bps)) {
    console.log('trigger crossed — submitting rescue()');
    const { tx } = await simulate('rescue');
    const prepared = rpc.assembleTransaction(tx, (await simulate('rescue')).sim).build();
    prepared.sign(kp);
    const sent = await server.sendTransaction(prepared);
    console.log('rescue tx', sent.hash, sent.status);
  }
}
if (!kp) { console.error('set AEGIS_KEEPER_SECRET (testnet keeper key)'); process.exit(1); }
await tick();
setInterval(() => tick().catch((e) => console.error(e.message)), 10_000);
