# Aegis — testnet proof

All transactions on Stellar testnet, 2026-12-23. Explorer: stellar.expert.
Machine-readable record: [`deployments/testnet.json`](deployments/testnet.json).

## Contracts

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

- **Healthy rescue refused:** at HF 1.68 with trigger 1.20, `rescue()`
  simulation failed onchain (`Healthy`) before any funds moved.
- **First vault version failed** `open()` with Soroban "contract re-entry
  not allowed": Blend `submit()` pulling tokens from the vault needs vault
  auth nested inside the pool call. Fixed with `approve` +
  `submit_with_allowance`, redeployed as the vault above. The failed
  attempt is why the allowance path is documented in the contract.
- The executed rescue used a borrower-set conservative trigger (1.75)
  because the shared testnet oracle cannot be crashed on cue. The
  liquidation-edge case (HF 1.10 → 1.38) is shown in the dashboard
  simulation using identical rules/math, and covered by unit tests.

## Final vault state

cap 100 · spent 43.2 · reserve 56.8 · debt 226.8 · collateral 1,200 XLM ·
rescues 1 · trigger 1.20 · target 1.38 · cooldown 60s.
