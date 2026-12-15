import type { GiftCategory, PersonRow, SeasonRow, WishRow } from "../db/schema";
import type { GiftWithRecipients } from "./gift-access";
import { isWishlistItem } from "./rules";

export type ApiPerson = PersonRow;
export type ApiSeason = SeasonRow;
export type ApiGift = Omit<
  GiftWithRecipients,
  "creatorPersonId" | "wishOwnerUserId" | "wishTitle" | "coveredByGiftId" | "copyOfWishId" | "copyOfOwnerUserId"
> & {
  giverIds: number[];
  isWishlistItem: boolean;
  /** Phase 5, non-owners only: the title in the owner's frozen wish (null: not a wish). */
  wishOriginalTitle?: string | null;
  /** Phase 5, non-owners only: the viewer's private copy of this wish. */
  coveredByGiftId?: number | null;
  /** Phase 5, non-owners only: on a private copy, the wish it copies and whose wish that is. */
  copyOf?: { wishId: number; ownerUserId: number } | null;
};

/** What the owner sees of their own wishlist item. Only these fields, ever (docs/API.md Phase 4). */
export interface WishItem {
  id: number;
  title: string;
  description: string;
  url: string;
  imageUrl: string;
  category: GiftCategory;
  priority: number;
  estPriceCents: number | null;
  seasonId: number | null;
  createdAt: string;
  updatedAt: string;
}

// Drizzle already maps columns to the API's camelCase names; these are explicit so
// the wire shape is obvious and doesn't silently change with the schema.

export function toPerson(p: PersonRow): ApiPerson {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    color: p.color,
    emoji: p.emoji,
    birthday: p.birthday,
    sizes: p.sizes ?? {},
    likes: p.likes,
    dislikes: p.dislikes,
    notes: p.notes,
    sortOrder: p.sortOrder,
    archived: p.archived,
    giverOnly: p.giverOnly,
  };
}

export function toSeason(s: SeasonRow): ApiSeason {
  return {
    id: s.id,
    kind: s.kind,
    name: s.name,
    date: s.date,
    overallBudgetCents: s.overallBudgetCents,
    isActive: s.isActive,
    archived: s.archived,
    honoreeId: s.honoreeId ?? null,
    familyBudgetCents: s.familyBudgetCents ?? 0,
  };
}

/**
 * A gift as `viewerUserId` sees it. The phase 5 fields (wishOriginalTitle, coveredByGiftId, copyOf)
 * are left out entirely for the wish's owner, on the wish and on any private copy of it. Ownership
 * is fixed at creation, so whether they appear never depends on anything someone else does.
 */
export function toGift(g: GiftWithRecipients, giverIds: number[], viewerUserId: number): ApiGift {
  const out: ApiGift = {
    id: g.id,
    seasonId: g.seasonId,
    recipientIds: g.isFamily ? [] : [...g.recipientIds].sort((a, b) => a - b),
    isFamily: g.isFamily,
    title: g.title,
    description: g.description,
    url: g.url,
    imageUrl: g.imageUrl,
    category: g.category,
    status: g.status,
    wished: g.wished,
    priority: g.priority,
    estPriceCents: g.estPriceCents,
    actualPriceCents: g.actualPriceCents,
    store: g.store,
    orderNumber: g.orderNumber,
    trackingUrl: g.trackingUrl,
    returnBy: g.returnBy,
    watchPrice: g.watchPrice,
    lastSeenPriceCents: g.lastSeenPriceCents,
    lowestSeenPriceCents: g.lowestSeenPriceCents,
    lastCheckedAt: g.lastCheckedAt,
    priceDroppedAt: g.priceDroppedAt,
    isWishlistItem: isWishlistItem(g),
    withdrawnAt: g.withdrawnAt ?? null,
    giverIds: [...giverIds].sort((a, b) => a - b),
    createdBy: g.createdBy,
    updatedBy: g.updatedBy,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  };
  if (g.wishOwnerUserId !== viewerUserId && g.copyOfOwnerUserId !== viewerUserId) {
    out.wishOriginalTitle = g.wishOwnerUserId != null ? g.wishTitle : null;
    out.coveredByGiftId = g.coveredByGiftId ?? null;
    out.copyOf = g.copyOfWishId != null && g.copyOfOwnerUserId != null ? { wishId: g.copyOfWishId, ownerUserId: g.copyOfOwnerUserId } : null;
  }
  return out;
}

/** The owner's view of their wish: only the wishes row (never the live gift). */
export function toWishItem(w: WishRow): WishItem {
  return {
    id: w.id,
    title: w.title,
    description: w.description,
    url: w.url,
    imageUrl: w.imageUrl,
    category: w.category,
    priority: w.priority,
    estPriceCents: w.estPriceCents,
    seasonId: w.seasonId,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}
