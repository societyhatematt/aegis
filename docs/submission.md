# Stellar Hacks: Full Orbit — submission draft

Deadline: Dec 29, 2026 20:00 UTC (21:00 WAT). Platform: DoraHacks.

**Title:** Aegis — automatic liquidation rescue for Blend borrowers on Stellar

**One-liner:** HF 1.12. Liquidation at 1.00. Aegis fires. Pre-fund a capped
reserve; when health factor crosses your line, Aegis repays before
liquidation. The keeper cannot borrow or withdraw funds. All rescue spending is enforced by the vault’s configured cap and available reserve. The owner keeps an owner-only exit path.

**Links:** Live demo (Railway) · GitHub repo · Vault contract · TRANSACTIONS.md

**Judging map**
- Working product (30): live dashboard crash demo + real Blend testnet
  position opened, reserve funded, rescue executed by a separate keeper account (43.2 USDC,
  HF 1.68 → 2.00). Soroban RPC simulation rejected `rescue()` with `Healthy` at a health factor of 1.68. No transaction was submitted and no funds moved. Owner repay/withdraw exit proven. Tx hashes in TRANSACTIONS.md.
- Innovation (25): borrower-side rescue is white space — liquidator bots
  profit from auctions; Blend auth rules make naive keeper repay impossible,
  so the vault-owns-position + capped reserve + allowance design is the unlock.
- Market fit (25): Blend leveraged borrowers; fee = % of penalty avoided;
  distribution via Blend communities/wallets.
- Code quality (20): Rust Soroban vault + Node keeper + tested simulation
  engine mirroring contract rules; honest limits and failure log in README.

**Demo video script (≤3 min)**
0:00–0:10 HF 1.12 → Aegis fires → HF 1.38, tx hash on screen.
0:10–0:30 Borrower pain: Dutch auction penalty, asleep at 3am.
0:30–1:20 Live flow: open position, fund capped reserve, crash, auto-rescue.
1:20–1:45 Refusals: Soroban RPC simulation rejected `rescue()` with `Healthy` at a health factor of 1.68. No transaction was submitted and no funds moved. The keeper cannot borrow or withdraw funds. All rescue spending is enforced by the vault’s configured cap and available reserve.
1:45–2:15 Proof table: testnet txs, HF before/after, failure log.
2:15–2:40 Fee model + roadmap (smart-account self-custody, Reflector check).
Final: live link + repo.
