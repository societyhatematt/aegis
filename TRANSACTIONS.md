# Aegis — testnet proof

All transactions on Stellar testnet. Explorer: stellar.expert.
Machine-readable records: [`deployments/testnet.json`](deployments/testnet.json) (v1, 2026-12-23),
[`deployments/testnet-v2.json`](deployments/testnet-v2.json) (v2, 2026-12-24, current vault).

## Vault v2 — separate keeper + owner exit path (2026-12-24, current)

Audit fix deploy: v1 vault had no collateral exit and its rescue was
owner-signed. V2 adds owner-only `repay_debt` / `withdraw_collateral`
(refuses if HF would fall to/below trigger) / `close_position`, amount
guards, and the rescue below was submitted by a **separate keeper account**
`GDXPSINJCWZISMKXQAVC6SMTSRIEB4ZGKKN35P4QVYWQQBTRLZGQQ6IH` running `keeper/keeper.mjs` — not the owner
`GAFDUGHZPLAUJB2OU7EBQDHUHOP6BB2L2STTFOKT6WSE7XGBHSEUSGBO`. Keeper holds no authority; it only pays fees.

| Contract | Address |
|---|---|
| Aegis Vault v2 | `CBAQ2PP7K6E2QGVANAL52JBBVR7ZLGERPCLOJRONH5EHVY7XUWBUSZVC` |
| Keeper (separate account) | `GDXPSINJCWZISMKXQAVC6SMTSRIEB4ZGKKN35P4QVYWQQBTRLZGQQ6IH` |

| Step | Hash |
|---|---|
| Upload vault v2 WASM (`1bfc340f…`) | `9b05ac620ec085d9c39c9cba3cf4c5f6540fc19b673898eb471b03457d5a1b28` |
| Deploy vault v2 (cap 100, trigger 1.20, target 1.38, cooldown 60s) | `dd0c508bee20a6e2a8874bee547833b429e063291949d3f4fd3da4ee75e26a02` |
| Open position: supply 1,200 XLM, borrow 270 BlendUSDC, HF 1.68 | `d993b96392ed5fe963f157c289beacdff5463f0c11b579c7adeb3a3b11e61a87` |
| Fund capped reserve: 100 USDC | `5e5e995fbd771aa8e9c7c1f4ef5e92a5cced6825d0aa497fc7d87c8d66585fca` |
| Healthy rescue attempt at trigger 1.20 | Soroban RPC simulation rejected `rescue()` with `Healthy` at a health factor of 1.68. No transaction was submitted and no funds moved. |
| Set conservative borrower line: trigger 1.75, target 2.00 | `6cd7bddc39d89e2e7b27390b3403353562f959b6acf71c92f8a2469d13e50c5e` |
| **Keeper rescue from separate keeper account: repaid 43.2 USDC, HF 1.68 → 2.00** | `948c9ea81d9e9c0ddc1391153631830c516e181a2cd3a1e56e6f767502ba9a02` |
| Restore default policy: trigger 1.20, target 1.38 | `b421ce546a84a436afa526bda7c4be64ebb7cc86989b17378bb666c978f3c238` |
| Owner exit proof: `repay_debt` 10 USDC from owner funds | `36be5f1b6e27990b0c7e31991a069e7451969a1ae36965ec1336523cea7987dd` |
| Owner exit proof: `withdraw_collateral` 10 XLM to owner | `b3c7bd5e248f807584bf760bbb78d92d9b2cb3b5cab00406cfa31c97d6e11c6a` |

Final v2 vault state: cap 100 · spent 43.2 · reserve 56.8 · debt 216.8 ·
collateral 1,190 XLM · rescues 1 · trigger 1.20 · target 1.38 · cooldown 60s ·
HF 2.07 at proof time. Dashboard reads this state live via Soroban RPC
(`/api/live-vault`).

## Vault v1 (2026-12-23, superseded)

### V1 contracts

| Contract | Address |
|---|---|
| Aegis Vault | `CAZML5M62KPNCDL752FST3Y33437GHLIYOXXZX4OCZH4FEHTLRQOWSLC` |
| Blend pool (TestnetV2) | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` |
| Blend oracle (SEP-40) | `CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI` |
| XLM SAC | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| BlendUSDC SAC (test token) | `CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU` |
| Owner / deployer | `GAFDUGHZPLAUJB2OU7EBQDHUHOP6BB2L2STTFOKT6WSE7XGBHSEUSGBO` |

Feasibility verified live before building: pool status 0 (active), XLM
reserve c_factor 0.90 / l_factor 0.90, BlendUSDC reserve enabled, oracle
XLM $0.42 / USDC $1.00 (7 decimals), pool survived the Dec 16 testnet reset.

## Transactions

| Step | Hash |
|---|---|
| Upload vault WASM (`6c26497f…f593`) | `6d26668ac870f0b1dac7ab60d4cee84c1badb1e519d2d82c578dcc589e310a8c` |
| Deploy vault (cap 100, trigger 1.20, target 1.38, cooldown 60s) | `f5bc4aa5f163aee2d86e8e6f879d4333ec9e8483708bd66c73e8dbe4644f987b` |
| BlendUSDC trustline (owner) | `2cda285daaf44fe31d037378190562ebd4c00a4b626ca669ad743ab7e8fbf8c3` |
| Open position: supply 1,200 XLM collateral, borrow 270 BlendUSDC | `e8029c88e9083d0d06e47d575171510349f85035a76ff63334fe07c1b2579837` |
| Fund capped reserve: 100 USDC | `44bc81c76cb7721993e2c04583b1b08f76c6f1a1fd5dd24c1e5838e9ee89d970` |
| Set conservative borrower line: trigger 1.75, target 2.00 | `e61a3194b038a17d4157205d87af74303c51128f66f276f941f556ee0c58f369` |
| **Keeper rescue: repaid 43.2 USDC, HF 1.68 → 2.00** | `9006c4bbcfad9a1f9702eed69d09483e6806ccd202a047b48eb1dbc504d1eb0c` |
| Restore default policy: trigger 1.20, target 1.38 | `297a110f7ea00a4c51fb347d0a29f3171e9f4a35239bfe03de5b1f77be2500a8` |

## Refusals and failures (kept honest)

- **Healthy rescue demonstration:** Soroban RPC simulation rejected `rescue()` with `Healthy` at a health factor of 1.68. No transaction was submitted and no funds moved.
- **First vault version failed** `open()` with Soroban "contract re-entry
  not allowed": Blend `submit()` pulling tokens from the vault needs vault
  auth nested inside the pool call. Fixed with `approve` +
  `submit_with_allowance`, redeployed as the vault above. The failed
  attempt is why the allowance path is documented in the contract.
- The executed rescue used a borrower-set conservative trigger (1.75)
  because the shared testnet oracle cannot be crashed on cue. The
  liquidation-edge case (HF 1.12 → 1.38) is shown in the dashboard
  simulation using identical rules/math, and covered by unit tests.

## Final v1 vault state

cap 100 · spent 43.2 · reserve 56.8 · debt 226.8 · collateral 1,200 XLM ·
rescues 1 · trigger 1.20 · target 1.38 · cooldown 60s.
