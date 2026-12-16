import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { QrCode } from "../components/QrCode";
import { maskPhone, showPhone, type MemberCard } from "../domain/stamps";
import { guest } from "./client";
import "./guest.css";

// Public /kartu: a guest signs in (Google), claims their number with the code on a receipt, and sees their stamp cards.
interface Mine {
  memberId: string;
  restaurant: string;
  name: string;
  phone: string;
  cards: MemberCard[];
}
interface Entry {
  at: string;
  kind: "earn" | "redeem" | "unearn" | "unredeem";
  qty: number;
  card: string;
  receipt: string;
  total: number;
}
const KEY = "takar-guest-code";
const label = {
  earn: "Stamp masuk",
  redeem: "Hadiah dipakai",
  unearn: "Stamp dibatalkan",
  unredeem: "Hadiah dikembalikan",
};
const sign = (e: Entry) => (e.kind === "earn" || e.kind === "unredeem" ? "+" : "−");
const day = (s: string) => new Date(s).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
const rp = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

export function GuestApp() {
  const [session, setSession] = useState<Session | null | undefined>();
  const [mine, setMine] = useState<Mine[]>();
  const [history, setHistory] = useState<Entry[]>([]);
  const [code, setCode] = useState(
    () => new URLSearchParams(location.search).get("c") || localStorage.getItem(KEY) || "",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!guest) return setSession(null);
    guest.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = guest.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  // The code from the receipt link is kept through the Google round trip, and taken out of the address bar.
  useEffect(() => {
    if (code) localStorage.setItem(KEY, code);
    if (location.search) window.history.replaceState(null, "", "/kartu");
  }, [code]);

  const load = useCallback(async () => {
    if (!guest) return;
    const [a, b] = await Promise.all([guest.rpc("my_cards"), guest.rpc("my_history")]);
    if (a.error) return setError("Kartu belum bisa dimuat. Coba lagi.");
    setMine(a.data as Mine[]);
    setHistory((b.data as Entry[]) ?? []);
  }, []);
  useEffect(() => {
    if (session) void load();
  }, [session, load]);

  async function claim() {
    if (!guest || !code.trim()) return;
    setBusy(true);
    setError("");
    const name = (session?.user.user_metadata?.full_name as string | undefined) ?? "";
    const { error: e } = await guest.rpc("claim_member", { code: code.trim(), display_name: name });
    setBusy(false);
    if (e) return setError(e.message.replace(/^.*?:\s*/, "") || "Kode tidak bisa dipakai");
    localStorage.removeItem(KEY);
    setCode("");
    await load();
  }
  // Claim as soon as signed in with a code in hand.
  useEffect(() => {
    if (session && code && mine && !mine.length && !busy) void claim();
  }, [session, mine]); // eslint-disable-line react-hooks/exhaustive-deps

  const google = () =>
    guest?.auth.signInWithOAuth({ provider: "google", options: { redirectTo: `${location.origin}/kartu` } });
  async function leave() {
    await guest?.auth.signOut();
    setMine(undefined);
  }
  async function erase() {
    if (!confirm("Hapus nomor, stamp, dan riwayat Anda dari Takar? Ini tidak bisa dibatalkan.")) return;
    const { error: e } = await guest!.rpc("delete_my_data");
    if (e) return setError("Data belum bisa dihapus. Coba lagi.");
    await leave();
  }

  return (
    <main className="guest">
      <header className="guest-head">
        <span className="guest-mark">Takar</span>
        {session && (
          <button className="guest-link" onClick={leave}>
            Keluar
          </button>
        )}
      </header>
      {!guest ? (
        <p>Halaman ini belum aktif.</p>
      ) : session === undefined ? null : !session ? (
        <section className="guest-hero">
          <h1>Kartu stamp Anda</h1>
          <p>Masuk untuk melihat stamp dari setiap pembelian dan hadiah yang menunggu.</p>
          {code && <p className="guest-note">Kode dari struk sudah siap. Masuk, lalu nomor Anda langsung terhubung.</p>}
          <button className="guest-btn" onClick={google}>
            Masuk dengan Google
          </button>
        </section>
      ) : !mine ? null : !mine.length ? (
        <section className="guest-hero">
          <h1>Hubungkan nomor Anda</h1>
          <p>Pindai QR di struk, atau ketik kode di bawahnya. Kode hanya berlaku satu kali.</p>
          <label className="guest-field">
            Kode dari struk
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button className="guest-btn" disabled={busy || !code} onClick={claim}>
            {busy ? "Menghubungkan…" : "Hubungkan nomor"}
          </button>
        </section>
      ) : (
        <>
          {mine.map((m) => (
            <section key={m.memberId} className="guest-place">
              <h1>{m.restaurant}</h1>
              <p className="guest-sub">
                {m.name || "Member"} · {maskPhone(m.phone)}
              </p>
              {m.cards.length ? (
                m.cards.map((c) => <Card key={c.id} c={c} />)
              ) : (
                <p className="guest-sub">Belum ada kartu stamp yang berjalan.</p>
              )}
              <div className="guest-qr">
                <QrCode value={`takar:${m.phone}`} label="QR member untuk kasir" size={148} />
                <p>Tunjukkan ke kasir sebagai pengganti nomor telepon ({showPhone(m.phone)}).</p>
              </div>
            </section>
          ))}
          <section className="guest-history">
            <h2>Riwayat</h2>
            {history.length ? (
              <ul>
                {history.map((e, i) => (
                  <li key={i}>
                    <span>
                      <b>{label[e.kind]}</b>
                      <small>
                        {e.card} · {day(e.at)} · {rp(e.total)}
                      </small>
                    </span>
                    <strong>
                      {sign(e)}
                      {e.qty}
                    </strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="guest-sub">Belum ada stamp.</p>
            )}
          </section>
          <button className="guest-link danger" onClick={erase}>
            Hapus data saya
          </button>
        </>
      )}
      {error && (
        <p className="guest-error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}

function Card({ c }: { c: MemberCard }) {
  const full = c.stamps >= c.needed;
  return (
    <article className={`guest-card${full ? " full" : ""}`}>
      <header>
        <h2>{c.name}</h2>
        <b>
          {Math.min(c.stamps, c.needed)}/{c.needed}
        </b>
      </header>
      <ol className="guest-stamps" aria-label={`${Math.min(c.stamps, c.needed)} dari ${c.needed} stamp`}>
        {Array.from({ length: c.needed }, (_, i) => (
          <li key={i} className={i < c.stamps ? "on" : ""} style={{ ["--i" as string]: i }} />
        ))}
      </ol>
      <p>{full ? `Hadiah siap: ${c.reward}. Minta kasir memakainya.` : `Hadiah: ${c.reward}`}</p>
    </article>
  );
}
