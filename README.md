<p align="center"><img src="public/logo.png" width="120" alt="Aegis ribbon logo"></p>

# Aegis

[![CI](https://github.com/societyhatematt/aegis/actions/workflows/ci.yml/badge.svg)](https://github.com/societyhatematt/aegis/actions/workflows/ci.yml) [![Stellar testnet](https://img.shields.io/badge/Stellar-testnet-5B4BFF)](https://stellar.expert/explorer/testnet/contract/CAZML5M62KPNCDL752FST3Y33437GHLIYOXXZX4OCZH4FEHTLRQOWSLC) [![Blend](https://img.shields.io/badge/Blend-TestnetV2-14120F)](https://github.com/blend-capital) [![License: MIT](https://img.shields.io/badge/License-MIT-B7F04A)](LICENSE)

**Automatic liquidation rescue for Blend borrowers on Stellar.**

Live: https://aegis-production-1ca989a9.up.railway.app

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
keeper triggers `rescue()` and the vault repays automatically — and it
**cannot borrow, withdraw, or spend past your cap**.

| | |
|---|---|
| Live demo | https://aegis-production-1ca989a9.up.railway.app |
| Vault (Stellar testnet) | [`CAZML5M62KPNCDL752FST3Y33437GHLIYOXXZX4OCZH4FEHTLRQOWSLC`](https://stellar.expert/explorer/testnet/contract/CAZML5M62KPNCDL752FST3Y33437GHLIYOXXZX4OCZH4FEHTLRQOWSLC) |
| Blend pool | [`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) (TestnetV2, status 0, verified live 2026-12-23) |
| Rescue proof | [TRANSACTIONS.md](TRANSACTIONS.md) |

## Proof first

Executed on Stellar testnet against the real Blend pool, 2026-12-23:

| Step | Result | Tx |
|---|---|---|
| Open position | 1,200 XLM collateral supplied, 270 BlendUSDC borrowed, HF **1.68** | [`e8029c88…`](https://stellar.expert/explorer/testnet/tx/e8029c88e9083d0d06e47d575171510349f85035a76ff63334fe07c1b2579837) |
| Fund reserve | 100 USDC capped reserve in vault | [`44bc81c7…`](https://stellar.expert/explorer/testnet/tx/44bc81c76cb7721993e2c04583b1b08f76c6f1a1fd5dd24c1e5838e9ee89d970) |
| Healthy rescue attempt | **Refused onchain** (HF 1.68 > trigger 1.20) | simulation error, see TRANSACTIONS.md |
| Keeper rescue | Borrower set conservative line 1.75 → vault repaid **43.2 USDC**, HF **1.68 → 2.00** | [`9006c4bb…`](https://stellar.expert/explorer/testnet/tx/9006c4bbcfad9a1f9702eed69d09483e6806ccd202a047b48eb1dbc504d1eb0c) |
| Policy restored | trigger 1.20, target 1.38, cap 100, spent 43.2, reserve 56.8 | [`297a110f…`](https://stellar.expert/explorer/testnet/tx/297a110f7ea00a4c51fb347d0a29f3171e9f4a35239bfe03de5b1f77be2500a8) |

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

### Aegis cannot…

- borrow against your collateral (no keeper borrow path exists)
- withdraw collateral or reserve (owner-only functions)
- spend past your cap, or past the reserve balance
- rescue a healthy position, or twice inside the cooldown

## Architecture

| Piece | What it does | Where |
|---|---|---|
| Aegis Vault (Soroban/Rust) | Owns Blend position + reserve; enforces HF/cap/cooldown; repays | `contracts/aegis-vault/src/lib.rs` |
| Keeper (Node) | Polls `health_factor_bps`, submits `rescue()` at trigger | `keeper/keeper.mjs` |
| Dashboard + simulation | Equinur-style judge demo: crash → rescue → receipt | `public/`, `server.mjs`, `lib/engine.mjs` |
| Deploy/proof script | Deploys vault, opens real Blend position, runs rescue | `scripts/deploy-testnet.mjs` |
| Proof record | Every tx hash, refusal, final state | `TRANSACTIONS.md`, `deployments/testnet.json` |

## Run it

```bash
npm install
npm test            # 6 engine tests: healthy refusal, crash rescue, cap, reserve, cooldown
# CI (.github/workflows/ci.yml) runs JS tests + cargo test on every push
npm start           # dashboard on :3000 — crash XLM, watch Aegis fire
cargo test          # Soroban vault tests (mock pool/oracle)
stellar contract build
AEGIS_VAULT=CAZML5M62KPNCDL752FST3Y33437GHLIYOXXZX4OCZH4FEHTLRQOWSLC \
AEGIS_KEEPER_SECRET=S... npm run keeper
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
  reconciliation against `get_positions`.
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
