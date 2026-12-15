// Phase 4: My wishlist (docs/API.md). The owner's only way to reach their own wishlist items,
// which every other route keeps hidden from them by the surprise rule.
//
// Privacy: everything here reads and writes the owner's own `wishes` rows. Membership, order and
// every response depend only on those rows (and the season the owner chose), never on the gift the
// spouse plans with: its status, prices, store, givers, recipients, wished flag, season, or whether
// it still exists. Errors depend only on the request body and on whether the wish is the viewer's.
import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import type { z } from "zod";
import { giftRecipients, gifts, wishes } from "../../db/schema";
import { logWishActivity, wishAddedSummary, wishRemovedSummary, wishUpdatedSummary } from "../activity";
import { getOwnWish, loadOwnWishlist } from "../gift-access";
import { fail, idParam, parseJson } from "../http";
import { newWishRow, wishFieldsOf } from "../rules";
import { toWishItem } from "../serialize";
import type { AppEnv } from "../types";
import { wishCreate, wishPatch } from "../validation";
import { checkRefs } from "./gifts";

export const wishlistRoutes = new Hono<AppEnv>();

function requirePerson(personId: number | null): number {
  if (personId == null) fail(400, "Your account isn't linked to a person, so it can't have a wishlist");
  return personId;
}

/**
 * Creates a wish for the signed-in user: a gift with them as sole recipient, wished, an idea, in
 * the ideas inbox, plus their frozen wishes row. Used by POST /wishlist and (phase 5) by POST /gifts
 * for yourself alone, so both answer identically: a WishItem with status 201.
 */
export async function createWish(c: Context<AppEnv>, body: z.output<typeof wishCreate>): Promise<Response> {
  const db = c.var.db;
  const user = c.var.user;
  const personId = requirePerson(user.personId);
  await checkRefs(db, { newRecipientIds: [personId] });
  const now = new Date().toISOString();
  const gift = await db
    .insert(gifts)
    .values({
      ...body,
      seasonId: null,
      status: "idea",
      wished: true,
      isFamily: false,
      createdBy: user.id,
      updatedBy: user.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  const wish = newWishRow(gift.id, user.id, gift, now);
  await db.batch([
    db.insert(giftRecipients).values({ giftId: gift.id, personId }),
    db.insert(wishes).values(wish),
    logWishActivity(db, { id: user.id, personId }, "create", gift.id, wishAddedSummary(gift.title)),
  ]);
  return c.json(toWishItem(wish), 201);
}

wishlistRoutes.get("/", async (c) => {
  const rows = await loadOwnWishlist(c.var.db, c.var.user, c.var.today);
  return c.json(rows.map(toWishItem));
});

wishlistRoutes.post("/", async (c) => createWish(c, await parseJson(c, wishCreate)));

wishlistRoutes.patch("/:id", async (c) => {
  const id = idParam(c);
  const db = c.var.db;
  const user = c.var.user;
  const before = await getOwnWish(db, user, c.var.today, id);
  const body = await parseJson(c, wishPatch);

  const changed = (Object.keys(body) as (keyof typeof body)[]).some((k) => body[k] !== before[k]);
  if (!changed) return c.json(toWishItem(before));

  const now = new Date().toISOString();
  // Phase 5: the owner's season choice can't change any more; it keeps whatever it was.
  const next = { ...before, ...wishFieldsOf({ ...before, ...body }), seasonId: before.seasonId, updatedAt: now };
  await db.update(wishes).set(next).where(eq(wishes.id, id)).run();

  // The live gift (if the spouse hasn't deleted it) takes the owner's edits too, so the spouse
  // sees them. The response, and everything else the owner can see, is the same either way.
  if (before.giftId != null) {
    const gift = await db.select({ title: gifts.title }).from(gifts).where(eq(gifts.id, before.giftId)).get();
    if (gift) {
      await db.batch([
        db.update(gifts).set({ ...body, updatedBy: user.id, updatedAt: now }).where(eq(gifts.id, before.giftId)),
        logWishActivity(db, { id: user.id, personId: requirePerson(user.personId) }, "update", before.giftId, wishUpdatedSummary(body.title ?? gift.title)),
      ]);
    }
  }
  return c.json(toWishItem(next));
});

wishlistRoutes.delete("/:id", async (c) => {
  const id = idParam(c);
  const db = c.var.db;
  const user = c.var.user;
  const wish = await getOwnWish(db, user, c.var.today, id);
  // Always a soft withdraw, whatever happened to the gift: the spouse may already have bought it.
  const now = new Date().toISOString();
  await db.update(wishes).set({ withdrawnAt: now }).where(eq(wishes.id, id)).run();
  if (wish.giftId != null) {
    const gift = await db.select({ title: gifts.title }).from(gifts).where(eq(gifts.id, wish.giftId)).get();
    if (gift) {
      await db.batch([
        db.update(gifts).set({ withdrawnAt: now, updatedBy: user.id, updatedAt: now }).where(eq(gifts.id, wish.giftId)),
        logWishActivity(db, { id: user.id, personId: requirePerson(user.personId) }, "update", wish.giftId, wishRemovedSummary(gift.title)),
      ]);
    }
  }
  return c.json({ ok: true });
});
