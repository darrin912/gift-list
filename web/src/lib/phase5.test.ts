import { describe, expect, it } from "vitest";
import { giftQueryString, type UserSummary } from "../api";
import { copyBadgeText, originalTitleNote, otherUsersLabel, userName, wishBadgeText, wishModeBanner } from "./wishlist";

const users: UserSummary[] = [
  { id: 1, displayName: "Alex", personId: 10 },
  { id: 2, displayName: " Robin ", personId: 11 },
  { id: 3, displayName: "  ", personId: 12 },
];

describe("phase 5 wording (names from GET /users, never hard-coded)", () => {
  it("tags wishes and private copies", () => {
    expect(wishBadgeText(userName(2, users))).toBe("Robin wished for this");
    expect(wishBadgeText(userName(3, users))).toBe("Your partner wished for this");
    expect(copyBadgeText(userName(2, users))).toBe("Copy of Robin’s wish");
    expect(copyBadgeText(userName(99, users))).toBe("Copy of your partner’s wish");
    expect(userName(null, users)).toBeNull();
  });

  it("explains what the wish's owner still sees", () => {
    expect(originalTitleNote("Robin", "Boots")).toBe("Robin still sees their original: “Boots”. Your changes are private.");
    expect(originalTitleNote(null, "Boots")).toMatch(/^Your partner still sees/);
  });

  it("shows the wish-mode banner with the other users' names", () => {
    expect(wishModeBanner(otherUsersLabel(users, 1))).toBe("This goes on your wishlist. Robin can see it. You won't see whether it's bought until after the holiday.");
    expect(wishModeBanner(null)).toBe("This goes on your wishlist. Your partner can see it. You won't see whether it's bought until after the holiday.");
  });

  it("asks for covered wishes only when told to", () => {
    expect(giftQueryString({ seasonId: "none" })).toBe("?seasonId=none");
    expect(giftQueryString({ seasonId: "none", includeCovered: true })).toBe("?seasonId=none&includeCovered=1");
  });
});
