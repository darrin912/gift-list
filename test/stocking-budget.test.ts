// Budget bucket rule: stocking gifts count against the stocking budget when one is set.
import { describe, expect, it } from "vitest";
import { addDays, personBudgetBuckets, todayUtc } from "../src/worker/rules";
import { call, makeUser } from "./helpers";

const today = todayUtc();

async function setup() {
  const mom = await makeUser("Mom");
  const dad = await makeUser("Dad");
  const person = async (name: string) =>
    (await call("/people", { method: "POST", cookie: dad.cookie, body: { name: `${name}${mom.personId}`, kind: "kid" } })).body;
  const season = (
    await call("/seasons", { method: "POST", cookie: dad.cookie, body: { name: `Xmas ${mom.personId}`, date: addDays(today, 30), overallBudgetCents: 50000 } })
  ).body;
  const gift = async (body: Record<string, unknown>) => {
    const res = await call("/gifts", { method: "POST", cookie: dad.cookie, body: { seasonId: season.id, ...body } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const budget = (personId: number, body: Record<string, unknown>) =>
    call(`/seasons/${season.id}/budgets/${personId}`, { method: "PUT", cookie: dad.cookie, body });
  const dashboard = async () => (await call(`/dashboard?seasonId=${season.id}`, { cookie: mom.cookie })).body;
  return { mom, dad, person, season, gift, budget, dashboard };
}

describe("budget bucket rule", () => {
  it("$100 gifts + $25 stocking budgets, $100 gifts + $10 stocking planned: not over", async () => {
    const { person, gift, budget, dashboard } = await setup();
    const ava = await person("Ava");
    await budget(ava.id, { budgetCents: 10000, stockingBudgetCents: 2500 });
    await gift({ title: "Bike", recipientIds: [ava.id], status: "planned", estPriceCents: 10000 });
    await gift({ title: "Candy", recipientIds: [ava.id], status: "planned", category: "stocking", estPriceCents: 1000 });

    const d = await dashboard();
    const card = d.people.find((p: any) => p.personId === ava.id);
    expect(card).toMatchObject({
      budgetCents: 10000,
      stockingBudgetCents: 2500,
      spentCents: 0,
      committedCents: 11000, // total share, unchanged for backward compat
      giftsSpentCents: 0,
      giftsCommittedCents: 10000,
      stockingSpentCents: 0,
      stockingCommittedCents: 1000,
    });
    const b = personBudgetBuckets(card);
    expect(b.gifts).toMatchObject({ remainingCents: 0, over: false });
    expect(b.stocking).toMatchObject({ budgetCents: 2500, remainingCents: 1500, over: false });
    // The pot still counts every gift once.
    expect(d.totals).toMatchObject({ spentCents: 0, committedCents: 11000, remainingCents: 50000 - 11000 });
  });

  it("without a stocking budget, stocking gifts count toward the main budget", async () => {
    const { person, gift, budget, dashboard } = await setup();
    const ava = await person("Ava");
    await budget(ava.id, { budgetCents: 10000 });
    await gift({ title: "Bike", recipientIds: [ava.id], status: "ordered", estPriceCents: 10000 });
    await gift({ title: "Candy", recipientIds: [ava.id], status: "planned", category: "stocking", estPriceCents: 1000 });

    const card = (await dashboard()).people.find((p: any) => p.personId === ava.id);
    expect(card).toMatchObject({ stockingBudgetCents: 0, spentCents: 10000, committedCents: 1000, giftsSpentCents: 10000, giftsCommittedCents: 0 });
    const b = personBudgetBuckets(card);
    expect(b.stocking).toBeNull();
    expect(b.gifts).toMatchObject({ budgetCents: 10000, spentCents: 10000, committedCents: 1000, remainingCents: -1000, over: true });
  });

  it("splits a multi-recipient stocking gift per bucket (remainder cents to the lowest id)", async () => {
    const { person, gift, budget, dashboard } = await setup();
    const ava = await person("Ava");
    const ben = await person("Ben");
    await budget(ava.id, { budgetCents: 5000, stockingBudgetCents: 1000 });
    await budget(ben.id, { budgetCents: 5000, stockingBudgetCents: 1000 });
    await gift({ title: "Socks", recipientIds: [ben.id, ava.id], status: "planned", category: "stocking", estPriceCents: 301 });
    await gift({ title: "Game", recipientIds: [ava.id, ben.id], status: "wrapped", estPriceCents: 1001 });

    const d = await dashboard();
    const card = (id: number) => d.people.find((p: any) => p.personId === id);
    expect(card(ava.id)).toMatchObject({ giftsSpentCents: 501, giftsCommittedCents: 0, stockingSpentCents: 0, stockingCommittedCents: 151, spentCents: 501, committedCents: 151 });
    expect(card(ben.id)).toMatchObject({ giftsSpentCents: 500, giftsCommittedCents: 0, stockingSpentCents: 0, stockingCommittedCents: 150, spentCents: 500, committedCents: 150 });
    expect(d.totals).toMatchObject({ spentCents: 1001, committedCents: 301 });
  });

  it("allocation includes stocking budgets; the viewer's own card stays hidden", async () => {
    const { mom, person, budget, dashboard, season } = await setup();
    const ava = await person("Ava");
    await budget(ava.id, { budgetCents: 10000, stockingBudgetCents: 2500 });
    await budget(mom.personId, { budgetCents: 8000, stockingBudgetCents: 2000 });
    await call(`/seasons/${season.id}/family-budget`, { method: "PUT", cookie: mom.cookie, body: { budgetCents: 3000 } });

    const d = await dashboard();
    expect(d.totals).toMatchObject({ budgetCents: 50000, allocatedCents: 12500 + 10000 + 3000, unallocatedCents: 50000 - 25500 });
    expect(d.people.find((p: any) => p.personId === mom.personId)).toMatchObject({
      hidden: true,
      giftsSpentCents: 0,
      giftsCommittedCents: 0,
      stockingSpentCents: 0,
      stockingCommittedCents: 0,
    });
  });
});
