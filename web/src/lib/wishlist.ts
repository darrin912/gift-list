// Phase 4: My wishlist helpers. Names always come from data (GET /users display names),
// never from hard-coded people.
import type { Gift, UserSummary, WishInput, WishItem } from "../api";
import { centsToInput, isHttpUrl, parseDollars } from "./format";

/** "Darrin" → "Darrin's". */
export function possessive(name: string): string {
  return `${name}’s`;
}

/** A user's display name from GET /users, or null if unknown or blank. */
export function userName(userId: number | null | undefined, users: readonly UserSummary[]): string | null {
  if (userId == null) return null;
  return users.find((u) => u.id === userId)?.displayName?.trim() || null;
}

/** The display name of whoever's wishlist this gift came from, or null when it isn't a wishlist item. */
export function wishOwnerName(gift: Pick<Gift, "isWishlistItem" | "createdBy">, users: readonly UserSummary[]): string | null {
  if (!gift.isWishlistItem) return null;
  return userName(gift.createdBy, users);
}

/** Phase 5: "🎁 Robin wished for this" (the emoji is added by the badge). */
export function wishBadgeText(ownerName: string | null): string {
  return `${ownerName ?? "Your partner"} wished for this`;
}

/** Phase 5: "📋 Copy of Robin's wish" on a private copy (the emoji is added by the badge). */
export function copyBadgeText(ownerName: string | null): string {
  return ownerName ? `Copy of ${possessive(ownerName)} wish` : "Copy of your partner’s wish";
}

/** Phase 5: the edit note on someone else's wish. */
export function originalTitleNote(ownerName: string | null, originalTitle: string): string {
  return `${ownerName ?? "Your partner"} still sees their original: “${originalTitle}”. Your changes are private.`;
}

/** Phase 5: the gift form's wish-mode banner (and Ideas quick-add for yourself). */
export function wishModeBanner(others: string | null): string {
  return `This goes on your wishlist. ${others ?? "Your partner"} can see it. You won't see whether it's bought until after the holiday.`;
}

/** The other signed-in users' names ("Stephanie", "Stephanie & Sam"), or null if there are none yet. */
export function otherUsersLabel(users: readonly UserSummary[], meId: number | undefined): string | null {
  const names = users.filter((u) => u.id !== meId).map((u) => u.displayName.trim()).filter(Boolean);
  if (!names.length) return null;
  if (names.length <= 2) return names.join(" & ");
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

export function removeConfirmText(others: string | null): string {
  return `${others ?? "Your family"} will see that you no longer want this.`;
}

export function emptyWishlistText(others: string | null): string {
  const who = others ?? "Your family";
  return `Add things you'd love. ${who} ${who.includes("&") ? "see" : "sees"} them. You won't see if they were bought until after the holiday.`;
}

/** Creating a gift for yourself alone: the form switches to wish mode (phase 5). */
export function isForSelfOnly(f: { isFamily: boolean; recipientIds: readonly number[] }, myPersonId: number | null | undefined): boolean {
  return myPersonId != null && !f.isFamily && f.recipientIds.length === 1 && f.recipientIds[0] === myPersonId;
}

/** Today in UTC (the server's surprise rule uses the UTC date). */
export function todayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export interface WishForm {
  title: string;
  url: string;
  imageUrl: string;
  est: string;
  /** Only used to merge link previews; not part of a wish. */
  store: string;
  description: string;
  priority: 1 | 2 | 3;
  category: WishItem["category"];
}

export function wishFormFrom(w?: WishItem): WishForm {
  return {
    title: w?.title ?? "",
    url: w?.url ?? "",
    imageUrl: w?.imageUrl ?? "",
    est: centsToInput(w?.estPriceCents),
    store: "",
    description: w?.description ?? "",
    priority: w?.priority ?? 2,
    category: w?.category ?? "main",
  };
}

/** Validates a wish form; returns the request body or an error message for the person. */
export function wishInputFrom(f: WishForm): { input: WishInput & { title: string } } | { error: string } {
  const title = f.title.trim();
  if (!title) return { error: "What would you love?" };
  const est = parseDollars(f.est);
  if (Number.isNaN(est)) return { error: "Enter the price in dollars, like 24.99." };
  for (const [label, v] of [
    ["Link", f.url],
    ["Image URL", f.imageUrl],
  ] as const) {
    if (v.trim() && !isHttpUrl(v.trim())) return { error: `${label} must start with http:// or https://.` };
  }
  return {
    input: {
      title,
      url: f.url.trim(),
      imageUrl: f.imageUrl.trim(),
      description: f.description,
      priority: f.priority,
      category: f.category,
      estPriceCents: est,
    },
  };
}

/** Only the fields that changed, so an edit doesn't resend everything. */
export function wishChanges(before: WishItem, input: WishInput): WishInput {
  const out: WishInput = {};
  for (const k of Object.keys(input) as (keyof WishInput)[]) {
    if (input[k] !== before[k]) (out as Record<string, unknown>)[k] = input[k];
  }
  return out;
}

/** "shop.example.com" for showing a link compactly. */
export function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
