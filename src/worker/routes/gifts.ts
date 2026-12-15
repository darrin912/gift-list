import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { giftGivers, giftRecipients, gifts, people, seasons, users } from "../../db/schema";
import { copiedSummary, createdSummary, deletedSummary, logGiftActivity, recipientLabel, updatedSummary } from "../activity";
import {
  getVisibleGift,
  hasAnyRecipient,
  hasRecipient,
  isOwnWishSql,
  isWishlistItemSql,
  loadGiverIds,
  loadVisibleGifts,
  NO_WISH,
  notCoveredSql,
  type GiftWithRecipients,
} from "../gift-access";
import { fail, idParam, parseJson, parseQuery, zodMessage } from "../http";
import { checkFetchUrl } from "../link-preview";
import { checkGiftPrice } from "../price-watch";
import { takeRateLimit } from "../rate-limit";
import { isGiftHidden, titlesSimilar } from "../rules";
import { toGift, toSeason } from "../serialize";
import type { AppEnv, Variables } from "../types";
import { giftCreate, giftPatch, giftQuery, historyQuery, recipientsError, similarQuery, WISH_INPUT_FIELDS, wishCreate } from "../validation";
import { createWish } from "./wishlist";

export const CHECK_PRICE_MAX_PER_MINUTE = 10;
export const SIMILAR_MAX = 5;
const SIMILAR_EXCLUDED_STATUSES = ["returned", "idea"] as const;

type Db = Variables["db"];

export const giftRoutes = new Hono<AppEnv>();

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

giftRoutes.get("/", async (c) => {
  const f = parseQuery(c, giftQuery);
  const conds: SQL[] = [];
  if (f.seasonId === "none") conds.push(isNull(gifts.seasonId));
  else if (f.seasonId !== undefined) conds.push(eq(gifts.seasonId, f.seasonId));
  if (f.recipientId === "family") conds.push(eq(gifts.isFamily, true));
  else if (f.recipientId !== undefined) conds.push(hasRecipient(f.recipientId));
  if (f.status && f.status.length > 0) conds.push(inArray(gifts.status, f.status));
  if (f.store) conds.push(sql`lower(${gifts.store}) = lower(${f.store})`);
  if (f.category) conds.push(eq(gifts.category, f.category));
  if (f.giverId !== undefined) {
    conds.push(
      sql`EXISTS (SELECT 1 FROM ${giftGivers} WHERE ${giftGivers.giftId} = ${gifts.id} AND ${giftGivers.personId} = ${f.giverId})`,
    );
  }
  if (f.wished !== undefined) conds.push(eq(gifts.wished, f.wished === "1"));
  if (f.wishlist === "1") conds.push(isWishlistItemSql);
  else if (f.wishlist === "0") conds.push(sql`NOT ${isWishlistItemSql}`);
  // Phase 5: someone else's wish the viewer has covered with a private copy is left out (their
  // copy is what they plan with). Never left out for the wish's owner.
  if (f.includeCovered !== "1") conds.push(notCoveredSql(c.var.user.id));
  if (f.q) {
    const pattern = `%${escapeLike(f.q)}%`;
    conds.push(
      or(
        sql`${gifts.title} LIKE ${pattern} ESCAPE '\\'`,
        sql`${gifts.description} LIKE ${pattern} ESCAPE '\\'`,
        sql`${gifts.store} LIKE ${pattern} ESCAPE '\\'`,
      )!,
    );
  }

  const rows = await loadVisibleGifts(c.var.db, c.var.user, c.var.today, conds.length ? and(...conds) : undefined);
  rows.sort((a, b) => (a.gift.createdAt < b.gift.createdAt ? 1 : a.gift.createdAt > b.gift.createdAt ? -1 : b.gift.id - a.gift.id));
  const givers = await loadGiverIds(
    c.var.db,
    rows.map((r) => r.gift.id),
  );
  return c.json(rows.map((r) => toGift(r.gift, givers.get(r.gift.id) ?? [], c.var.user.id)));
});

/**
 * 400s if any referenced season or person doesn't exist, or a recipient is giver-only or archived.
 * `newRecipientIds` are the recipients being added (people already on the gift aren't re-checked
 * for being archived since).
 */
export async function checkRefs(
  db: Db,
  refs: { seasonId?: number | null; newRecipientIds?: number[]; giverIds?: number[] },
): Promise<void> {
  if (refs.seasonId != null) {
    const s = await db.select({ id: seasons.id }).from(seasons).where(eq(seasons.id, refs.seasonId)).get();
    if (!s) fail(400, "seasonId: season not found");
  }
  if (refs.newRecipientIds && refs.newRecipientIds.length > 0) {
    const found = await db
      .select({ id: people.id, giverOnly: people.giverOnly, archived: people.archived })
      .from(people)
      .where(inArray(people.id, refs.newRecipientIds))
      .all();
    if (found.length !== refs.newRecipientIds.length) fail(400, "recipientIds: person not found");
    if (found.some((p) => p.giverOnly)) fail(400, "recipientIds: giver-only people can't receive gifts");
    if (found.some((p) => p.archived)) fail(400, "recipientIds: archived people can't receive gifts");
  }
  if (refs.giverIds && refs.giverIds.length > 0) {
    const found = await db.select({ id: people.id }).from(people).where(inArray(people.id, refs.giverIds)).all();
    if (found.length !== refs.giverIds.length) fail(400, "giverIds: person not found");
  }
}

/**
 * A wish original (or a private copy of one) is hidden from the wish's owner by the surprise rule.
 * Whoever else edits it must not be able to change who it's for, family-ness or season so that it
 * stops being hidden: the owner would then start seeing it, and learn what the other user did.
 * 400s if the gift is hidden from its wish owner now but the resulting state would not be.
 */
async function guardWishOwnerSurprise(
  db: Db,
  today: string,
  gift: GiftWithRecipients,
  currentSeason: Parameters<typeof isGiftHidden>[1],
  next: { isFamily: boolean; recipientIds: number[]; season: Parameters<typeof isGiftHidden>[1] },
): Promise<void> {
  const ownerUserId = gift.wishOwnerUserId ?? gift.copyOfOwnerUserId;
  if (ownerUserId == null) return;
  const owner = await db.select({ personId: users.personId, displayName: users.displayName }).from(users).where(eq(users.id, ownerUserId)).get();
  if (!owner || owner.personId == null) return;
  if (!isGiftHidden(gift, currentSeason, owner.personId, today)) return;
  if (isGiftHidden({ isFamily: next.isFamily, recipientIds: next.recipientIds }, next.season, owner.personId, today)) return;
  fail(
    400,
    gift.wishOwnerUserId != null
      ? `This was wished for by ${owner.displayName}. To change who it's for or move it to a past season, make a private copy.`
      : `This is a private copy of ${owner.displayName}'s wish. It can't be changed to be for someone else, a family gift or a past season.`,
  );
}

/** "Ava", "Ava & Ben" (by ascending person id), or "the family". */
async function giftRecipientLabel(db: Db, gift: Pick<GiftWithRecipients, "recipientIds" | "isFamily">): Promise<string> {
  if (gift.isFamily || gift.recipientIds.length === 0) return recipientLabel([], gift.isFamily);
  const rows = await db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, gift.recipientIds)).all();
  const byId = new Map(rows.map((r) => [r.id, r.name]));
  return recipientLabel(
    [...gift.recipientIds].sort((a, b) => a - b).map((id) => byId.get(id) ?? "someone"),
    false,
  );
}

function recipientRows(giftId: number, personIds: number[]) {
  return personIds.map((personId) => ({ giftId, personId }));
}

/**
 * Phase 5: whether a raw POST /gifts body is for exactly the viewer (not a family gift). Checked on
 * the raw body so that nothing but the wish fields can affect the answer for a wish.
 */
function isForViewerOnly(raw: unknown, personId: number | null): raw is Record<string, unknown> {
  if (personId == null || !raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return (
    Array.isArray(r.recipientIds) &&
    r.recipientIds.length === 1 &&
    r.recipientIds[0] === personId &&
    (r.isFamily === undefined || r.isFamily === false)
  );
}

giftRoutes.post("/", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    fail(400, "Invalid JSON body");
  }
  // Phase 5: an idea for yourself alone is a wish, exactly like POST /wishlist: only the wish
  // fields are kept (everything else in the request is ignored), and the answer is a WishItem.
  if (isForViewerOnly(raw, c.var.user.personId)) {
    const picked = Object.fromEntries(WISH_INPUT_FIELDS.filter((k) => k in raw).map((k) => [k, raw[k]]));
    const parsed = wishCreate.safeParse(picked);
    if (!parsed.success) fail(400, zodMessage(parsed.error));
    return createWish(c, parsed.data);
  }

  const { giverIds, recipientIds, ...body } = await parseJson(c, giftCreate);
  const db = c.var.db;
  const user = c.var.user;
  await checkRefs(db, { seasonId: body.seasonId, newRecipientIds: recipientIds, giverIds });
  const now = new Date().toISOString();
  const row = await db
    .insert(gifts)
    .values({
      ...body,
      createdBy: user.id,
      updatedBy: user.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  const gift: GiftWithRecipients = { ...row, recipientIds: [...recipientIds].sort((a, b) => a - b), creatorPersonId: user.personId, ...NO_WISH };
  const label = await giftRecipientLabel(db, gift);
  await db.batch([
    logGiftActivity(db, user.id, "create", gift, createdSummary(gift.title, label)),
    ...(recipientIds.length ? [db.insert(giftRecipients).values(recipientRows(gift.id, recipientIds))] : []),
    ...(giverIds.length ? [db.insert(giftGivers).values(giverIds.map((personId) => ({ giftId: gift.id, personId })))] : []),
  ]);
  // Note: a gift shared with you is returned this once (you just typed it) but is hidden from
  // every later read by the surprise rule.
  return c.json(toGift(gift, giverIds, user.id), 201);
});

/**
 * GET /gifts/similar: the "given before" warning. Same recipient, other seasons (not the season
 * being edited), similar normalized title, not returned/idea, surprise rule applied.
 */
giftRoutes.get("/similar", async (c) => {
  const f = parseQuery(c, similarQuery);
  const db = c.var.db;
  const user = c.var.user;
  const today = c.var.today;

  let currentSeasonId: number | null | undefined;
  if (f.seasonId !== undefined) currentSeasonId = f.seasonId === "none" ? null : f.seasonId;
  if (currentSeasonId === undefined && f.excludeId !== undefined) {
    const self = (await loadVisibleGifts(db, user, today, eq(gifts.id, f.excludeId)))[0];
    if (self) currentSeasonId = self.gift.seasonId;
  }
  if (currentSeasonId === undefined) {
    const active = await db.select({ id: seasons.id }).from(seasons).where(eq(seasons.isActive, true)).get();
    currentSeasonId = active?.id ?? null;
  }

  let who: SQL;
  if (f.recipientIds === "family") who = eq(gifts.isFamily, true);
  else if (f.recipientIds !== undefined) who = hasAnyRecipient(f.recipientIds);
  else if (f.recipientId !== undefined) who = hasRecipient(f.recipientId);
  else fail(400, "recipientIds: required");

  const conds: SQL[] = [
    who,
    notCoveredSql(user.id),
    isNotNull(gifts.seasonId),
    notInArray(gifts.status, [...SIMILAR_EXCLUDED_STATUSES]),
  ];
  if (currentSeasonId != null) conds.push(ne(gifts.seasonId, currentSeasonId));
  if (f.excludeId !== undefined) conds.push(ne(gifts.id, f.excludeId));
  const rows = await loadVisibleGifts(db, user, today, and(...conds));
  const matches = rows
    .filter((r) => r.season && titlesSimilar(f.title, r.gift.title))
    .sort((a, b) => (a.season!.date < b.season!.date ? 1 : a.season!.date > b.season!.date ? -1 : b.gift.id - a.gift.id))
    .slice(0, SIMILAR_MAX);
  return c.json(
    matches.map((r) => ({
      giftId: r.gift.id,
      title: r.gift.title,
      seasonName: r.season!.name,
      seasonDate: r.season!.date,
      status: r.gift.status,
    })),
  );
});

giftRoutes.post("/:id/check-price", async (c) => {
  const id = idParam(c);
  const db = c.var.db;
  const { gift } = await getVisibleGift(db, c.var.user, c.var.today, id);
  if (!gift.url) fail(400, "This gift has no link to check");
  const check = checkFetchUrl(gift.url);
  if (!check.ok) fail(400, check.reason);
  const allowed = await takeRateLimit(db, `check-price:${c.var.user.id}`, CHECK_PRICE_MAX_PER_MINUTE, 60_000);
  if (!allowed) {
    c.header("Retry-After", "60");
    fail(429, "Too many price checks. Try again in a minute.");
  }
  const result = await checkGiftPrice(db, gift);
  const givers = await loadGiverIds(db, [id]);
  return c.json(
    toGift(
      { ...result.gift, recipientIds: gift.recipientIds, creatorPersonId: gift.creatorPersonId, wishOwnerUserId: gift.wishOwnerUserId, wishTitle: gift.wishTitle, copyOfOwnerUserId: gift.copyOfOwnerUserId },
      givers.get(id) ?? [],
      c.var.user.id,
    ),
  );
});

giftRoutes.get("/:id", async (c) => {
  const id = idParam(c);
  const { gift } = await getVisibleGift(c.var.db, c.var.user, c.var.today, id);
  const givers = await loadGiverIds(c.var.db, [gift.id]);
  return c.json(toGift(gift, givers.get(gift.id) ?? [], c.var.user.id));
});

giftRoutes.patch("/:id", async (c) => {
  const id = idParam(c);
  const db = c.var.db;
  const user = c.var.user;
  const { gift: before, season: beforeSeason } = await getVisibleGift(db, user, c.var.today, id);
  const { giverIds, recipientIds: recipientIdsIn, ...body } = await parseJson(c, giftPatch);

  // Recipients: setting isFamily: true alone clears the people; sending people alone makes it a
  // non-family gift. The resulting combination must be valid either way.
  let recipientIds = recipientIdsIn;
  if (body.isFamily === undefined && recipientIds !== undefined && recipientIds.length > 0) body.isFamily = false;
  if (body.isFamily === true && recipientIds === undefined) recipientIds = [];
  const isFamily = body.isFamily ?? before.isFamily;
  const nextRecipients = [...(recipientIds ?? before.recipientIds)].sort((a, b) => a - b);
  const error = recipientsError(isFamily, nextRecipients);
  if (error) fail(400, error);
  const added = recipientIds ? recipientIds.filter((p) => !before.recipientIds.includes(p)) : [];
  await checkRefs(db, { seasonId: body.seasonId, newRecipientIds: added, giverIds });
  const nextSeason = body.seasonId === undefined ? beforeSeason : body.seasonId === null ? null : ((await db.select().from(seasons).where(eq(seasons.id, body.seasonId)).get()) ?? null);
  await guardWishOwnerSurprise(db, c.var.today, before, beforeSeason, { isFamily, recipientIds: nextRecipients, season: nextSeason });

  const row = await db
    .update(gifts)
    .set({ ...body, updatedBy: user.id, updatedAt: new Date().toISOString() })
    .where(eq(gifts.id, id))
    .returning()
    .get();
  if (!row) fail(404, "Gift not found");
  const gift: GiftWithRecipients = {
    ...row,
    recipientIds: nextRecipients,
    creatorPersonId: before.creatorPersonId,
    wishOwnerUserId: before.wishOwnerUserId,
    wishTitle: before.wishTitle,
    copyOfOwnerUserId: before.copyOfOwnerUserId,
  };

  const label = await giftRecipientLabel(db, gift);
  const giversBefore = giverIds ? ((await loadGiverIds(db, [id])).get(id) ?? []) : [];
  const summary = updatedSummary(before, gift, { recipient: label }, giverIds ? { before: giversBefore, after: giverIds } : undefined);
  const stmts = [
    ...(summary ? [logGiftActivity(db, user.id, "update", gift, summary)] : []),
    ...(recipientIds
      ? [
          db.delete(giftRecipients).where(eq(giftRecipients.giftId, id)),
          ...(nextRecipients.length ? [db.insert(giftRecipients).values(recipientRows(id, nextRecipients))] : []),
        ]
      : []),
    ...(giverIds
      ? [
          db.delete(giftGivers).where(eq(giftGivers.giftId, id)),
          ...(giverIds.length ? [db.insert(giftGivers).values(giverIds.map((personId) => ({ giftId: id, personId })))] : []),
        ]
      : []),
  ];
  // Nothing changed -> no activity row and nothing to write.
  if (stmts.length) await db.batch(stmts as [(typeof stmts)[number], ...(typeof stmts)[number][]]);
  const givers = giverIds ?? (await loadGiverIds(db, [id])).get(id) ?? [];
  return c.json(toGift(gift, givers, user.id));
});

giftRoutes.delete("/:id", async (c) => {
  const id = idParam(c);
  const db = c.var.db;
  const user = c.var.user;
  const { gift } = await getVisibleGift(db, user, c.var.today, id);
  const label = await giftRecipientLabel(db, gift);
  await db.batch([
    // Phase 5: deleting a private copy uncovers the wish it was made from (the FK also does this).
    db.update(gifts).set({ coveredByGiftId: null }).where(eq(gifts.coveredByGiftId, id)),
    db.delete(gifts).where(eq(gifts.id, id)),
    logGiftActivity(db, user.id, "delete", gift, deletedSummary(gift.title, label)),
  ]);
  return c.json({ ok: true });
});

/**
 * POST /gifts/:id/private-copy (phase 5): the viewer's own copy of someone else's wish, to plan
 * with privately. The original is only marked as covered (nothing else on it changes), which
 * leaves it out of the viewer's lists and money. Nothing here is visible to the wish's owner: their /wishlist
 * reads only their frozen wishes row, and the copy is a normal gift for them, hidden by the
 * surprise rule (its activity row is logged with no season, so it stays hidden from them).
 */
giftRoutes.post("/:id/private-copy", async (c) => {
  const id = idParam(c);
  const db = c.var.db;
  const user = c.var.user;
  const { gift, season: giftSeason } = await getVisibleGift(db, user, c.var.today, id);
  if (gift.wishOwnerUserId == null || gift.wishOwnerUserId === user.id) fail(400, "Only someone else's wish can be copied");
  if (gift.coveredByGiftId != null) fail(409, "You already have a private copy of this wish");
  // The copy starts with the original's recipients and season; it must be hidden from the owner.
  const wishOwner = await db.select({ personId: users.personId }).from(users).where(eq(users.id, gift.wishOwnerUserId)).get();
  if (wishOwner?.personId != null && !isGiftHidden(gift, giftSeason, wishOwner.personId, c.var.today)) {
    fail(400, "This wish can't be copied right now.");
  }
  const giverIds = (await loadGiverIds(db, [id])).get(id) ?? [];
  const now = new Date().toISOString();
  const row = await db
    .insert(gifts)
    .values({
      seasonId: gift.seasonId,
      title: gift.title,
      description: gift.description,
      url: gift.url,
      imageUrl: gift.imageUrl,
      category: gift.category,
      status: gift.status,
      wished: true,
      priority: gift.priority,
      estPriceCents: gift.estPriceCents,
      actualPriceCents: gift.actualPriceCents,
      store: gift.store,
      orderNumber: gift.orderNumber,
      trackingUrl: gift.trackingUrl,
      returnBy: gift.returnBy,
      isFamily: gift.isFamily,
      copyOfWishId: gift.id,
      createdBy: user.id,
      updatedBy: user.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  // Claim the original; if someone else covered it in the meantime, undo the copy.
  const claimed = await db
    .update(gifts)
    .set({ coveredByGiftId: row.id })
    .where(and(eq(gifts.id, id), isNull(gifts.coveredByGiftId)))
    .returning({ id: gifts.id })
    .get();
  if (!claimed) {
    await db.delete(gifts).where(eq(gifts.id, row.id)).run();
    fail(409, "You already have a private copy of this wish");
  }
  const copy: GiftWithRecipients = { ...row, recipientIds: gift.recipientIds, creatorPersonId: user.personId, ...NO_WISH, copyOfOwnerUserId: gift.wishOwnerUserId };
  const label = await giftRecipientLabel(db, copy);
  await db.batch([
    logGiftActivity(db, user.id, "create", { ...copy, seasonId: null }, copiedSummary(copy.title, label)),
    ...(copy.recipientIds.length ? [db.insert(giftRecipients).values(recipientRows(copy.id, copy.recipientIds))] : []),
    ...(giverIds.length ? [db.insert(giftGivers).values(giverIds.map((personId) => ({ giftId: copy.id, personId })))] : []),
  ]);
  return c.json(toGift(copy, giverIds, user.id), 201);
});

/**
 * GET /stores: distinct store names, most used first. Unaffected by the surprise rule, except that
 * the viewer's own wishes never count, whatever the spouse has changed on them (phase 4: a store the
 * spouse set while buying one must not show up, or move up, in the owner's autocomplete), and
 * neither do private copies of them (phase 5).
 */
export async function listStores(db: Db, viewer: { id: number }): Promise<string[]> {
  const conds: SQL[] = [sql`${gifts.store} <> ''`, sql`NOT ${isOwnWishSql(viewer.id)}`];
  const rows = await db
    .select({ store: gifts.store, n: sql<number>`count(*)` })
    .from(gifts)
    .where(and(...conds))
    .groupBy(gifts.store)
    .orderBy(desc(sql`count(*)`), gifts.store)
    .all();
  return rows.map((r) => r.store);
}

/**
 * GET /history?personId=: the person's gifts grouped by season, newest season first. Leaves out
 * the active season, the ideas inbox, and (surprise rule) anything hidden from the viewer.
 */
export async function loadHistory(c: import("hono").Context<AppEnv>) {
  const { personId } = parseQuery(c, historyQuery);
  const db = c.var.db;
  const rows = await loadVisibleGifts(
    db,
    c.var.user,
    c.var.today,
    and(hasRecipient(personId), isNotNull(gifts.seasonId), eq(seasons.isActive, false), notCoveredSql(c.var.user.id)),
  );
  const bySeason = new Map<number, { season: NonNullable<(typeof rows)[number]["season"]>; gifts: typeof rows }>();
  for (const r of rows) {
    if (!r.season) continue;
    const entry = bySeason.get(r.season.id) ?? { season: r.season, gifts: [] };
    entry.gifts.push(r);
    bySeason.set(r.season.id, entry);
  }
  const groups = [...bySeason.values()].sort((a, b) =>
    a.season.date < b.season.date ? 1 : a.season.date > b.season.date ? -1 : b.season.id - a.season.id,
  );
  const givers = await loadGiverIds(
    db,
    rows.map((r) => r.gift.id),
  );
  return groups.map((g) => ({
    season: toSeason(g.season),
    gifts: g.gifts
      .sort((a, b) => (a.gift.createdAt < b.gift.createdAt ? -1 : a.gift.createdAt > b.gift.createdAt ? 1 : a.gift.id - b.gift.id))
      .map((r) => toGift(r.gift, givers.get(r.gift.id) ?? [], c.var.user.id)),
  }));
}
