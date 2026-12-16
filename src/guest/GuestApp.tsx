import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Mark } from "../components/logo";
import { QrCode } from "../components/QrCode";
import { maskPhone, showPhone, type MemberCard } from "../domain/stamps";
import { guest } from "./client";
import "./guest.css";

// Public /kartu: a guest signs in (Google), claims their number with the code on a receipt, and sees their stamp cards.
interface Mine {
  memberId: string;
  restaurant: string;
  logo: string | null;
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
const VENUE = "takar-guest-venue";
interface Venue {
  name: string;
  logo: string | null;
}
const label = {
  earn: "Stamp masuk",
  redeem: "Hadiah dipakai",
  unearn: "Stamp dibatalkan",
  unredeem: "Hadiah dikembalikan",
};
const sign = (e: Entry) => (e.kind === "earn" || e.kind === "unredeem" ? "+" : "−");
const day = (s: string) => new Date(s).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
const rp = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

const GoogleG = () => (
  <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
    <path
      fill="#EA4335"
      d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z"
    />
    <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z" />
    <path
      fill="#34A853"
      d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"
    />
  </svg>
);
// A sample card for the sign-in screen: shows what the guest is collecting.
const Sample = () => (
  <div className="guest-card sample" aria-hidden="true">
    <ol className="guest-stamps">
      {Array.from({ length: 8 }, (_, i) => (
        <li
          key={i}
          className={i < 3 ? "on" : ""}
          style={{ ["--i" as string]: i, ["--r" as string]: `${((i * 37) % 7) - 3}deg` }}
        />
      ))}
    </ol>
  </div>
);

export function GuestApp() {
  const [session, setSession] = useState<Session | null | undefined>();
  const [mine, setMine] = useState<Mine[]>();
  const [history, setHistory] = useState<Entry[]>([]);
  const [code, setCode] = useState(
    () => new URLSearchParams(location.search).get("c") || localStorage.getItem(KEY) || "",
  );
  const [venue, setVenue] = useState<Venue | undefined>(() => {
    try {
      return JSON.parse(localStorage.getItem(VENUE) || "null") ?? undefined;
    } catch {
      return undefined;
    }
  });
  const [venueId] = useState(() => new URLSearchParams(location.search).get("v") || "");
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

  // Whose card this is: the receipt code names the venue the guest's own cards do.
  const keep = (v: Venue) => (setVenue(v), localStorage.setItem(VENUE, JSON.stringify(v)));
  useEffect(() => {
    if (!guest || !code || mine?.length) return;
    guest.rpc("claim_venue", { code }).then(({ data }) => data && keep(data as Venue));
  }, [code, mine]);
  // A link that carries the venue (?v=) names it even without a receipt code.
  useEffect(() => {
    if (!guest || !venueId) return;
    guest.rpc("venue_info", { v: venueId }).then(({ data }) => data && keep(data as Venue));
  }, [venueId]);
  const load = useCallback(async () => {
    if (!guest) return;
    const [a, b] = await Promise.all([guest.rpc("my_cards"), guest.rpc("my_history")]);
    if (a.error) return setError("Kartu belum bisa dimuat. Coba lagi.");
    setMine(a.data as Mine[]);
    const first = (a.data as Mine[])[0];
    if (first) keep({ name: first.restaurant, logo: first.logo });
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
        <div className="guest-brand">
          <span className="guest-mark">
            <Mark size={30} />
            Takar
          </span>
          {venue && (
            <>
              <span className="guest-x" aria-label="bersama">
                ×
              </span>
              <span className="guest-mark venue">
                {venue.logo ? <img src={venue.logo} alt="" width={30} height={30} /> : <i>{venue.name.slice(0, 1)}</i>}
                {venue.name}
              </span>
            </>
          )}
        </div>
        {session && (
          <button className="guest-link" onClick={leave}>
            Keluar
          </button>
        )}
      </header>
      {!guest ? (
        <p className="guest-sub">Halaman ini belum aktif.</p>
      ) : session === undefined || (session && !mine) ? (
        <div className="guest-card skeleton" aria-busy="true" aria-label="Memuat kartu" />
      ) : !session ? (
        <section className="guest-intro">
          <Sample />
          <h1>Kumpulkan stamp, tukar hadiah.</h1>
          <p>Setiap pembelian di kasir menambah stamp ke kartu Anda. Masuk untuk melihat kartu dan riwayatnya.</p>
          {code && (
            <p className="guest-note">Kode dari struk sudah siap. Setelah masuk, nomor Anda langsung terhubung.</p>
          )}
          <button className="guest-btn google" onClick={google}>
            <GoogleG /> Masuk dengan Google
          </button>
        </section>
      ) : !mine!.length ? (
        <section className="guest-intro">
          <h1>Hubungkan nomor Anda</h1>
          <p>
            Pindai QR di struk dengan kamera, atau ketik kode yang tercetak di bawahnya. Kode hanya berlaku satu kali.
          </p>
          <label className="guest-field">
            Kode dari struk
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </label>
          <button className="guest-btn" disabled={busy || !code} onClick={claim}>
            {busy ? "Menghubungkan…" : "Hubungkan nomor"}
          </button>
        </section>
      ) : (
        <>
          {mine!.map((m) => (
            <section key={m.memberId} className="guest-place">
              <div>
                <h1>{m.restaurant}</h1>
                <p className="guest-sub">
                  {m.name || "Member"} · {maskPhone(m.phone)}
                </p>
              </div>
              {m.cards.length ? (
                m.cards.map((c) => <Card key={c.id} c={c} />)
              ) : (
                <p className="guest-sub">Belum ada kartu stamp yang berjalan.</p>
              )}
              <div className="guest-qr">
                <QrCode value={`takar:${m.phone}`} label="QR member untuk kasir" size={132} />
                <div>
                  <b>QR member</b>
                  <p>Tunjukkan ke kasir sebagai pengganti nomor {showPhone(m.phone)}.</p>
                </div>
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
                    <strong className={sign(e) === "+" ? "plus" : "minus"}>
                      {sign(e)}
                      {e.qty}
                    </strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="guest-sub">Belum ada stamp. Stamp pertama muncul setelah pembelian berikutnya.</p>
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
  const full = c.stamps >= c.needed,
    n = Math.min(c.stamps, c.needed);
  return (
    <article className={`guest-card${full ? " full" : ""}`}>
      <header>
        <h2>{c.name}</h2>
        <p className="guest-count" aria-label={`${n} dari ${c.needed} stamp`}>
          <b>{n}</b>/{c.needed}
        </p>
      </header>
      <ol className="guest-stamps">
        {Array.from({ length: c.needed }, (_, i) => (
          <li
            key={i}
            className={i < c.stamps ? "on" : ""}
            style={{ ["--i" as string]: i, ["--r" as string]: `${((i * 37) % 7) - 3}deg` }}
          />
        ))}
      </ol>
      <div className="guest-perf" />
      <p className="guest-reward">
        {full ? `Hadiah siap: ${c.reward}. Minta kasir memakainya.` : `Hadiah: ${c.reward}`}
      </p>
    </article>
  );
}
