// Aegis rescue engine — mirrors the Soroban vault rules exactly.
// HF = collateralValue * liquidationThreshold / debt. Trigger <=1.20, target 1.38.
export const TRIGGER_HF = 1.20;
export const TARGET_HF = 1.38;
export const LIQ_THRESHOLD = 0.90; // Blend XLM reserve l_factor, verified on testnet pool (TRANSACTIONS.md);

export function healthFactor({ collateralQty, price, debt }) {
  if (debt <= 0) return Infinity;
  return (collateralQty * price * LIQ_THRESHOLD) / debt;
}

export function repayNeeded(state) {
  const adj = state.collateralQty * state.price * LIQ_THRESHOLD;
  const targetDebt = adj / TARGET_HF;
  return Math.max(0, state.debt - targetDebt);
}

export function evaluateRescue(state, now = Date.now()) {
  const hf = healthFactor(state);
  if (hf > TRIGGER_HF) return { ok: false, reason: `healthy: HF ${hf.toFixed(2)} > trigger ${TRIGGER_HF}`, hf };
  if (state.lastRescueAt && now - state.lastRescueAt < state.cooldownMs)
    return { ok: false, reason: 'cooldown active', hf };
  const capLeft = state.cap - state.spent;
  if (capLeft <= 0) return { ok: false, reason: 'cap exhausted', hf };
  if (state.reserve <= 0) return { ok: false, reason: 'reserve empty', hf };
  const amount = Math.min(repayNeeded(state), capLeft, state.reserve);
  if (amount <= 0) return { ok: false, reason: 'nothing to repay', hf };
  return { ok: true, amount: round2(amount), hf };
}

export function applyRescue(state, now = Date.now()) {
  const verdict = evaluateRescue(state, now);
  if (!verdict.ok) return { ...verdict, state };
  const next = { ...state, debt: round2(state.debt - verdict.amount),
    reserve: round2(state.reserve - verdict.amount),
    spent: round2(state.spent + verdict.amount), lastRescueAt: now,
    rescues: state.rescues + 1 };
  return { ok: true, amount: verdict.amount, hfBefore: verdict.hf,
    hfAfter: healthFactor(next), state: next };
}

export const round2 = (n) => Math.round(n * 100) / 100;

export function freshState() {
  return { collateralQty: 1200, collateralAsset: 'XLM', price: 0.40,
    debt: 270, debtAsset: 'USDC', reserve: 100, cap: 100, spent: 0,
    cooldownMs: 60_000, lastRescueAt: null, rescues: 0, crashed: false };
}
export const CRASH_PRICE = 0.28; // -30%: HF 1.60 -> 1.12
