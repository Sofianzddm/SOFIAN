/**
 * Invariant soldes : remaining = accrued − taken, reste ≤ acquis.
 * Run: node --import tsx src/lib/rh/leave-balance-invariant.test.ts
 */
import { syncLeaveBalanceNumbers } from "@/components/rh/lib/calculations";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

const clamp = syncLeaveBalanceNumbers({
  accrued: 10.4,
  taken: 0,
  remaining: 12.4014,
});
assert(clamp.remaining === 10.4 && clamp.taken === 0, "reste plafonné aux acquis");

const fromTaken = syncLeaveBalanceNumbers({ accrued: 10.4, taken: 2 });
assert(fromTaken.remaining === 8.4, "reste = acquis − pris");

const adjust = syncLeaveBalanceNumbers({
  accrued: 8.32,
  taken: 0,
  remaining: 9.319,
});
assert(adjust.remaining === 8.32 && adjust.taken === 0, "adjust ne dépasse pas acquis");

const overTaken = syncLeaveBalanceNumbers({ accrued: 5, taken: 9 });
assert(overTaken.taken === 5 && overTaken.remaining === 0, "pris plafonné");

console.log("✓ leave balance invariant");
