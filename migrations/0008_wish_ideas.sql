-- Migration number: 0008 	 Phase 5: Wishes = ideas for yourself.
-- Keep in sync with src/db/schema.ts.
--
-- gifts.covered_by_gift_id: set on someone else's wish when the viewer made a private copy of it
-- (POST /gifts/:id/private-copy). The copy is what they plan with; the original is reset to an
-- idea and hidden from their lists. Deleting the copy clears it (ON DELETE SET NULL; the app also
-- clears it explicitly). Never shown to, and never affects anything seen by, the wish's owner.
ALTER TABLE gifts ADD COLUMN covered_by_gift_id INTEGER REFERENCES gifts(id) ON DELETE SET NULL;
CREATE INDEX gifts_covered_by_idx ON gifts(covered_by_gift_id);

-- gifts.copy_of_wish_id (internal, never in the API): on a private copy, the id of the wish it was
-- copied from (= the original gift's id). Not a foreign key, so it outlives a deleted original. It
-- keeps copies out of the wish owner's GET /stores, like their own wishes.
ALTER TABLE gifts ADD COLUMN copy_of_wish_id INTEGER;

-- Ideas a user added for exactly themselves (not a family gift) before phase 5 are now wishes.
-- Conservative: only when the creator was also the last to change the gift and it's still an idea.
-- Anything else stays hidden from its owner, since its current fields may hold someone else's
-- private changes. updated_at = created_at, as in 0007.
UPDATE gifts SET wished = 1
WHERE id IN (
  SELECT g.id FROM gifts g
  WHERE g.is_family = 0
    AND g.status = 'idea'
    AND g.created_by IS NOT NULL
    AND g.updated_by = g.created_by
    AND (SELECT count(*) FROM gift_recipients gr WHERE gr.gift_id = g.id) = 1
    AND EXISTS (
      SELECT 1 FROM gift_recipients gr JOIN users u ON u.person_id = gr.person_id
      WHERE gr.gift_id = g.id AND u.id = g.created_by
    )
    AND NOT EXISTS (SELECT 1 FROM wishes w WHERE w.gift_id = g.id OR w.id = g.id)
);

INSERT INTO wishes (id, gift_id, owner_user_id, title, description, url, image_url, category, priority,
                    est_price_cents, season_id, created_at, updated_at)
SELECT g.id, g.id, g.created_by, g.title, g.description, g.url, g.image_url, g.category, g.priority,
       g.est_price_cents, g.season_id, g.created_at, g.created_at
FROM gifts g
WHERE g.is_family = 0
  AND g.status = 'idea'
  AND g.created_by IS NOT NULL
  AND g.updated_by = g.created_by
  AND (SELECT count(*) FROM gift_recipients gr WHERE gr.gift_id = g.id) = 1
  AND EXISTS (
    SELECT 1 FROM gift_recipients gr JOIN users u ON u.person_id = gr.person_id
    WHERE gr.gift_id = g.id AND u.id = g.created_by
  )
  AND NOT EXISTS (SELECT 1 FROM wishes w WHERE w.gift_id = g.id OR w.id = g.id);
