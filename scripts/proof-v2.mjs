// Aegis v2 proof: deploy vault with owner exit path, open Blend position,
// rescue executed by a SEPARATE keeper account (not the owner), then owner
// repay_debt + withdraw_collateral partial exit proof. Secrets never printed:
// owner from stellar identity file, keeper generated + stored outside repo.
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { rpc, Contract, TransactionBuilder, Networks, Keypair, Operation, Address, nativeToScVal, scValToNative, xdr, authorizeEntry, Asset } from '@stellar/stellar-sdk';

const RPC = 'https://soroban-testnet.stellar.org';
const server = new rpc.Server(RPC);
const idToml = readFileSync(process.env.HOME + '/.config/stellar/identity/aegis-deployer.toml', 'utf8');
const phrase = idToml.match(/seed_phrase\s*=\s*"([^"]+)"/)[1];
const { mnemonicToSeedSync } = await import('bip39');
const { derivePath } = await import('ed25519-hd-key');
const seed = mnemonicToSeedSync(phrase);
const { key } = derivePath("m/44'/148'/0'", seed.toString('hex'));
const kp = Keypair.fromRawEd25519Seed(key);
const owner = kp.publicKey();

// separate keeper account, persisted outside the repo
const keeperPath = process.env.HOME + '/.config/stellar/identity/aegis-keeper.toml';
let keeperKp;
if (existsSync(keeperPath)) {
  const m = readFileSync(keeperPath, 'utf8').match(/secret_key\s*=\s*"([^"]+)"/);
  keeperKp = Keypair.fromSecret(m[1]);
} else {
  keeperKp = Keypair.random();
  writeFileSync(keeperPath, `secret_key = "${keeperKp.secret()}"\n`, { mode: 0o600 });
  chmodSync(keeperPath, 0o600);
}
const keeper = keeperKp.publicKey();
console.log('owner', owner, 'keeper (separate)', keeper);
for (const acct of [owner, keeper]) {
  const r = await fetch('https://friendbot.stellar.org/?addr=' + acct);
  console.log('friendbot', acct.slice(0, 8), r.status);
}

const POOL = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';
const ORACLE = 'CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI';
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const USDC = 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU';
const S = (n) => BigInt(Math.round(n * 1e7));
const proof = { version: 2, owner, keeper, pool: POOL, oracle: ORACLE, xlm: XLM, usdc: USDC, txs: {} };

async function submit(op, label) {
  const src = await server.getAccount(owner);
  let tx = new TransactionBuilder(src, { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx, undefined, 'record_allow_nonroot');
  if (sim.error) throw new Error(label + ' simulate: ' + sim.error);
  tx = rpc.assembleTransaction(tx, sim).build();
  const latest = await server.getLatestLedger();
  for (const o of tx.operations) {
    if (o.auth) o.auth = await Promise.all(o.auth.map((e) => {
      const addr = e.credentials?.address?.address || e.credentials?.address_v2?.address;
      return addr === owner ? authorizeEntry(e, kp, latest.sequence + 100, Networks.TESTNET) : e;
    }));
  }
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(label + ' send: ' + JSON.stringify(sent.errorResult));
  let got;
  for (let i = 0; i < 30; i++) { await new Promise((r) => setTimeout(r, 2000));
    got = await server.getTransaction(sent.hash); if (got.status !== 'NOT_FOUND') break; }
  if (got.status !== 'SUCCESS') throw new Error(label + ' failed: ' + got.status + ' ' + sent.hash);
  console.log(label, sent.hash);
  proof.txs[label] = sent.hash;
  return { hash: sent.hash, retval: got.returnValue ? scValToNative(got.returnValue) : null };
}
async function simulateCall(contractId, fn, args = []) {
  const src = await server.getAccount(owner);
  const tx = new TransactionBuilder(src, { fee: '100000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(contractId).call(fn, ...args)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx, undefined, 'record_allow_nonroot');
  if (sim.error) return { error: sim.error };
  return { value: scValToNative(sim.result.retval) };
}

const wasm = readFileSync('target/wasm32v1-none/release/aegis_vault.wasm');
const upload = await submit(Operation.uploadContractWasm({ wasm }), 'uploadWasm');
const wasmHash = Buffer.from(scValToNative(xdr.ScVal.fromXDR(
  (await server.getTransaction(upload.hash)).returnValue.toXDR()))).toString('hex');
proof.wasmHash = wasmHash;
const deployed = await submit(Operation.createCustomContract({
  address: new Address(owner), wasmHash: Buffer.from(wasmHash, 'hex'),
  constructorArgs: [new Address(owner).toScVal(), new Address(POOL).toScVal(), new Address(ORACLE).toScVal(),
    new Address(XLM).toScVal(), new Address(USDC).toScVal(),
    nativeToScVal(S(100), { type: 'i128' }), nativeToScVal(12000n, { type: 'i128' }),
    nativeToScVal(13800n, { type: 'i128' }), nativeToScVal(60n, { type: 'u64' })],
}), 'deployVault');
const vault = deployed.retval;
proof.vault = vault;
console.log('vault v2', vault);

await submit(new Contract(vault).call('open', nativeToScVal(S(1200), { type: 'i128' }), nativeToScVal(S(270), { type: 'i128' })), 'openPosition');
await submit(new Contract(vault).call('fund_reserve', nativeToScVal(S(100), { type: 'i128' })), 'fundReserve');
proof.hfAfterOpen = Number((await simulateCall(vault, 'health_factor_bps')).value) / 10000;
proof.healthyRescueRefused = Boolean((await simulateCall(vault, 'rescue')).error);
console.log('HF after open', proof.hfAfterOpen, 'healthy refused', proof.healthyRescueRefused);

await submit(new Contract(vault).call('set_policy', nativeToScVal(S(100), { type: 'i128' }),
  nativeToScVal(17500n, { type: 'i128' }), nativeToScVal(20000n, { type: 'i128' }), nativeToScVal(60n, { type: 'u64' })), 'setEarlyTrigger');

// rescue from the separate keeper account via the real keeper script
const out = execFileSync('node', ['keeper/keeper.mjs'], { encoding: 'utf8',
  env: { ...process.env, AEGIS_VAULT: vault, AEGIS_KEEPER_SECRET: keeperKp.secret(), AEGIS_KEEPER_ONCE: '1' } });
console.log(out.trim());
const keeperResult = JSON.parse(out.trim().split('\n').pop());
if (!keeperResult.rescue?.hash) throw new Error('keeper rescue did not execute');
proof.txs.keeperRescue = keeperResult.rescue.hash;
proof.rescueTx = keeperResult.rescue.hash;
proof.repaidUsdc = keeperResult.rescue.repaid;
proof.hfAfterRescue = Number((await simulateCall(vault, 'health_factor_bps')).value) / 10000;

await submit(new Contract(vault).call('set_policy', nativeToScVal(S(100), { type: 'i128' }),
  nativeToScVal(12000n, { type: 'i128' }), nativeToScVal(13800n, { type: 'i128' }), nativeToScVal(60n, { type: 'u64' })), 'restorePolicy');
// owner exit path proof (partial, position stays open): repay 10, withdraw 10 XLM
await submit(new Contract(vault).call('repay_debt', nativeToScVal(S(10), { type: 'i128' })), 'ownerRepayDebt');
await submit(new Contract(vault).call('withdraw_collateral', nativeToScVal(S(10), { type: 'i128' })), 'ownerWithdrawCollateral');
proof.hfFinal = Number((await simulateCall(vault, 'health_factor_bps')).value) / 10000;
const st = await simulateCall(vault, 'state');
proof.finalState = JSON.parse(JSON.stringify(st.value, (k, v) => typeof v === 'bigint' ? v.toString() : v));
writeFileSync('deployments/testnet-v2.json', JSON.stringify(proof, null, 2));
console.log(JSON.stringify(proof, null, 2));
