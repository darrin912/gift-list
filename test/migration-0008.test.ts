// Migration 0008 (phase 5): adds gifts.covered_by_gift_id / copy_of_wish_id and backfills wishes for
// ideas users added for exactly themselves, but only when nobody else has touched them.
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const db = env.MIGRATION_DB_8;

async function all<T>(sql: string): Promise<T[]> {
  return (await db.prepare(sql).all<T>()).results;
}

describe("migration 0008 (wishes = ideas for yourself)", () => {
  it("backfills only untouched self-ideas and keeps every other row", async () => {
    const migrations = env.TEST_MIGRATIONS;
    const idx = migrations.findIndex((m) => m.name.startsWith("0008"));
    expect(idx).toBe(7);
    await applyD1Migrations(db, migrations.slice(0, idx));

    const gift = (id: number, title: string, status: string, createdBy: number | null, updatedBy: number | null, extra = "0, NULL") =>
      `(${id}, '${title}', '${status}', ${createdBy}, ${updatedBy}, '2026-10-0${id}T00:00:00.000Z', '2026-11-0${id}T00:00:00.000Z', ${extra})`;
    await db.batch([
      db.prepare("INSERT INTO people (id, name, kind) VALUES (10, 'Pat', 'parent'), (11, 'Sam', 'parent'), (12, 'Kid', 'kid')"),
      db.prepare(
        `INSERT INTO users (id, email, display_name, password_hash, password_salt, person_id) VALUES
           (1, 'pat@example.com', 'Pat', 'h', 's', 10), (2, 'sam@example.com', 'Sam', 'h', 's', 11)`,
      ),
      db.prepare("INSERT INTO seasons (id, kind, name, date) VALUES (3, 'christmas', 'Xmas', '2099-12-25')"),
      db.prepare(
        `INSERT INTO gifts (id, title, status, created_by, updated_by, created_at, updated_at, is_family, season_id) VALUES
           ${[
             gift(1, "Backfill me", "idea", 1, 1),
             gift(2, "Backfill in season", "idea", 2, 2, "0, 3"),
             gift(3, "Touched by spouse", "idea", 1, 2),
             gift(4, "Bought by self", "ordered", 1, 1),
             gift(5, "Already a wish", "idea", 1, 1),
             gift(6, "Family", "idea", 1, 1, "1, NULL"),
             gift(7, "Shared", "idea", 1, 1),
             gift(8, "For the kid", "idea", 1, 1),
             gift(9, "No creator", "idea", null, null),
           ].join(",\n")}`,
      ),
      db.prepare("UPDATE gifts SET wished = 1, description = 'd', est_price_cents = 1500, priority = 1 WHERE id IN (1, 5)"),
      db.prepare("INSERT INTO gift_recipients (gift_id, person_id) VALUES (1, 10), (2, 11), (3, 10), (4, 10), (5, 10), (7, 10), (7, 12), (8, 12), (9, 10)"),
      db.prepare(
        `INSERT INTO wishes (id, gift_id, owner_user_id, title, created_at, updated_at)
         VALUES (5, 5, 1, 'Already a wish', '2026-10-05T00:00:00.000Z', '2026-10-05T00:00:00.000Z')`,
      ),
    ]);
    const tables = (await all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'")).map((t) => t.name);
    const counts = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await all<{ n: number }>(`SELECT count(*) AS n FROM ${t}`))[0]!.n])));
    const countsBefore = await counts();
    const giftsBefore = await all<Record<string, unknown>>("SELECT * FROM gifts ORDER BY id");

    await applyD1Migrations(db, migrations.slice(0, idx + 1));

    const countsAfter = await counts();
    expect(countsAfter).toEqual({ ...countsBefore, wishes: countsBefore.wishes + 2 });
    const giftsAfter = await all<Record<string, unknown>>("SELECT * FROM gifts ORDER BY id");
    expect(giftsAfter).toEqual(
      giftsBefore.map((g) => ({ ...g, wished: [1, 2].includes(g.id as number) ? 1 : g.wished, covered_by_gift_id: null, copy_of_wish_id: null })),
    );
    expect(await all("SELECT * FROM wishes WHERE id IN (1, 2) ORDER BY id")).toEqual([
      {
        id: 1, gift_id: 1, owner_user_id: 1, title: "Backfill me", description: "d", url: "", image_url: "", category: "main",
        priority: 1, est_price_cents: 1500, season_id: null, withdrawn_at: null,
        created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-10-01T00:00:00.000Z",
      },
      {
        id: 2, gift_id: 2, owner_user_id: 2, title: "Backfill in season", description: "", url: "", image_url: "", category: "main",
        priority: 2, est_price_cents: null, season_id: 3, withdrawn_at: null,
        created_at: "2026-10-02T00:00:00.000Z", updated_at: "2026-10-02T00:00:00.000Z",
      },
    ]);
    expect(await all("SELECT id FROM wishes ORDER BY id")).toEqual([{ id: 1 }, { id: 2 }, { id: 5 }]);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);

    // covered_by_gift_id is ON DELETE SET NULL.
    await db.prepare("UPDATE gifts SET covered_by_gift_id = 8 WHERE id = 3").run();
    await db.prepare("DELETE FROM gifts WHERE id = 8").run();
    expect(await all("SELECT covered_by_gift_id FROM gifts WHERE id = 3")).toEqual([{ covered_by_gift_id: null }]);
    await expect(db.prepare("UPDATE gifts SET covered_by_gift_id = 999 WHERE id = 3").run()).rejects.toThrow(/FOREIGN KEY/);
    const idxs = (await all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")).map((r) => r.name);
    expect(idxs).toContain("gifts_covered_by_idx");
  });
});
