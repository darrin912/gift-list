// Gift reads that always apply the surprise rule. Routes must load gifts through
// these helpers rather than querying the gifts table directly.
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { giftGivers, giftRecipients, gifts, seasons, users, wishes, type GiftRow, type SeasonRow, type WishRow } from "../db/schema";
import { notFound } from "./http";
import { isGiftHidden, isWishLive } from "./rules";
import type { ApiUser, Variables } from "./types";

type Db = Variables["db"];

/**
 * A gift row plus its recipients (sorted ascending; empty for family gifts), the person linked
 * to its creator (for the wishlist definition, see rules.ts isWishlistItem), and (phase 5) the
 * owner and frozen title of its wishes row, if it was created as someone's wish.
 */
export type GiftWithRecipients = GiftRow & {
  recipientIds: number[];
  creatorPersonId: number | null;
  wishOwnerUserId: number | null;
  wishTitle: string | null;
  /** On a private copy: the owner of the wish it was copied from. */
  copyOfOwnerUserId: number | null;
};

/** The wish facts of a gift that has none (a new gift that isn't a wish). */
export const NO_WISH = { wishOwnerUserId: null, wishTitle: null, copyOfOwnerUserId: null } as const;

export interface GiftWithSeason {
  gift: GiftWithRecipients;
  season: SeasonRow | null;
}

/** D1 allows at most 100 bound parameters per statement. */
const CHUNK = 90;

/** The gift's recipient ids as a JSON array, computed in the same query as the gift. */
const recipientIdsJson = sql<string>`(SELECT json_group_array(${giftRecipients.personId}) FROM ${giftRecipients} WHERE ${giftRecipients.giftId} = ${gifts.id})`;

/** Phase 5: the owner of the gift's wishes row (null: not a wish), in the same query as the gift. */
const wishOwnerSql = sql<number | null>`(SELECT ${wishes.ownerUserId} FROM ${wishes} WHERE ${wishes.giftId} = ${gifts.id} LIMIT 1)`;

/** Phase 5: the title in the owner's frozen wish, in the same query as the gift. */
const wishTitleSql = sql<string | null>`(SELECT ${wishes.title} FROM ${wishes} WHERE ${wishes.giftId} = ${gifts.id} LIMIT 1)`;

/** Phase 5: on a private copy, the owner of the wish it was copied from. */
const copyOfOwnerSql = sql<number | null>`(SELECT ${wishes.ownerUserId} FROM ${wishes} WHERE ${wishes.id} = ${gifts.copyOfWishId})`;

/**
 * SQL condition for non-owners' lists (phase 5): leaves out wishes the viewer has covered with a
 * private copy. Covered gifts are never left out for the wish's owner, so nothing the viewer
 * does changes what the owner sees.
 */
export function notCoveredSql(viewerUserId: number): SQL {
  return sql`(${gifts.coveredByGiftId} IS NULL OR EXISTS (SELECT 1 FROM ${wishes} WHERE ${wishes.giftId} = ${gifts.id} AND ${wishes.ownerUserId} = ${viewerUserId}))`;
}

/** The person linked to the gift's creator, computed in the same query as the gift. */
const creatorPersonIdSql = sql<number | null>`(SELECT ${users.personId} FROM ${users} WHERE ${users.id} = ${gifts.createdBy})`;

/**
 * SQL condition: the gift is a wishlist item (same definition as rules.ts isWishlistItem): wished,
 * not a family gift, exactly one recipient, and that recipient is the creator's own person.
 */
export const isWishlistItemSql: SQL = sql`(${gifts.wished} = 1 AND ${gifts.isFamily} = 0
  AND (SELECT count(*) FROM ${giftRecipients} WHERE ${giftRecipients.giftId} = ${gifts.id}) = 1
  AND EXISTS (SELECT 1 FROM ${giftRecipients} JOIN ${users} ON ${users.personId} = ${giftRecipients.personId}
              WHERE ${giftRecipients.giftId} = ${gifts.id} AND ${users.id} = ${gifts.createdBy}))`;

export function parseRecipientIds(json: string | null | undefined): number[] {
  if (!json) return [];
  const ids = JSON.parse(json) as unknown;
  return Array.isArray(ids) ? ids.filter((x): x is number => typeof x === "number").sort((a, b) => a - b) : [];
}

/** SQL condition: `personId` is one of the gift's recipients. */
export function hasRecipient(personId: number): SQL {
  return sql`EXISTS (SELECT 1 FROM ${giftRecipients} WHERE ${giftRecipients.giftId} = ${gifts.id} AND ${giftRecipients.personId} = ${personId})`;
}

/** SQL condition: any of `personIds` is one of the gift's recipients. */
export function hasAnyRecipient(personIds: number[]): SQL {
  if (personIds.length === 0) return sql`0`;
  return sql`EXISTS (SELECT 1 FROM ${giftRecipients} WHERE ${giftRecipients.giftId} = ${gifts.id} AND ${inArray(giftRecipients.personId, personIds)})`;
}

/**
 * Gifts matching `where` (with their recipients), minus any hidden from `viewer` by the surprise
 * rule. This is the one place the surprise rule is applied to gift reads.
 */
export async function loadVisibleGifts(
  db: Db,
  viewer: ApiUser,
  today: string,
  where?: SQL,
): Promise<GiftWithSeason[]> {
  const rows = await db
    .select({
      gift: gifts,
      season: seasons,
      recipientIds: recipientIdsJson,
      creatorPersonId: creatorPersonIdSql,
      wishOwnerUserId: wishOwnerSql,
      wishTitle: wishTitleSql,
      copyOfOwnerUserId: copyOfOwnerSql,
    })
    .from(gifts)
    .leftJoin(seasons, eq(seasons.id, gifts.seasonId))
    .where(where)
    .all();
  const out: GiftWithSeason[] = [];
  for (const r of rows) {
    const gift: GiftWithRecipients = {
      ...r.gift,
      recipientIds: parseRecipientIds(r.recipientIds),
      creatorPersonId: r.creatorPersonId ?? null,
      wishOwnerUserId: r.wishOwnerUserId ?? null,
      wishTitle: r.wishTitle ?? null,
      copyOfOwnerUserId: r.copyOfOwnerUserId ?? null,
    };
    if (!isGiftHidden(gift, r.season, viewer.personId, today)) out.push({ gift, season: r.season });
  }
  return out;
}

/** One gift by id, or a 404 if it doesn't exist or is hidden from `viewer`. */
export async function getVisibleGift(db: Db, viewer: ApiUser, today: string, id: number): Promise<GiftWithSeason> {
  const [row] = await loadVisibleGifts(db, viewer, today, eq(gifts.id, id));
  if (!row) notFound("Gift not found");
  return row;
}

/**
 * The viewer's own wishlist, from the wishes table only: the owner-controlled side of each wish.
 * Newest first (created_at, then id; both fixed at creation). Membership depends only on the owner's
 * own state (see rules.ts isWishLive), never on the gift the spouse plans with.
 */
export async function loadOwnWishlist(db: Db, viewer: ApiUser, today: string, id?: number): Promise<WishRow[]> {
  const conds: SQL[] = [eq(wishes.ownerUserId, viewer.id), isNull(wishes.withdrawnAt)];
  if (id !== undefined) conds.push(eq(wishes.id, id));
  const rows = await db
    .select({ wish: wishes, season: seasons })
    .from(wishes)
    .leftJoin(seasons, eq(seasons.id, wishes.seasonId))
    .where(and(...conds))
    .orderBy(desc(wishes.createdAt), desc(wishes.id))
    .all();
  return rows.filter((r) => isWishLive(r.wish, r.season, today)).map((r) => r.wish);
}

/** One of the viewer's own wishes, or a 404 (same message whatever the reason). */
export async function getOwnWish(db: Db, viewer: ApiUser, today: string, id: number): Promise<WishRow> {
  const [row] = await loadOwnWishlist(db, viewer, today, id);
  if (!row) notFound("Wish not found");
  return row;
}

/**
 * SQL condition: the gift is one of `userId`'s own wishes, or (phase 5) someone's private copy of
 * one. Both are fixed at creation (a wish's id is its gift's id at creation and outlives the gift);
 * used by /stores.
 */
export function isOwnWishSql(userId: number): SQL {
  return sql`EXISTS (SELECT 1 FROM ${wishes} WHERE (${wishes.giftId} = ${gifts.id} OR ${wishes.id} = ${gifts.copyOfWishId}) AND ${wishes.ownerUserId} = ${userId})`;
}

/**
 * Gift ids (out of `giftIds`) that are hidden from `viewer` as the gifts are now. Gifts that no
 * longer exist aren't included.
 */
export async function hiddenGiftIds(db: Db, viewer: ApiUser, today: string, giftIds: number[]): Promise<Set<number>> {
  const hidden = new Set<number>();
  if (viewer.personId == null) return hidden;
  for (let i = 0; i < giftIds.length; i += CHUNK) {
    const rows = await db
      .select({ id: gifts.id, isFamily: gifts.isFamily, season: seasons, recipientIds: recipientIdsJson })
      .from(gifts)
      .leftJoin(seasons, eq(seasons.id, gifts.seasonId))
      .where(and(inArray(gifts.id, giftIds.slice(i, i + CHUNK)), hasRecipient(viewer.personId)))
      .all();
    for (const g of rows) {
      if (isGiftHidden({ isFamily: g.isFamily, recipientIds: parseRecipientIds(g.recipientIds) }, g.season, viewer.personId, today)) {
        hidden.add(g.id);
      }
    }
  }
  return hidden;
}

export async function loadGiverIds(db: Db, giftIds: number[]): Promise<Map<number, number[]>> {
  const map = new Map<number, number[]>();
  for (let i = 0; i < giftIds.length; i += CHUNK) {
    const chunk = giftIds.slice(i, i + CHUNK);
    const rows = await db.select().from(giftGivers).where(inArray(giftGivers.giftId, chunk)).all();
    for (const r of rows) {
      const list = map.get(r.giftId) ?? [];
      list.push(r.personId);
      map.set(r.giftId, list);
    }
  }
  return map;
}

export async function loadRecipientIds(db: Db, giftId: number): Promise<number[]> {
  const rows = await db.select({ personId: giftRecipients.personId }).from(giftRecipients).where(eq(giftRecipients.giftId, giftId)).all();
  return rows.map((r) => r.personId).sort((a, b) => a - b);
}
