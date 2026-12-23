// Deploy Aegis Vault to Stellar testnet and run the full proof flow.
// Reads the deployer secret from the stellar CLI identity file; never prints it.
import { readFileSync, writeFileSync } from 'node:fs';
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

const POOL = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';
const ORACLE = 'CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI';
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const USDC = 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU';
const S = (n) => BigInt(Math.round(n * 1e7)); // 7-decimal stroops

const proof = { owner, pool: POOL, oracle: ORACLE, xlm: XLM, usdc: USDC, txs: {} };

async function submit(op, label) {
  const src = await server.getAccount(owner);
  let tx = new TransactionBuilder(src, { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx, undefined, 'record_allow_nonroot');
  if (sim.error) throw new Error(label + ' simulate: ' + sim.error);
  tx = rpc.assembleTransaction(tx, sim).build();
  const latest = await server.getLatestLedger();
  for (const op of tx.operations) {
    if (op.auth) op.auth = await Promise.all(op.auth.map((e) => {
      const addr = e.credentials?.address?.address || e.credentials?.address_v2?.address;
      return addr === owner
        ? authorizeEntry(e, kp, latest.sequence + 100, Networks.TESTNET) : e;
    }));
  }
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(label + ' send: ' + JSON.stringify(sent.errorResult));
  let got;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    got = await server.getTransaction(sent.hash);
    if (got.status !== 'NOT_FOUND') break;
  }
  if (got.status !== 'SUCCESS') { console.log(label,'FAILED hash',sent.hash, JSON.stringify(got.resultXdr?.toXDR('base64')||got).slice(0,500)); throw new Error(label + ' failed: ' + got.status); }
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

// 1. upload wasm
const wasm = readFileSync('target/wasm32v1-none/release/aegis_vault.wasm');
let vault = process.env.AEGIS_VAULT || null;
if (!vault) {
const upload = await submit(Operation.uploadContractWasm({ wasm }), 'uploadWasm');
const wasmHash = Buffer.from(scValToNative(xdr.ScVal.fromXDR(
  (await server.getTransaction(upload.hash)).returnValue.toXDR()))).toString('hex');
proof.wasmHash = wasmHash;
console.log('wasm hash', wasmHash);

// 2. deploy vault: cap 100 USDC, trigger 1.20, target 1.38, cooldown 60s
const deployOp = Operation.createCustomContract({
  address: new Address(owner),
  wasmHash: Buffer.from(wasmHash, 'hex'),
  constructorArgs: [
    new Address(owner).toScVal(), new Address(POOL).toScVal(), new Address(ORACLE).toScVal(),
    new Address(XLM).toScVal(), new Address(USDC).toScVal(),
    nativeToScVal(S(100), { type: 'i128' }), nativeToScVal(12000n, { type: 'i128' }),
    nativeToScVal(13800n, { type: 'i128' }), nativeToScVal(60n, { type: 'u64' }),
  ],
});
const deployed = await submit(deployOp, 'deployVault');
vault = deployed.retval;
}
proof.vault = vault;
console.log('vault', vault);

// 2b. BlendUSDC trustline for owner (borrowed funds land there)
{
  const src = await server.getAccount(owner);
  const tx = new TransactionBuilder(src, { fee: '100000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: new Asset('USDC', 'GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56') }))
    .setTimeout(120).build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 2000));
    const got = await server.getTransaction(sent.hash); if (got.status !== 'NOT_FOUND') break; }
  proof.txs.trustline = sent.hash; console.log('trustline', sent.hash);
}
// 3. open Blend position: 1,200 XLM collateral, borrow 270 BlendUSDC
await submit(new Contract(vault).call('open',
  nativeToScVal(S(1200), { type: 'i128' }), nativeToScVal(S(270), { type: 'i128' })), 'openPosition');
// 4. fund reserve 100 USDC from borrowed funds
await submit(new Contract(vault).call('fund_reserve', nativeToScVal(S(100), { type: 'i128' })), 'fundReserve');

const hf1 = await simulateCall(vault, 'health_factor_bps');
proof.hfAfterOpen = Number(hf1.value) / 10000;
console.log('HF after open', proof.hfAfterOpen);

// 5. refusal proof: healthy rescue must fail simulation
const refusal = await simulateCall(vault, 'rescue');
proof.healthyRescueRefused = Boolean(refusal.error);
console.log('healthy rescue refused:', proof.healthyRescueRefused);

// 6. borrower sets a conservative early line (trigger 1.75, target 2.00) and
//    the keeper rescue executes for real against Blend.
await submit(new Contract(vault).call('set_policy',
  nativeToScVal(S(100), { type: 'i128' }), nativeToScVal(17500n, { type: 'i128' }),
  nativeToScVal(20000n, { type: 'i128' }), nativeToScVal(60n, { type: 'u64' })), 'setEarlyTrigger');
const rescue = await submit(new Contract(vault).call('rescue'), 'rescue');
proof.rescueTx = rescue.hash;
proof.repaidUsdc = Number(rescue.retval) / 1e7;
const hf2 = await simulateCall(vault, 'health_factor_bps');
proof.hfAfterRescue = Number(hf2.value) / 10000;
console.log('repaid', proof.repaidUsdc, 'HF after rescue', proof.hfAfterRescue);

// 7. restore default policy
await submit(new Contract(vault).call('set_policy',
  nativeToScVal(S(100), { type: 'i128' }), nativeToScVal(12000n, { type: 'i128' }),
  nativeToScVal(13800n, { type: 'i128' }), nativeToScVal(60n, { type: 'u64' })), 'restorePolicy');

const st = await simulateCall(vault, 'state');
proof.finalState = JSON.parse(JSON.stringify(st.value, (k, v) => typeof v === 'bigint' ? v.toString() : v));
writeFileSync('deployments/testnet.json', JSON.stringify(proof, null, 2));
writeFileSync('public/deployments.json', JSON.stringify({
  vault, rescueTx: proof.rescueTx, hfBefore: proof.hfAfterOpen, hfAfter: proof.hfAfterRescue,
}, null, 2));
console.log(JSON.stringify(proof, null, 2));
