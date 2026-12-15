// Phase 5: Wishes = ideas for yourself. An idea for yourself alone is a wish (POST /gifts answers
// exactly like POST /wishlist), other users see the owner's original title, and can make a private
// copy to plan with. The owner must never be able to detect any of it.
import { describe, expect, it } from "vitest";
import { addDays, todayUtc } from "../src/worker/rules";
import { call, makeUser } from "./helpers";

const today = todayUtc();
type Who = { cookie: string };

async function setup() {
  const owner = await makeUser("Robin");
  const spouse = await makeUser("Casey");
  const n = owner.personId;
  const season = async (name: string, date: string, extra: Record<string, unknown> = {}) =>
    (await call("/seasons", { method: "POST", cookie: spouse.cookie, body: { name: `${name} ${n}`, date, ...extra } })).body;
  const s1 = await season("Xmas", addDays(today, 30), { overallBudgetCents: 100000 });
  const s2 = await season("Bday", addDays(today, 60), { kind: "birthday", honoreeId: owner.personId });
  const past = await season("Past", addDays(today, -100));
  const kid = (await call("/people", { method: "POST", cookie: spouse.cookie, body: { name: `Kid${n}`, kind: "kid" } })).body;
  const wish = async (body: Record<string, unknown>) => {
    const res = await call("/wishlist", { method: "POST", cookie: owner.cookie, body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const selfIdea = async (body: Record<string, unknown>) => {
    const res = await call("/gifts", { method: "POST", cookie: owner.cookie, body: { recipientIds: [owner.personId], ...body } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const patchGift = async (id: number, body: Record<string, unknown>) => {
    const res = await call(`/gifts/${id}`, { method: "PATCH", cookie: spouse.cookie, body });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const copy = async (id: number) => {
    const res = await call(`/gifts/${id}/private-copy`, { method: "POST", cookie: spouse.cookie });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const spouseGift = async (id: number) => (await call(`/gifts/${id}`, { cookie: spouse.cookie })).body;
  return { owner, spouse, s1, s2, past, kid, wish, selfIdea, patchGift, copy, spouseGift };
}

/** Drops the fields that legitimately differ between two otherwise identical items. */
function norm(x: any): any {
  if (Array.isArray(x)) return x.map(norm);
  if (x && typeof x === "object") {
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = x;
    return rest;
  }
  return x;
}

/** Everything the owner can read, as raw status + body text. */
async function ownerViews(who: Who, ctx: { s1: any; s2: any; personId: number }, titles: string[]) {
  const paths = [
    "/wishlist",
    "/gifts",
    "/gifts?includeCovered=1",
    "/gifts?seasonId=none",
    "/gifts?seasonId=none&includeCovered=1",
    `/gifts?seasonId=${ctx.s1.id}`,
    `/gifts?seasonId=${ctx.s2.id}`,
    "/gifts?wishlist=1",
    "/gifts?wished=1",
    `/gifts?recipientId=${ctx.personId}`,
    `/gifts?recipientId=${ctx.personId}&includeCovered=1`,
    `/dashboard?seasonId=${ctx.s1.id}`,
    `/dashboard?seasonId=${ctx.s2.id}`,
    "/activity?limit=100",
    `/history?personId=${ctx.personId}`,
    "/export.csv",
    `/export.csv?seasonId=${ctx.s1.id}`,
    "/stores",
    `/seasons/${ctx.s1.id}/draw`,
    ...titles.map((t) => `/gifts/similar?recipientIds=${ctx.personId}&title=${encodeURIComponent(t)}`),
  ];
  const out: Record<string, string> = {};
  for (const p of paths) {
    const res = await call(p, { cookie: who.cookie });
    out[p] = `${res.status} ${res.text}`;
  }
  return out;
}

describe("phase 5: an idea for yourself is a wish", () => {
  it("POST /gifts for yourself alone answers exactly like POST /wishlist, ignoring non-wish fields", async () => {
    const { owner, spouse, s1, kid, wish, spouseGift } = await setup();
    const fields = {
      title: "Rain jacket",
      description: "green",
      url: "https://shop.example.com/jacket",
      imageUrl: "https://shop.example.com/jacket.png",
      category: "clothing",
      priority: 1,
      estPriceCents: 9900,
    };
    const viaWishlist = await call("/wishlist", { method: "POST", cookie: owner.cookie, body: fields });
    const viaGifts = await call("/gifts", {
      method: "POST",
      cookie: owner.cookie,
      body: {
        ...fields,
        recipientIds: [owner.personId],
        isFamily: false,
        status: "ordered",
        wished: false,
        seasonId: s1.id,
        store: "Secret store",
        actualPriceCents: 1,
        giverIds: [kid.id],
        orderNumber: "X",
        trackingUrl: "not even a url",
        returnBy: "bogus",
        watchPrice: true,
        unknownField: 42,
      },
    });
    expect(viaGifts.status).toBe(201);
    expect(viaWishlist.status).toBe(201);
    expect(norm(viaGifts.body)).toEqual(norm(viaWishlist.body));
    expect(Object.keys(viaGifts.body)).toEqual(Object.keys(viaWishlist.body));
    expect([...viaGifts.headers.keys()].sort()).toEqual([...viaWishlist.headers.keys()].sort());
    expect(viaGifts.body).toMatchObject({ seasonId: null, title: "Rain jacket" });

    // Both on the owner's list, newest first.
    const list = (await call("/wishlist", { cookie: owner.cookie })).body;
    expect(list.map((w: any) => w.id)).toEqual([viaGifts.body.id, viaWishlist.body.id]);

    // The spouse sees a plain wished idea in the inbox, with none of the ignored fields.
    const g = await spouseGift(viaGifts.body.id);
    expect(g).toMatchObject({
      status: "idea",
      wished: true,
      seasonId: null,
      store: "",
      actualPriceCents: null,
      giverIds: [],
      orderNumber: "",
      trackingUrl: "",
      returnBy: null,
      watchPrice: false,
      isWishlistItem: true,
      wishOriginalTitle: "Rain jacket",
      coveredByGiftId: null,
      copyOf: null,
      recipientIds: [owner.personId],
    });
    const summaries = (await call("/activity?limit=100", { cookie: spouse.cookie })).body.map((r: any) => r.summary);
    expect(summaries.filter((s: string) => s === 'Added "Rain jacket" to their wishlist')).toHaveLength(2);

    // Validation errors on wish fields are the same as POST /wishlist's.
    for (const bad of [{ title: "" }, { title: "x", priority: 9 }, { title: "x", category: "nope" }, {}]) {
      const a = await call("/wishlist", { method: "POST", cookie: owner.cookie, body: bad });
      const b = await call("/gifts", { method: "POST", cookie: owner.cookie, body: { ...bad, recipientIds: [owner.personId], status: "given" } });
      expect(`${b.status} ${b.text}`, JSON.stringify(bad)).toBe(`${a.status} ${a.text}`);
    }
    void wish;
  });

  it("gifts shared with someone else, family gifts and gifts for others keep the normal behavior", async () => {
    const { owner, spouse, kid } = await setup();
    const shared = await call("/gifts", { method: "POST", cookie: owner.cookie, body: { title: "Shared", recipientIds: [owner.personId, kid.id], status: "planned" } });
    expect(shared.status).toBe(201);
    expect(shared.body).toMatchObject({ status: "planned", isWishlistItem: false, wished: false, wishOriginalTitle: null });
    const forSpouse = await call("/gifts", { method: "POST", cookie: owner.cookie, body: { title: "For you", recipientIds: [spouse.personId], status: "ordered" } });
    expect(forSpouse.body).toMatchObject({ status: "ordered", wishOriginalTitle: null, coveredByGiftId: null, copyOf: null });
    expect((await call("/wishlist", { cookie: owner.cookie })).body).toEqual([]);
    // isFamily must be absent or false; recipients exactly [me].
    const bad = await call("/gifts", { method: "POST", cookie: owner.cookie, body: { title: "x", recipientIds: [owner.personId], isFamily: true } });
    expect(bad.status).toBe(400);
  });

  it("PATCH /wishlist can't change seasonId; owner edits reach the spouse's copy of the facts", async () => {
    const { owner, s1, selfIdea, spouseGift } = await setup();
    const w = await selfIdea({ title: "Mug" });
    expect((await call(`/wishlist/${w.id}`, { method: "PATCH", cookie: owner.cookie, body: { seasonId: s1.id } })).status).toBe(400);
    const r = await call(`/wishlist/${w.id}`, { method: "PATCH", cookie: owner.cookie, body: { title: "Big mug" } });
    expect(r.body).toMatchObject({ title: "Big mug", seasonId: null });
    expect(await spouseGift(w.id)).toMatchObject({ title: "Big mug", wishOriginalTitle: "Big mug" });
  });
});

describe("phase 5: other users' view of a wish", () => {
  it("wishOriginalTitle keeps the owner's title after the spouse renames it", async () => {
    const { spouse, selfIdea, patchGift, spouseGift } = await setup();
    const w = await selfIdea({ title: "Hiking boots" });
    await patchGift(w.id, { title: "Boots (size 10, brown)" });
    expect(await spouseGift(w.id)).toMatchObject({ title: "Boots (size 10, brown)", wishOriginalTitle: "Hiking boots" });
    const listed = (await call("/gifts?seasonId=none", { cookie: spouse.cookie })).body.find((g: any) => g.id === w.id);
    expect(listed.wishOriginalTitle).toBe("Hiking boots");
  });

  it("the phase 5 fields never appear on the owner's own wishes, even once they're visible to them", async () => {
    const { owner, spouse, s1, selfIdea, patchGift, copy } = await setup();
    const a = await selfIdea({ title: "Shown later" });
    await patchGift(a.id, { seasonId: s1.id, status: "given" });
    const b = await selfIdea({ title: "Copied then shown" });
    const c = await copy(b.id);
    await patchGift(c.id, { seasonId: s1.id, status: "given" });
    await patchGift(b.id, { seasonId: s1.id });
    // Once the season has passed (time, not the other user), they become visible to the owner.
    await call(`/seasons/${s1.id}`, { method: "PATCH", cookie: spouse.cookie, body: { date: addDays(today, -10) } });
    const mine = (await call("/gifts", { cookie: owner.cookie })).body.filter((g: any) => [a.id, b.id, c.id].includes(g.id));
    expect(mine.map((g: any) => g.id).sort()).toEqual([a.id, b.id, c.id].sort());
    for (const g of mine) {
      expect(g).not.toHaveProperty("wishOriginalTitle");
      expect(g).not.toHaveProperty("coveredByGiftId");
      expect(g).not.toHaveProperty("copyOf");
    }
    const one = await call(`/gifts/${b.id}`, { cookie: owner.cookie });
    expect(one.text).not.toMatch(/wishOriginalTitle|coveredByGiftId|copyOf/);
    const hist = await call(`/history?personId=${owner.personId}`, { cookie: owner.cookie });
    expect(hist.text).not.toMatch(/wishOriginalTitle|coveredByGiftId|copyOf/);
  });
});

describe("phase 5: private copy", () => {
  it("copies the planning fields, resets the original, and hides it from the copier's lists", async () => {
    const { owner, spouse, s1, kid, selfIdea, patchGift, copy, spouseGift } = await setup();
    const w = await selfIdea({ title: "Record player", estPriceCents: 20000, url: "https://shop.example.com/rp" });
    await patchGift(w.id, {
      title: "Record player (walnut)",
      status: "ordered",
      seasonId: s1.id,
      actualPriceCents: 18000,
      store: "Audio shop",
      giverIds: [spouse.personId, kid.id],
      orderNumber: "R-1",
      trackingUrl: "https://track.example.com/r1",
      returnBy: addDays(today, 20),
      priority: 1,
      category: "other",
      description: "for the den",
    });
    const before = (await call(`/dashboard?seasonId=${s1.id}`, { cookie: spouse.cookie })).body.totals;

    const c = await copy(w.id);
    expect(c).toMatchObject({
      title: "Record player (walnut)",
      status: "ordered",
      seasonId: s1.id,
      actualPriceCents: 18000,
      estPriceCents: 20000,
      store: "Audio shop",
      giverIds: [spouse.personId, kid.id].sort((a, b) => a - b),
      orderNumber: "R-1",
      trackingUrl: "https://track.example.com/r1",
      returnBy: addDays(today, 20),
      priority: 1,
      category: "other",
      description: "for the den",
      url: "https://shop.example.com/rp",
      recipientIds: [owner.personId],
      wished: true,
      isWishlistItem: false,
      createdBy: spouse.userId,
      wishOriginalTitle: null,
      coveredByGiftId: null,
      copyOf: { wishId: w.id, ownerUserId: owner.userId },
    });
    expect(await spouseGift(c.id)).toEqual(c);
    const orig = await spouseGift(w.id);
    expect(orig).toMatchObject({ coveredByGiftId: c.id, wishOriginalTitle: "Record player" });

    // Money isn't double counted.
    const after = (await call(`/dashboard?seasonId=${s1.id}`, { cookie: spouse.cookie })).body;
    expect(after.totals).toEqual(before);
    expect(after.people.find((p: any) => p.personId === owner.personId).countsByStatus.idea).toBe(0);

    // Hidden from the copier's lists unless includeCovered=1.
    const ids = async (q: string) => (await call(`/gifts${q}`, { cookie: spouse.cookie })).body.map((g: any) => g.id);
    expect(await ids("")).not.toContain(w.id);
    expect(await ids("")).toContain(c.id);
    expect(await ids(`?seasonId=${s1.id}`)).not.toContain(w.id);
    expect(await ids("?includeCovered=1")).toContain(w.id);
    expect(await ids(`?seasonId=${s1.id}&includeCovered=1`)).toContain(w.id);
    expect((await call("/gifts?includeCovered=2", { cookie: spouse.cookie })).status).toBe(400);

    // Only once.
    const again = await call(`/gifts/${w.id}/private-copy`, { method: "POST", cookie: spouse.cookie });
    expect(again.status).toBe(409);
    // The copy itself isn't a wish, nor is a normal gift.
    expect((await call(`/gifts/${c.id}/private-copy`, { method: "POST", cookie: spouse.cookie })).status).toBe(400);
    // The owner can't reach it (it's hidden from them).
    expect((await call(`/gifts/${w.id}/private-copy`, { method: "POST", cookie: owner.cookie })).status).toBe(404);
    expect((await call(`/gifts/999999999/private-copy`, { method: "POST", cookie: spouse.cookie })).status).toBe(404);

    // Activity for the copy.
    const summaries = (await call("/activity?limit=100", { cookie: spouse.cookie })).body.map((r: any) => r.summary);
    expect(summaries).toContain(`Made a private copy of "Record player (walnut)" for ${owner.personName}`);

    // Deleting the copy brings the original back as a normal wish idea.
    expect((await call(`/gifts/${c.id}`, { method: "DELETE", cookie: spouse.cookie })).status).toBe(200);
    expect(await spouseGift(w.id)).toMatchObject({ coveredByGiftId: null, status: "ordered" });
    expect(await ids("")).toContain(w.id);
    // ...and it can be copied again.
    await copy(w.id);
  });

  it("the copy's store never shows up in the owner's /stores", async () => {
    const { owner, spouse, selfIdea, patchGift, copy } = await setup();
    const w = await selfIdea({ title: "Lamp" });
    const c = await copy(w.id);
    await patchGift(c.id, { store: `Copy store ${owner.personId}`, status: "ordered" });
    expect((await call("/stores", { cookie: owner.cookie })).body).not.toContain(`Copy store ${owner.personId}`);
    expect((await call("/stores", { cookie: spouse.cookie })).body).toContain(`Copy store ${owner.personId}`);
    // Even after the original is gone.
    expect((await call(`/gifts/${w.id}`, { method: "DELETE", cookie: spouse.cookie })).status).toBe(200);
    expect((await call("/stores", { cookie: owner.cookie })).body).not.toContain(`Copy store ${owner.personId}`);
  });
});

describe("phase 5: nothing others do leaks to the owner", () => {
  it("every owner view is byte-identical through edits, planning, moves, orders, private copies and deletes", async () => {
    const { owner, spouse, s1, s2, kid, wish, selfIdea, patchGift, copy } = await setup();
    const a = await selfIdea({ title: "Wool blanket", estPriceCents: 6000, status: "ordered", store: "ignored" });
    const b = await wish({ title: "Bird feeder", url: "https://shop.example.com/feeder" });
    const c = await selfIdea({ title: "Chess set", priority: 1 });
    const d = await wish({ title: "Tea sampler", estPriceCents: 3000 });
    // Something ordinary the owner can see, so the comparisons aren't of empty lists.
    await call("/gifts", { method: "POST", cookie: owner.cookie, body: { title: "Kid scooter", recipientIds: [kid.id], seasonId: s1.id, status: "ordered", store: "Toys" } });
    const titles = ["Wool blanket", "Bird feeder", "Chess set", "Tea sampler"];
    const ctx = { s1, s2, personId: owner.personId };
    const before = await ownerViews(owner, ctx, titles);
    const wishlist = async () => {
      const r = await call("/wishlist", { cookie: owner.cookie });
      return `${r.status} ${r.text}`;
    };
    const ideas = async () => {
      const r = await call("/gifts?seasonId=none", { cookie: owner.cookie });
      return `${r.status} ${r.text}`;
    };
    const w0 = before["/wishlist"]!;
    const i0 = before["/gifts?seasonId=none"]!;
    expect(JSON.parse(w0.slice(4))).toHaveLength(4);

    let copyA: any;
    let copyC: any;
    const steps: [string, () => Promise<unknown>][] = [
      ["rename", () => patchGift(a.id, { title: "Blanket (grey, queen)", description: "spouse notes" })],
      ["plan", () => patchGift(a.id, { status: "planned", estPriceCents: 5500, giverIds: [spouse.personId] })],
      ["move to a season", () => patchGift(a.id, { seasonId: s1.id })],
      ["mark ordered", () => patchGift(a.id, { status: "ordered", store: "Toys", actualPriceCents: 5200, orderNumber: "B-1" })],
      ["private copy", async () => (copyA = await copy(a.id))],
      ["plan the copy", () => patchGift(copyA.id, { status: "wrapped", seasonId: s2.id, store: `Copy only ${owner.personId}` })],
      ["copy a plain idea", async () => (copyC = await copy(c.id))],
      ["edit the copy", () => patchGift(copyC.id, { title: "Chess set (marble)", status: "planned", seasonId: s1.id })],
      ["delete the copy", async () => expect((await call(`/gifts/${copyA.id}`, { method: "DELETE", cookie: spouse.cookie })).status).toBe(200)],
      ["move b", () => patchGift(b.id, { seasonId: s2.id, status: "received", store: `Secret ${owner.personId}` })],
      ["hard-delete a covered original", async () => expect((await call(`/gifts/${c.id}`, { method: "DELETE", cookie: spouse.cookie })).status).toBe(200)],
      ["hard-delete an original", async () => expect((await call(`/gifts/${d.id}`, { method: "DELETE", cookie: spouse.cookie })).status).toBe(200)],
    ];
    for (const [label, step] of steps) {
      await step();
      expect(await wishlist(), label).toBe(w0);
      expect(await ideas(), label).toBe(i0);
    }
    const after = await ownerViews(owner, ctx, titles);
    for (const p of Object.keys(before)) expect(after[p], p).toBe(before[p]);

    // PATCH and DELETE still answer identically for every one of them (compared with a fresh twin).
    const all = { title: "Edited", description: "", url: "", imageUrl: "", category: "book", priority: 3, estPriceCents: 100 };
    const twin = await wish({ title: "Twin" });
    const t = await call(`/wishlist/${twin.id}`, { method: "PATCH", cookie: owner.cookie, body: all });
    for (const w of [a, b, c, d]) {
      const r = await call(`/wishlist/${w.id}`, { method: "PATCH", cookie: owner.cookie, body: all });
      expect(r.status).toBe(t.status);
      expect(norm(r.body)).toEqual(norm(t.body));
    }
    const td = await call(`/wishlist/${twin.id}`, { method: "DELETE", cookie: owner.cookie });
    for (const w of [a, b, c, d]) {
      const r = await call(`/wishlist/${w.id}`, { method: "DELETE", cookie: owner.cookie });
      expect(`${r.status} ${r.text}`).toBe(`${td.status} ${td.text}`);
    }
  });
});

describe("phase 5: the other user can't un-hide a wish or its private copy from the owner", () => {
  it("rejects moves that would show it to the owner, and allows moves into a live season", async () => {
    const { owner, spouse, s1, s2, kid, wish, selfIdea, copy } = await setup();
    const ctx = { s1, s2, personId: owner.personId };
    const archivedSeason = (await call("/seasons", { method: "POST", cookie: spouse.cookie, body: { name: `Old ${owner.personId}`, date: addDays(today, 90) } })).body;
    await call(`/seasons/${archivedSeason.id}`, { method: "PATCH", cookie: spouse.cookie, body: { archived: true } });
    const past = (await call("/seasons", { method: "POST", cookie: spouse.cookie, body: { name: `Past2 ${owner.personId}`, date: addDays(today, -50) } })).body;
    const w1 = await wish({ title: "Wish A" });
    const w2 = await selfIdea({ title: "Wish B" });
    const original = [w1.id, w2.id];
    const c1 = await copy(w1.id);
    const ids = [w2.id, c1.id];
    // Put them in a live season first (allowed).
    const titles = ["Wish A", "Wish B"];
    const snap = async () => ({ views: await ownerViews(owner, ctx, titles), byId: await Promise.all([...original, c1.id].map(async (i) => (await call(`/gifts/${i}`, { cookie: owner.cookie })).text)) });
    const attempts: Record<string, unknown>[] = [
      { recipientIds: [kid.id] },
      { isFamily: true },
      { seasonId: past.id },
      { seasonId: archivedSeason.id },
    ];
    for (const target of ids) {
      for (const body of attempts) {
        const before = await snap();
        const res = await call(`/gifts/${target}`, { method: "PATCH", cookie: spouse.cookie, body });
        expect(res.status, JSON.stringify(body) + res.text).toBe(400);
        expect(await snap()).toEqual(before);
      }
    }
    // The wish original's error names the owner.
    const e = await call(`/gifts/${w2.id}`, { method: "PATCH", cookie: spouse.cookie, body: { isFamily: true } });
    expect(e.body.error ?? e.text).toContain("Robin");
    // Moves into a live season keep it hidden and are allowed.
    for (const target of [w2.id, c1.id]) {
      const before = await snap();
      const res = await call(`/gifts/${target}`, { method: "PATCH", cookie: spouse.cookie, body: { seasonId: s1.id } });
      expect(res.status, res.text).toBe(200);
      expect(await snap()).toEqual(before);
    }
  });
});
