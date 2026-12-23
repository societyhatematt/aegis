import { test } from 'node:test';
import assert from 'node:assert';
import { freshState, healthFactor, evaluateRescue, applyRescue, CRASH_PRICE } from '../lib/engine.mjs';

test('healthy position: rescue refused', () => {
  const s = freshState();
  assert.ok(Math.abs(healthFactor(s) - 1.60) < 0.01, healthFactor(s));
  assert.equal(evaluateRescue(s).ok, false);
});
test('crash to HF 1.12, rescue restores ~1.38 within cap', () => {
  const s = { ...freshState(), price: CRASH_PRICE };
  assert.ok(Math.abs(healthFactor(s) - 1.12) < 0.01, healthFactor(s));
  const r = applyRescue(s);
  assert.equal(r.ok, true);
  assert.ok(r.amount <= s.cap && r.amount <= s.reserve);
  assert.ok(Math.abs(r.hfAfter - 1.38) < 0.01, r.hfAfter);
});
test('cap is hard: spent at cap refuses', () => {
  const s = { ...freshState(), price: CRASH_PRICE, spent: 100 };
  assert.equal(evaluateRescue(s).ok, false);
});
test('reserve is hard: empty reserve refuses', () => {
  const s = { ...freshState(), price: CRASH_PRICE, reserve: 0 };
  assert.equal(evaluateRescue(s).ok, false);
});
test('cooldown refuses second rescue', () => {
  const s = { ...freshState(), price: CRASH_PRICE };
  const r = applyRescue(s, 1000);
  const again = evaluateRescue({ ...r.state, price: 0.20 }, 2000);
  assert.equal(again.ok, false);
  assert.match(again.reason, /cooldown/);
});
test('partial rescue never exceeds cap even in deeper crash', () => {
  const s = { ...freshState(), price: 0.22, cap: 40 };
  const r = applyRescue(s);
  assert.equal(r.amount, 40);
});
