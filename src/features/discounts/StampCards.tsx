import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Check, Plus } from "lucide-react";
import { useApp } from "../../app/context";
import { guestUrl } from "../../lib/qr";
import { Button } from "../../components/ui/button";
import { menuType, rupiah, typeLabel } from "../../domain/calculate";
import { rewardText, stampRuleText, type StampCard } from "../../domain/stamps";
import type { MenuType } from "../../domain/types";
import { supabase } from "../../lib/supabase";

// Figma Manager 8 "Stamp cards": the saved list, and one form that sets a card up once (how a stamp is earned, how many fill a
// card, the reward) and puts it live at the till. Online only: the server holds the rules and writes the reward into the
// cashier's discount list.
const today = () => new Date().toISOString().slice(0, 10);
const blank = (): StampCard => ({
  id: "",
  name: "",
  earn: "unit",
  step: 25000,
  needed: 8,
  validFrom: today(),
  validTo: null,
  scope: "category",
  category: "beverage",
  itemIds: [],
  minSpend: 0,
  onePerBill: true,
  needsApproval: false,
  rewardLabel: "",
  rewardKind: "amount",
  rewardValue: 30000,
  active: true,
});
const day = (d: string | null) =>
  d
    ? new Date(`${d}T12:00:00Z`).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })
    : "tanpa akhir";

export function StampCards() {
  const { menu, act, busy, setError, setNotice, user } = useApp();
  const [cards, setCards] = useState<StampCard[]>();
  const [editing, setEditing] = useState<StampCard>();
  const [online, setOnline] = useState(navigator.onLine);
  const load = useCallback(async () => {
    if (!supabase) return setError("Kartu stamp butuh server");
    const { data, error } = await supabase.rpc("list_stamp_cards");
    if (error) setError("Daftar kartu stamp belum bisa dimuat. Coba lagi.");
    else setCards(data as StampCard[]);
  }, [setError]);
  useEffect(() => {
    void load();
    const on = () => setOnline(true),
      off = () => setOnline(false);
    addEventListener("online", on);
    addEventListener("offline", off);
    return () => (removeEventListener("online", on), removeEventListener("offline", off));
  }, [load]);
  async function save(c: StampCard) {
    const done = await act(async () => {
      const { error } = await supabase!.rpc("save_stamp_card", { card: { ...c, id: c.id || undefined } });
      if (error) throw new Error("Kartu stamp belum tersimpan. Periksa isian lalu coba lagi.");
      await load();
      return true;
    }, `${c.name} tersimpan. Langsung aktif di kasir.`);
    if (done) setEditing(undefined);
  }
  if (editing)
    return (
      <StampForm
        start={editing}
        online={online}
        busy={busy}
        menu={menu}
        onCancel={() => setEditing(undefined)}
        onSave={save}
      />
    );
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="crumb-text small muted">Diskon</p>
          <h1>Kartu stamp</h1>
        </div>
        <Button className="btn-accent" disabled={!online} onClick={() => setEditing(blank())}>
          <Plus size={18} /> Kartu stamp baru
        </Button>
      </div>
      <p className="small muted">
        Link halaman tamu:{" "}
        <button
          type="button"
          className="link-button"
          onClick={() =>
            navigator.clipboard.writeText(guestUrl(user.restaurantId)).then(() => setNotice("Link disalin"))
          }
        >
          salin link
        </button>{" "}
        (bagikan di menu atau Instagram; struk sudah membawanya).
      </p>
      {!online && <p className="muted small">Kartu stamp hanya bisa diatur saat ada internet.</p>}
      <div className="stamp-table">
        <table>
          <thead>
            <tr>
              <th>Nama</th>
              <th>Stamp</th>
              <th>Hadiah</th>
              <th>Aturan</th>
              <th>Berlaku</th>
              <th>Status</th>
              <th>Anggota</th>
            </tr>
          </thead>
          <tbody>
            {cards?.map((c) => (
              <tr
                key={c.id}
                onClick={() => online && setEditing(c)}
                tabIndex={0}
                onKeyDown={(e) => e.key === "Enter" && online && setEditing(c)}
              >
                <td>
                  <strong>{c.name}</strong>
                  <small>{c.needed} stamp</small>
                </td>
                <td>{c.earn === "amount" ? `Tiap ${rupiah(c.step)}` : "Tiap item"}</td>
                <td>{rewardText(c)}</td>
                <td>{stampRuleText(c)}</td>
                <td>
                  {day(c.validFrom)} – {day(c.validTo)}
                </td>
                <td>
                  <span className={`status-chip ${c.active ? "good" : ""}`}>{c.active ? "Aktif" : "Nonaktif"}</span>
                </td>
                <td>{c.members ?? 0}</td>
              </tr>
            ))}
            {cards?.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  Belum ada kartu stamp. Buat satu: tamu yang memberi nomor telepon di kasir mulai mengumpulkan stamp.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="muted small stamp-note">
        Stamp terikat pada nomor telepon tamu. Kartu yang penuh muncul sendiri di daftar diskon kasir.
      </p>
    </>
  );
}

function StampForm({
  start,
  online,
  busy,
  menu,
  onCancel,
  onSave,
}: {
  start: StampCard;
  online: boolean;
  busy: boolean;
  menu: { id: string; name: string; category: string; price: number; type?: MenuType; active: boolean }[];
  onCancel: () => void;
  onSave: (c: StampCard) => void;
}) {
  const [c, setC] = useState(start);
  const [query, setQuery] = useState("");
  const set = <K extends keyof StampCard>(k: K, v: StampCard[K]) => setC((p) => ({ ...p, [k]: v }));
  const label = c.rewardLabel || "Hadiah";
  const sample = menu.filter((m) => m.active).slice(0, 2);
  const shown = menu.filter((m) => m.active && m.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 40);
  const ok =
    c.name.trim() &&
    c.rewardLabel.trim() &&
    c.needed >= 2 &&
    c.rewardValue > 0 &&
    (c.earn === "unit" || c.step > 0) &&
    (c.scope !== "items" || c.itemIds.length > 0) &&
    (c.rewardKind === "amount" || c.rewardValue <= 100);
  return (
    <section className="page-content stamp-form">
      <div className="page-heading">
        <div>
          <p className="crumb-text small muted">
            <button type="button" className="text-button" onClick={onCancel}>
              <ArrowLeft size={14} /> Diskon › Kartu stamp
            </button>
          </p>
          <h1>{start.id ? "Ubah kartu stamp" : "Kartu stamp baru"}</h1>
        </div>
        <div className="discounts-tools">
          <Button variant="ghost" onClick={onCancel}>
            Batal
          </Button>
          <Button
            className="btn-accent"
            disabled={!ok || !online || busy}
            onClick={() => onSave({ ...c, name: c.name.trim(), rewardLabel: c.rewardLabel.trim() })}
          >
            <Check size={18} /> Simpan kartu stamp
          </Button>
        </div>
      </div>
      <div className="stamp-columns">
        <div className="stamp-panel">
          <label>
            Nama
            <input
              value={c.name}
              maxLength={60}
              placeholder="Coffee lovers"
              onChange={(e) => set("name", e.target.value)}
            />
          </label>
          <fieldset>
            <legend>Dapat stamp</legend>
            <div className="stamp-earn">
              <button type="button" className={c.earn === "unit" ? "on" : ""} onClick={() => set("earn", "unit")}>
                <b>1</b> Per item
              </button>
              <button type="button" className={c.earn === "amount" ? "on" : ""} onClick={() => set("earn", "amount")}>
                <b>Rp</b> Per jumlah belanja
              </button>
            </div>
          </fieldset>
          <div className="form-grid">
            <label>
              Stamp untuk satu kartu
              <input
                type="number"
                min={2}
                max={50}
                value={c.needed}
                onChange={(e) => set("needed", Math.round(+e.target.value))}
              />
            </label>
            {c.earn === "amount" && (
              <label>
                Tiap belanja (Rp)
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={c.step}
                  onChange={(e) => set("step", Math.round(+e.target.value))}
                />
              </label>
            )}
            <label>
              Berlaku dari
              <input type="date" value={c.validFrom} onChange={(e) => set("validFrom", e.target.value)} />
            </label>
            <label>
              Sampai (kosong = tanpa akhir)
              <input type="date" value={c.validTo ?? ""} onChange={(e) => set("validTo", e.target.value || null)} />
            </label>
          </div>
          <fieldset>
            <legend>Stamp berlaku untuk</legend>
            <div className="chips">
              {(
                [
                  ["any", "Semua menu"],
                  ["category", "Satu kategori"],
                  ["items", "Menu pilihan"],
                ] as const
              ).map(([id, text]) => (
                <button
                  key={id}
                  type="button"
                  className={c.scope === id ? "on" : ""}
                  onClick={() =>
                    setC((p) => ({ ...p, scope: id, category: id === "category" ? (p.category ?? "beverage") : null }))
                  }
                >
                  {text}
                </button>
              ))}
            </div>
            {c.scope === "category" && (
              <div className="chips">
                {(["beverage", "food", "snack"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={c.category === t ? "on" : ""}
                    onClick={() => set("category", t)}
                  >
                    {typeLabel[t]}
                  </button>
                ))}
              </div>
            )}
            {c.scope === "items" && (
              <div className="stamp-items">
                <input
                  aria-label="Cari menu"
                  placeholder="Cari menu"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <ul>
                  {shown.map((m) => (
                    <li key={m.id}>
                      <label className="inline-check">
                        <input
                          type="checkbox"
                          checked={c.itemIds.includes(m.id)}
                          onChange={(e) =>
                            set(
                              "itemIds",
                              e.target.checked ? [...c.itemIds, m.id] : c.itemIds.filter((x) => x !== m.id),
                            )
                          }
                        />
                        {m.name} <small className="muted">{typeLabel[menuType(m)]}</small>
                      </label>
                    </li>
                  ))}
                </ul>
                <small className="muted">{c.itemIds.length} menu dipilih</small>
              </div>
            )}
          </fieldset>
          <fieldset>
            <legend>Aturan</legend>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={c.minSpend > 0}
                onChange={(e) => set("minSpend", e.target.checked ? 50000 : 0)}
              />
              Belanja minimum (mati: semua struk dapat stamp)
            </label>
            {c.minSpend > 0 && (
              <label>
                Minimum (Rp)
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={c.minSpend}
                  onChange={(e) => set("minSpend", Math.round(+e.target.value))}
                />
              </label>
            )}
            <label className="inline-check">
              <input type="checkbox" checked={c.onePerBill} onChange={(e) => set("onePerBill", e.target.checked)} />
              Satu stamp per struk (dua minuman di satu struk tetap satu stamp)
            </label>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={c.needsApproval}
                onChange={(e) => set("needsApproval", e.target.checked)}
              />
              Hadiah perlu persetujuan manajer (mati: kasir menukar dengan satu ketukan)
            </label>
            <label className="inline-check">
              <input type="checkbox" checked={c.active} onChange={(e) => set("active", e.target.checked)} />
              Kartu aktif
            </label>
          </fieldset>
          <fieldset>
            <legend>Hadiah</legend>
            <div className="form-grid">
              <label>
                Nama hadiah
                <input
                  value={c.rewardLabel}
                  maxLength={60}
                  placeholder="Kopi gratis"
                  onChange={(e) => set("rewardLabel", e.target.value)}
                />
              </label>
              <label>
                Potongan
                <select
                  value={c.rewardKind}
                  onChange={(e) => set("rewardKind", e.target.value as StampCard["rewardKind"])}
                >
                  <option value="amount">Rupiah</option>
                  <option value="percent">Persen</option>
                </select>
              </label>
              <label>
                Nilai {c.rewardKind === "percent" ? "(%)" : "(Rp)"}
                <input
                  type="number"
                  min={1}
                  max={c.rewardKind === "percent" ? 100 : undefined}
                  value={c.rewardValue}
                  onChange={(e) => set("rewardValue", Math.round(+e.target.value))}
                />
              </label>
            </div>
          </fieldset>
        </div>
        <aside className="stamp-panel stamp-preview" aria-label="Pratinjau di kasir">
          <h2>Di tablet kasir</h2>
          <div className="stamp-preview-card">
            <span className="stamp-badge">{c.needed}</span>
            <div>
              <strong>{c.name || "Nama kartu"}</strong>
              <small>
                Kartu penuh · {c.needed} dari {c.needed} stamp
              </small>
            </div>
            <b>{label}</b>
          </div>
          <p className="muted small">Satu ketukan menukarnya. Potongannya langsung ada di struk.</p>
          <h3>Contoh pesanan</h3>
          {sample.map((m) => (
            <div className="stamp-example" key={m.id}>
              <span>
                1× {m.name}
                <small>{typeLabel[menuType(m)]}</small>
              </span>
              <span>{rupiah(m.price)}</span>
            </div>
          ))}
          <div className="stamp-example reward">
            <span>{c.name || "Kartu"} · hadiah</span>
            <span>−{c.rewardKind === "percent" ? `${c.rewardValue}%` : rupiah(c.rewardValue)}</span>
          </div>
        </aside>
      </div>
    </section>
  );
}
