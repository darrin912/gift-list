import { useCallback, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Gift, type WishInput, type WishItem } from "../api";
import { CATEGORY_LABEL, effectivePriceCents, formatCents, recipientsOf } from "../lib/format";
import { groupByRecipient } from "../lib/lists";
import { qk, useGifts, useInvalidateGifts, useMe, usePeople, usePeopleMap, useUpdateGift, useUsers, useWishlist } from "../lib/queries";
import { useSeason } from "../lib/season";
import { otherUsersLabel, wishModeBanner } from "../lib/wishlist";
import { EmptyState, ErrorNote, Loading, PersonBadge, UndoBar, type UndoState } from "../components/ui";
import { IconArrowRight, IconPencil, IconPlus, IconStar } from "../components/Icons";
import { WishlistBadges } from "../components/GiftCard";
import { ListHeader } from "./ListsPage";
import { EditWish } from "./WishlistPage";
import { isShared, recipientLabel } from "../lib/recipients";

export default function IdeasPage() {
  const { seasons, season: selected } = useSeason();
  const target = seasons.find((s) => s.isActive && !s.archived) ?? selected;
  const ideas = useGifts({ seasonId: "none" });
  // Phase 5: your own wishes, from your frozen wishlist (never from the gifts others plan with).
  const wishes = useWishlist();
  const me = useMe();
  const users = useUsers();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<WishItem | null>(null);
  const others = otherUsersLabel(users.data ?? [], me.data?.id);
  const people = usePeople();
  const map = usePeopleMap();
  const update = useUpdateGift();
  const invalidate = useInvalidateGifts();
  const [undo, setUndo] = useState<UndoState | null>(null);
  const clearUndo = useCallback(() => setUndo(null), []);

  const recipients = recipientsOf(people.data ?? []);
  const [title, setTitle] = useState("");
  /** A person id, "family", or "" (not chosen). Several people → use the full form. */
  const [forValue, setForValue] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);

  // An idea for yourself is a wish: it goes on your wishlist (POST /wishlist).
  const forSelf = me.data?.personId != null && forValue === String(me.data.personId);
  const add = useMutation({
    mutationFn: async () => {
      if (forSelf) {
        await api.wishlist.create({ title: title.trim() });
        return;
      }
      await api.gifts.create({
        title: title.trim(),
        recipientIds: forValue === "family" ? [] : [Number(forValue)],
        isFamily: forValue === "family",
        seasonId: null,
        status: "idea",
      });
    },
    onSuccess: () => {
      setTitle("");
      invalidate();
    },
  });
  const refreshWishes = () => qc.invalidateQueries({ queryKey: qk.wishlist });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setErr("What's the idea?");
    if (!forValue) return setErr("Choose who it's for.");
    setErr(null);
    add.mutate();
  }

  const list = (ideas.data ?? []).filter((g) => g.seasonId === null);
  const myWishes = wishes.data ?? [];
  const groups = groupByRecipient(list, (people.data ?? []).map((p) => p.id));

  const move = (g: Gift) => {
    if (!target) return;
    update.mutate({ id: g.id, input: { seasonId: target.id } });
    setUndo({ message: `Moved “${g.title}” to ${target.name}`, undo: () => update.mutate({ id: g.id, input: { seasonId: null } }) });
  };

  return (
    <>
      <ListHeader title="Ideas inbox" sub="Jot ideas down any time of year. Move them into a season when it's time." />

      <form onSubmit={submit} className="card mb-6 space-y-3 p-4" noValidate>
        <div>
          <label htmlFor="idea-title" className="label">New idea</label>
          <input id="idea-title" className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Telescope, pottery class…" autoComplete="off" />
        </div>
        <div className="flex gap-2">
          <label className="min-w-0 flex-1">
            <span className="sr-only">For</span>
            <select className="field" value={forValue} onChange={(e) => setForValue(e.target.value)}>
              <option value="">For…</option>
              <option value="family">🏠 Whole family</option>
              {recipients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.emoji ? `${p.emoji} ` : ""}
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn-primary shrink-0" disabled={add.isPending}>
            <IconPlus size={20} /> Add
          </button>
        </div>
        {forSelf && (
          <p className="rounded-xl bg-gold-soft px-3 py-2 text-[14px] leading-snug text-ink" role="note">
            <span aria-hidden="true">🎁 </span>
            {wishModeBanner(others)}
          </p>
        )}
        {err && <p className="text-[14px] font-medium text-berry">{err}</p>}
        <ErrorNote error={add.error} />
        <p className="text-[13px] text-muted">
          For several people?{" "}
          <Link to="/gifts/new?inbox=1" className="font-semibold text-pine underline underline-offset-4">Use the full form</Link>
        </p>
      </form>

      {myWishes.length > 0 && (
        <section aria-label="Your wishes" className="mb-5">
          <h2 className="mb-2 flex items-center gap-2 text-[17px] font-bold">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-berry-soft text-[15px]" aria-hidden="true">✨</span>
            Your wishes
            <span className="tnum text-[14px] font-semibold text-muted">{myWishes.length}</span>
          </h2>
          <ul className="card divide-y divide-line overflow-hidden">
            {myWishes.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  onClick={() => setEditing(w)}
                  className="flex w-full min-w-0 items-center gap-2 py-2 pl-4 pr-3 text-left hover:bg-surface-2"
                  aria-label={`Edit ${w.title}`}
                >
                  <span className="min-w-0 flex-1 py-1">
                    <span className="mb-0.5 flex">
                      <span className="inline-flex max-w-full items-center whitespace-nowrap rounded-full bg-berry-soft px-2 py-0.5 text-[12px] font-bold text-berry">
                        <span aria-hidden="true">✨&nbsp;</span>You wished for this
                      </span>
                    </span>
                    <span className="block truncate font-semibold">{w.title}</span>
                    <span className="tnum block truncate text-[14px] text-muted">
                      {[w.category !== "main" ? CATEGORY_LABEL[w.category] : null, w.estPriceCents != null ? `about ${formatCents(w.estPriceCents)}` : null].filter(Boolean).join(" · ") ||
                        "No details yet"}
                    </span>
                  </span>
                  <IconPencil size={18} className="shrink-0 text-pine" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {ideas.isLoading ? (
        <Loading />
      ) : ideas.error ? (
        <ErrorNote error={ideas.error} />
      ) : list.length === 0 && myWishes.length > 0 ? null : list.length === 0 ? (
        <EmptyState title="The inbox is empty" body="When someone mentions something they'd love, add it here so it isn't forgotten by December." />
      ) : (
        <div className="space-y-5">
          {groups.map(({ recipientId: rid, gifts }) => {
            const family = rid === "family";
            const person = family ? undefined : map.get(rid);
            const heading = family ? "Family" : (person?.name ?? "Someone");
            return (
              <section key={rid} aria-label={heading}>
                <h2 className="mb-2 flex items-center gap-2 text-[17px] font-bold">
                  {family ? (
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gold-soft text-[15px]" aria-hidden="true">🏠</span>
                  ) : (
                    <PersonBadge person={person} size={28} />
                  )}
                  {heading}
                  <span className="tnum text-[14px] font-semibold text-muted">{gifts.length}</span>
                </h2>
                <ul className="card divide-y divide-line overflow-hidden">
                  {gifts.map((g) => {
                    const price = effectivePriceCents(g);
                    return (
                      <li key={g.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 pl-4 pr-2">
                        <Link to={`/gifts/${g.id}`} className="min-w-0 flex-1 basis-40 py-1">
                          {(g.isWishlistItem || g.copyOf) && <WishlistBadges gift={g} className="mb-0.5" />}
                          <span className="block truncate font-semibold">
                            {g.wished && !g.isWishlistItem && <IconStar filled size={14} className="-mt-0.5 mr-1 inline text-gold" aria-label="Wished for" />}
                            {g.title}
                          </span>
                          <span className="tnum block truncate text-[14px] text-muted">
                            {[isShared(g) ? `for ${recipientLabel(g, map)}` : null, price ? formatCents(price) : null, g.store].filter(Boolean).join(" · ") || "No details yet"}
                          </span>
                        </Link>
                        {target && (
                          <button
                            type="button"
                            onClick={() => move(g)}
                            className="ml-auto inline-flex min-h-[44px] max-w-full shrink-0 items-center gap-1.5 rounded-full bg-pine-soft px-3.5 text-[14px] font-semibold text-pine transition-transform active:scale-95"
                            aria-label={`Move ${g.title} to ${target.name}`}
                          >
                            <span className="truncate">Move to {target.name}</span>
                            <IconArrowRight size={16} className="shrink-0" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      <ErrorNote error={update.error} />
      {editing && (
        <EditWish
          wish={editing}
          others={others}
          onClose={() => setEditing(null)}
          onSaved={(before, changes) => {
            setEditing(null);
            refreshWishes();
            const back = Object.fromEntries(Object.keys(changes).map((k) => [k, before[k as keyof WishItem]])) as WishInput;
            setUndo({ message: `Saved “${changes.title ?? before.title}”`, undo: () => void api.wishlist.update(before.id, back).then(refreshWishes) });
          }}
          onRemoved={() => {
            setEditing(null);
            refreshWishes();
          }}
        />
      )}
      <UndoBar state={undo} onDone={clearUndo} />
    </>
  );
}
