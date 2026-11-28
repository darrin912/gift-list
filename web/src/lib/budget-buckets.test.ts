import { describe, expect, it } from "vitest";
import { allocation, budgetBuckets } from "./format";

describe("budgetBuckets (bucket rule)", () => {
  it("the reported case: $100 gifts + $25 stocking budgets, $100 gifts + $10 stocking planned is not over", () => {
    const b = budgetBuckets({
      budgetCents: 10000,
      stockingBudgetCents: 2500,
      spentCents: 0,
      committedCents: 11000,
      giftsSpentCents: 0,
      giftsCommittedCents: 10000,
      stockingSpentCents: 0,
      stockingCommittedCents: 1000,
    });
    expect(b.over).toBe(false);
    expect(b.gifts).toEqual({ budgetCents: 10000, spentCents: 0, committedCents: 10000, remainingCents: 0, over: false });
    expect(b.stocking).toEqual({ budgetCents: 2500, spentCents: 0, committedCents: 1000, remainingCents: 1500, over: false });
  });

  it("derives the gifts share from totals when an older server omits gifts* fields", () => {
    const b = budgetBuckets({ budgetCents: 10000, stockingBudgetCents: 2500, spentCents: 4000, committedCents: 7000, stockingSpentCents: 1000, stockingCommittedCents: 0 });
    expect(b.gifts).toMatchObject({ spentCents: 3000, committedCents: 7000, remainingCents: 0, over: false });
    expect(b.stocking).toMatchObject({ remainingCents: 1500, over: false });
  });

  it("flags each bucket on its own", () => {
    const b = budgetBuckets({ budgetCents: 10000, stockingBudgetCents: 2500, spentCents: 13000, committedCents: 0, giftsSpentCents: 10000, giftsCommittedCents: 0, stockingSpentCents: 3000, stockingCommittedCents: 0 });
    expect(b.gifts.over).toBe(false);
    expect(b.stocking).toMatchObject({ remainingCents: -500, over: true });
    expect(b.over).toBe(true);
  });

  it("without a stocking budget, stocking counts toward the main budget and there is no stocking bucket", () => {
    const fig = { budgetCents: 10000, stockingBudgetCents: 0, spentCents: 10000, committedCents: 1000, giftsSpentCents: 10000, giftsCommittedCents: 0, stockingSpentCents: 0, stockingCommittedCents: 1000 };
    const b = budgetBuckets(fig);
    expect(b.stocking).toBeNull();
    expect(b.gifts).toEqual({ budgetCents: 10000, spentCents: 10000, committedCents: 1000, remainingCents: -1000, over: true });
    expect(b.over).toBe(true);
    expect(budgetBuckets({ ...fig, committedCents: 0 }).over).toBe(false);
  });

  it("no budget set is never over", () => {
    expect(budgetBuckets({ budgetCents: 0, stockingBudgetCents: 0, spentCents: 5000, committedCents: 0 }).over).toBe(false);
    const b = budgetBuckets({ budgetCents: 0, stockingBudgetCents: 2500, spentCents: 5000, committedCents: 0, stockingSpentCents: 0, stockingCommittedCents: 0 });
    expect(b.gifts.over).toBe(false);
    expect(b.stocking?.remainingCents).toBe(2500);
  });

  it("allocation counts stocking budgets alongside gift and family budgets", () => {
    expect(allocation(50000, [10000, 2500, 3000])).toEqual({ allocatedCents: 15500, unallocatedCents: 34500, overCents: 0 });
  });
});
