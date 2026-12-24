<p align="center"><img src="public/logo.png" width="120" alt="Aegis ribbon logo"></p>

# Aegis

[![CI](https://github.com/societyhatematt/aegis/actions/workflows/ci.yml/badge.svg)](https://github.com/societyhatematt/aegis/actions/workflows/ci.yml) [![Stellar testnet](https://img.shields.io/badge/Stellar-testnet-5B4BFF)](https://stellar.expert/explorer/testnet/contract/CBAQ2PP7K6E2QGVANAL52JBBVR7ZLGERPCLOJRONH5EHVY7XUWBUSZVC) [![Blend](https://img.shields.io/badge/Blend-TestnetV2-14120F)](https://github.com/blend-capital) [![License: MIT](https://img.shields.io/badge/License-MIT-B7F04A)](LICENSE)

**Automatic liquidation rescue for Blend borrowers on Stellar.**

Live: https://aegis-production-1ca989a9.up.railway.app

![Aegis dashboard: crash simulation console and live vault state](docs/screenshot.png)

## Look

Cream editorial finance, near-black serif, violet rescue accent, ribbon mark. Dashboard separates an interactive simulation from executed testnet proof: health factor, liquidation line, trigger, target, capped reserve, rescue receipt.

## Try it as a judge

1. Open live demo.
2. Run the labelled simulation: crash XLM −30%, HF 1.60 to 1.12, crossing the 1.20 trigger.
3. Click keeper rescue in the simulation: repay 50.87 USDC toward target HF 1.38.
4. Check refusal cases and rescue tx in proof table below.

**Before liquidation at 1.00, Aegis fires.**

Aegis saves your Blend position before liquidation. You pre-fund a capped
rescue reserve in an Aegis Vault; when health factor crosses your line, a
keeper triggers `rescue()` and the vault repays automatically. **The keeper cannot borrow or withdraw funds. All rescue spending is enforced by the vault’s configured cap and available reserve.**
The owner keeps an owner-only exit path (`repay_debt` / `withdraw_collateral` /
`close_position`).

| | |
|---|---|
| Live demo | https://aegis-production-1ca989a9.up.railway.app |
| Vault (Stellar testnet) | [`CBAQ2PP7K6E2QGVANAL52JBBVR7ZLGERPCLOJRONH5EHVY7XUWBUSZVC`](https://stellar.expert/explorer/testnet/contract/CBAQ2PP7K6E2QGVANAL52JBBVR7ZLGERPCLOJRONH5EHVY7XUWBUSZVC) |
| Blend pool | [`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) (TestnetV2, status 0, verified live 2026-12-23) |
| Rescue proof | [TRANSACTIONS.md](TRANSACTIONS.md) |

## Proof first

Executed on Stellar testnet against the real Blend pool, 2026-12-24 (vault v2 with owner exit path; v1 proof kept in TRANSACTIONS.md):

| Step | Result | Tx |
|---|---|---|
| Open position | 1,200 XLM collateral supplied, 270 BlendUSDC borrowed, HF **1.68** | [`d993b963…`](https://stellar.expert/explorer/testnet/tx/d993b96392ed5fe963f157c289beacdff5463f0c11b579c7adeb3a3b11e61a87) |
| Fund reserve | 100 USDC capped reserve in vault | [`5e5e995f…`](https://stellar.expert/explorer/testnet/tx/5e5e995fbd771aa8e9c7c1f4ef5e92a5cced6825d0aa497fc7d87c8d66585fca) |
| Healthy rescue attempt | Soroban RPC simulation rejected `rescue()` with `Healthy` at a health factor of 1.68. No transaction was submitted and no funds moved. | RPC simulation, see TRANSACTIONS.md |
| Keeper rescue | Borrower set conservative line 1.75 → **separate keeper account** `GDXPSINJ…` (not the owner) ran `keeper/keeper.mjs`, vault repaid **43.2 USDC**, HF **1.68 → 2.00** | [`948c9ea8…`](https://stellar.expert/explorer/testnet/tx/948c9ea81d9e9c0ddc1391153631830c516e181a2cd3a1e56e6f767502ba9a02) |
| Policy restored | trigger 1.20, target 1.38, cap 100, spent 43.2, reserve 56.8 |
| Owner exit proof | owner `repay_debt` 10 USDC from own funds, then `withdraw_collateral` 10 XLM; HF **2.07**, collateral 1,190 XLM, debt 216.8 | [`36be5f1b…`](https://stellar.expert/explorer/testnet/tx/36be5f1b6e27990b0c7e31991a069e7451969a1ae36965ec1336523cea7987dd) · [`b3c7bd5e…`](https://stellar.expert/explorer/testnet/tx/b3c7bd5e248f807584bf760bbb78d92d9b2cb3b5cab00406cfa31c97d6e11c6a) | [`b421ce54…`](https://stellar.expert/explorer/testnet/tx/b421ce546a84a436afa526bda7c4be64ebb7cc86989b17378bb666c978f3c238) |

The dashboard crash simulation shows the liquidation-edge case the testnet
oracle cannot be crashed on cue for: XLM −30%, HF **1.60 → 1.12**, crossing
trigger **1.20**; simulated keeper repays **50.87 USDC** from the capped reserve,
HF **→ 1.38**. Same rules, same math: both use the Blend XLM reserve
**l_factor 0.90** (`L_FACTOR_BPS = 9_000` in the contract, `LIQ_THRESHOLD = 0.90`
in `lib/engine.mjs` and the dashboard; verified against the live pool, see
TRANSACTIONS.md). Both are tested in CI.

## The problem

Blend liquidations are Dutch auctions. Once HF < 1.00, anyone can fill the
auction and take collateral at a discount. Borrowers asleep, travelling, or
watching the wrong chart pay the penalty. Liquidator bots profit from this;
nobody protects the borrower — because Blend `submit()` requires the
position owner's auth, so a keeper cannot repay a normal account's loan.

## How Aegis works

```mermaid
flowchart LR
  B[Borrower] -->|open: collateral + borrow| V[Aegis Vault<br/>owns Blend position]
  B -->|fund_reserve: capped USDC| V
  V -->|submit_with_allowance| P[Blend Pool]
  O[Blend oracle<br/>SEP-40 prices] --> V
  K[Keeper] -->|rescue only| V
  V -->|Repay, capped| P
```

1. **Vault owns the position.** `open()` supplies collateral and borrows
   through Blend `submit_with_allowance` (approve + allowance avoids Soroban
   contract re-entry). Borrowed funds go to the borrower.
2. **Borrower sets the policy.** Cap, trigger HF (default 1.20), target HF
   (1.38), cooldown. Reserve is pre-funded in the debt token.
3. **Keeper watches, vault decides.** `rescue()` is permissionless, but the
   vault recomputes HF from Blend oracle prices and enforces trigger, cap,
   reserve and cooldown onchain before repaying via Blend `Repay`.

### Keeper limits, owner exit

The keeper cannot borrow or withdraw funds. All rescue spending is enforced by the vault’s configured cap and available reserve.

- The keeper cannot borrow against your collateral (no keeper borrow path exists).
- The keeper cannot withdraw collateral or reserve (no keeper withdrawal path).
- Rescue spending cannot pass your cap, or the reserve balance.
- `rescue()` cannot rescue a healthy position, or run twice inside the cooldown.
- The owner exit exists and is owner-only: `repay_debt` / `withdraw_collateral` /
  `close_position`. Collateral withdrawal refuses if it would push HF to/below
  the trigger while debt remains.

## Architecture

| Piece | What it does | Where |
|---|---|---|
| Aegis Vault (Soroban/Rust) | Owns Blend position + reserve; enforces HF/cap/cooldown; repays | `contracts/aegis-vault/src/lib.rs` |
| Keeper (Node) | Polls `health_factor_bps`, submits `rescue()` at trigger | `keeper/keeper.mjs` |
| Dashboard + simulation | judge demo: crash → rescue → receipt | `public/`, `server.mjs`, `lib/engine.mjs` |
| Deploy/proof scripts | v1 proof; v2 deploy + separate-keeper rescue + owner exit proof | `scripts/deploy-testnet.mjs`, `scripts/proof-v2.mjs` |
| Proof record | Every tx hash, refusal, final state | `TRANSACTIONS.md`, `deployments/testnet.json`, `deployments/testnet-v2.json` |

## Run it

Versions used: Node 24 (CI: Node 20), Rust stable (cargo 1.100), soroban-sdk 25,
@stellar/stellar-sdk 17.5. Stellar CLI is not required; deploy/proof scripts
use the JS SDK and read the deployer identity from
`~/.config/stellar/identity/aegis-deployer.toml` (never committed).

```bash
npm install
npm test            # 6 engine tests: healthy refusal, crash rescue, cap, reserve, cooldown
cargo test          # 7 Soroban vault tests: distinct oracle prices, guards, owner exit, cooldown, auth
# CI (.github/workflows/ci.yml) runs JS tests + cargo test on every push
npm start           # dashboard on :3000 — simulation + live vault state via RPC

# build + deploy a fresh vault and run the full testnet proof
# (open position, fund reserve, separate-keeper rescue, owner exit proof)
cargo build --release --target wasm32v1-none -p aegis-vault
node scripts/proof-v2.mjs

# run the keeper against a vault (keeper account only needs testnet fees;
# it is not the owner and cannot borrow/withdraw)
AEGIS_VAULT=CBAQ2PP7K6E2QGVANAL52JBBVR7ZLGERPCLOJRONH5EHVY7XUWBUSZVC AEGIS_KEEPER_SECRET=<keeper secret> node keeper/keeper.mjs
AEGIS_KEEPER_ONCE=1 AEGIS_VAULT=CBAQ2PP7K6E2QGVANAL52JBBVR7ZLGERPCLOJRONH5EHVY7XUWBUSZVC AEGIS_KEEPER_SECRET=<keeper secret> node keeper/keeper.mjs
```

## Market

First users: Blend borrowers with leveraged XLM/USDC positions who cannot
watch HF around the clock. Fee model: small % of penalty avoided, or flat
per rescue — cheaper than one liquidation discount. Distribution: Blend
borrower communities, wallet integrations, keeper template for other pools.

## Honest limits

- **Testnet, unaudited, no real funds.** BlendUSDC is a test token, not Circle USDC.
- **Vault custody tradeoff:** the vault contract owns the position. That is
  what makes permissionless rescue possible today; the roadmap is an
  OpenZeppelin smart account with a pool-scoped session policy so the
  position stays in the borrower's own account.
- **Accounting drift:** vault tracks collateral/debt quantities; Blend
  interest accrues on shares, so long-lived positions need periodic
  reconciliation against `get_positions`. `close_position()` repays tracked
  debt and withdraws tracked collateral in one Blend submit; interest drift
  can leave a dust liability, so a production close needs that reconciliation
  (or a repay buffer) first. Partial exit (`repay_debt`,
  `withdraw_collateral`) is proven on testnet; full close is unit-tested.
- **Hardcoded l_factor:** `L_FACTOR_BPS = 9_000` is the XLM reserve factor on
  this Blend pool, verified live. A multi-collateral vault must read the
  factor per reserve from the pool.
- **Oracle:** prices come from the Blend pool's SEP-40 oracle (mock on
  testnet, XLM $0.42 at proof time). The contract rejects prices older than
  **7 days** — a deliberate testnet compromise because the mock oracle lags.
  That bound is far too loose for mainnet: production needs a minutes-scale
  staleness bound and a Reflector deviation cross-check with pause — oracle
  manipulation has drained lending pools before.
- **Reserve exhaustion:** if the crash is deeper than cap + reserve, rescue
  is partial. Aegis buys time; it does not repeal liquidation.
- Flash-loan deleverage (sell collateral, repay, no reserve needed) is roadmap.

## Roadmap

1. Smart-account session policy (self-custody positions)
2. Reflector cross-check + oracle deviation pause
3. `get_positions` reconciliation for interest drift
4. Multi-pool / multi-collateral vaults, keeper template
5. Mainnet audit

## License

MIT. See [LICENSE](LICENSE).
