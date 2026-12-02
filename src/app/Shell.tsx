import { Fragment, useEffect, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { pinHash, initials, team } from "../features/auth/Login";
import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { PageSkeleton } from "../components/ui/loading";
import { Mark } from "../components/logo";
import { PinPad } from "../components/ui/pinpad";
import {
  BadgePercent,
  Calculator,
  LayoutGrid,
  ReceiptText,
  Package,
  ChartNoAxesCombined,
  Ellipsis,
  TrendingUp,
  Truck,
  CookingPot,
  CalendarClock,
  ArrowLeftRight,
  Cloud,
  WifiOff,
  RefreshCw,
  ChevronDown,
  X,
  Store,
  ArrowUpRight,
  ChefHat,
  ClipboardList,
  House,
  FileClock,
  Users,
  ShoppingBag,
  Wallet,
  LockKeyhole,
  UserRound,
} from "lucide-react";
import { can, roleLabel } from "../domain/permissions";
import { useRegisterSW } from "virtual:pwa-register/react";
import { useApp, logout, signOutBlockers } from "./context";
import { when } from "../domain/calculate";
import { Button } from "../components/ui/button";
import { signInAgain } from "../lib/sync";
import { UNREACHABLE, pauseNote, pinPause, pinTried } from "../lib/signin";
export function Shell() {
  const {
    user,
    settings,
    shift,
    outbox,
    lastSync,
    online,
    gone,
    notice,
    error,
    setError,
    busy,
    db,
    office,
    logo,
    sync,
    hydrating,
    skew,
    movedNote,
    pullFailed,
  } = useApp();
  const path = useRouterState({ select: (s) => s.location.pathname });
  // The till shows the 88 px icon rail from the design; the laptop gets the full back-office sidebar.
  // The accountant works at a laptop too, on two read-only pages: the books and the audit log.
  const books = can(user.role, "accounting") && !office,
    ledger = { to: "/accounting", label: "Akuntansi", icon: Calculator },
    trail = { to: "/audit", label: "Log audit", icon: FileClock };
  // Admin stok and Kepala dapur stay on the icon rail like the crew (focus); only owner and manager get the full sidebar.
  const wide = office && can(user.role, "approve");
  const rail = !(wide || books);
  // CTL-4: a shared till or station tablet locks after the store's idle minutes (default 2, 0 = never); the same
  // person unlocks with their PIN. The secret is checked offline against the hash kept at sign-in, for everyone
  // (AUTH-02, SYNC-07); a session from before that kept none, so it asks the server. A hash marked 'pw:' is of a
  // password, not a 6-digit PIN: the lock then asks for the password. Three wrong tries pause this person for five
  // minutes (SEC-4), kept in storage so a reload does not clear it.
  const minutes = settings?.lockMinutes ?? 2;
  const lockable = minutes > 0 && !user.demo && (user.primary || user.mode === "station");
  const hash = (() => {
      try {
        return localStorage.getItem("takar-pin-hash") || "";
      } catch {
        return "";
      }
    })(),
    hasHash = Boolean(hash),
    pad = hasHash && !hash.startsWith("pw:");
  const [locked, setLockedState] = useState(() => {
    try {
      return !user.demo && localStorage.getItem("takar-locked") === user.id;
    } catch {
      return false;
    }
  });
  // The lock survives a reload or a closed tab: refreshing the page must never open a locked till.
  const setLocked = (v: boolean) => {
    setLockedState(v);
    try {
      if (v) localStorage.setItem("takar-locked", user.id);
      else localStorage.removeItem("takar-locked");
    } catch {
      /* private mode */
    }
  };
  const [pin, setPin] = useState("");
  const [wrong, setWrong] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!lockable) return;
    let last = Date.now();
    const touch = () => {
      last = Date.now();
    };
    const events = ["pointerdown", "keydown", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, touch));
    const t = setInterval(() => {
      if (Date.now() - last > minutes * 60000) setLocked(true);
    }, 5000);
    return () => {
      clearInterval(t);
      events.forEach((e) => window.removeEventListener(e, touch));
    };
  }, [lockable, minutes]);
  // Switch person from the lock screen: always possible (a manager must be able to come in and close a shift left
  // open), but work only this person can send blocks it, and an open shift or a new order asks first.
  const [switchNote, setSwitchNote] = useState<{ text: string; confirm: boolean } | null>(null);
  async function switchPerson(confirmed = false) {
    await sync().catch(() => undefined);
    const b = await signOutBlockers(db, user);
    if (b.rejected) {
      setSwitchNote({
        text: `Server menolak ${b.rejected} operasi ${user.name}. Buka dengan PIN, lalu buang di Lainnya → Sinkron & backup (berkas pemulihan disimpan dan PIN manajer diminta), baru ganti pengguna.`,
        confirm: false,
      });
      return;
    }
    if (b.unsent) {
      setSwitchNote({
        text: `${b.unsent} operasi ${user.name} belum terkirim ke server. Buka dengan PIN, sambungkan internet sampai tersinkron, lalu ganti pengguna.`,
        confirm: false,
      });
      return;
    }
    if (!confirmed && b.shift) {
      setSwitchNote({
        text: `Sif ${user.name} masih terbuka: orang berikutnya tidak bisa menutupnya sampai ${user.name} atau manajer. Pesanan di keranjang diteruskan ke pengguna berikutnya.`,
        confirm: true,
      });
      return;
    }
    // Hand the unpaid cart to whoever signs in next on this till (the local database is deleted at logout): a free
    // person can finish and charge it. Pos.tsx picks it up once.
    try {
      const d = await db.drafts.get("current");
      if (d && !d.orderId && d.lines.some((l) => !l.cancelled))
        localStorage.setItem("takar-handoff", JSON.stringify({ ...d, by: undefined, at: Date.now() }));
    } catch {
      /* private mode */
    }
    await logout(db);
  }
  async function unlock(value = pin) {
    setChecking(true);
    setWrong("");
    try {
      const wait = pinPause(user.id);
      if (wait) {
        setWrong(pauseNote(wait));
        setPin("");
        return;
      }
      if (!hasHash && !navigator.onLine) {
        setWrong("Perlu internet untuk membuka dengan kata sandi. Atau ganti pengguna.");
        return;
      }
      const signIn = () => signInAgain(db, user, team().find((m) => m.id === user.id)?.login, value);
      let ok: boolean;
      if (hasHash) ok = (await pinHash(value, user.id)) === hash.replace(/^pw:/, "");
      else {
        try {
          ok = await signIn();
        } catch {
          setWrong(UNREACHABLE);
          setPin("");
          return;
        }
      }
      // A session that is really gone (ended elsewhere, revoked) comes back only from the server; the PIN that just matched is its password.
      if (ok && hasHash && gone && navigator.onLine) void signIn().catch(() => false);
      pinTried(user.id, ok);
      if (ok) {
        setLocked(false);
        setPin("");
      } else {
        const now = pinPause(user.id);
        setWrong(now ? pauseNote(now) : pad ? "PIN salah" : "PIN atau kata sandi salah");
        setPin("");
      }
    } finally {
      setChecking(false);
    }
  }
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  const [later, setLater] = useState(false);
  const pending = outbox.filter((o) => o.state !== "synced").length;
  const sell = can(user.role, "sell"),
    work = [
      ...(sell
        ? [
            { to: "/pos", label: "Kasir", icon: LayoutGrid },
            { to: "/orders", label: "Pesanan", icon: ReceiptText },
          ]
        : []),
      ...(settings?.stationTablets || user.mode === "station"
        ? [{ to: "/station", label: "Stasiun", icon: ChefHat }]
        : []),
    ],
    more = { to: "/settings", label: "Lainnya", icon: Ellipsis };
  // The cashier keeps stock between orders: low and sold out, batches, waste, counts after closing.
  const stockWork = [
    { to: "/inventory", label: "Stok", icon: Package },
    { to: "/production", label: "Produksi", icon: CookingPot },
    { to: "/counts", label: "Hitung stok", icon: ClipboardList },
  ];
  // What a person sees follows their role: the till for those who sell, the station for everyone, the back office for owner, manager, admin and chef.
  // Figma "Shell/POS rail": a seller's till shows only Shift, Order, Orders and Stock; prep and counts open from the
  // Stock page and Lainnya from the avatar at the bottom of the rail.
  const till = [
    { to: "/reports", label: "Sif", icon: Wallet },
    { to: "/pos", label: "Kasir", icon: LayoutGrid },
    { to: "/orders", label: "Pesanan", icon: ReceiptText },
    ...(settings?.stationTablets ? [{ to: "/station", label: "Stasiun", icon: ChefHat }] : []),
    { to: "/inventory", label: "Stok", icon: Package },
  ];
  // Figma "Manager laptop": Hari ini, Menu & resep, Stok (Ingredients), Hitung stok, Laporan, Log audit, Tim & perangkat,
  // in that order with no group captions; the pages the pilot design leaves out follow (the till here gets its own icon,
  // since the 4-square grid now means Menu & resep). AUTH-12: a link shows only when the page opens for that role
  // (Hari ini, Laporan and Penjualan need 'reports'; Pembelian, Katering and Transfer need 'documents').
  const groups = wide
    ? [
        {
          caption: "Navigasi",
          links: [
            ...(can(user.role, "reports") ? [{ to: "/today", label: "Hari ini", icon: House }] : []),
            { to: "/menu", label: "Menu & resep", icon: LayoutGrid },
            ...(can(user.role, "settings") ? [{ to: "/discounts", label: "Diskon", icon: BadgePercent }] : []),
            { to: "/inventory", label: "Stok", icon: Package },
            { to: "/counts", label: "Hitung stok", icon: ClipboardList },
            ...(can(user.role, "reports") ? [{ to: "/reports", label: "Laporan", icon: ChartNoAxesCombined }] : []),
            ...(can(user.role, "accounting") ? [ledger] : []),
            ...(can(user.role, "audit") ? [trail] : []),
            { to: "/team", label: "Tim & perangkat", icon: Users },
            ...work.map((l) => (l.to === "/pos" ? { ...l, icon: ShoppingBag } : l)),
            { to: "/production", label: "Produksi", icon: CookingPot },
            ...(can(user.role, "reports") ? [{ to: "/sales", label: "Penjualan", icon: TrendingUp }] : []),
            ...(can(user.role, "documents")
              ? [
                  { to: "/purchases", label: "Pembelian", icon: Truck },
                  { to: "/catering", label: "Katering", icon: CalendarClock },
                  { to: "/transfers", label: "Transfer", icon: ArrowLeftRight },
                ]
              : []),
            more,
          ],
        },
      ]
    : [
        {
          caption: "Ruang kerja",
          links: sell
            ? till
            : books
              ? [ledger, trail, more]
              : [
                  ...(can(user.role, "catalog") ? [{ to: "/menu", label: "Menu & resep", icon: LayoutGrid }] : []),
                  ...work,
                  ...stockWork,
                  ...(can(user.role, "documents") ? [{ to: "/purchases", label: "Pembelian", icon: Truck }] : []),
                  more,
                ],
        },
      ];
  const links = groups.flatMap((g) => g.links);
  // The phone's bottom bar keeps Lainnya, which the rail reaches through the avatar.
  const bottom = links.some((l) => l.to === "/settings") ? links : [...links, more];
  // A phone bar holds five: past that (owner, manager on the laptop view) the first four plus a Menu sheet with the rest.
  const [navSheet, setNavSheet] = useState(false);
  const bar = bottom.length > 5 ? bottom.slice(0, 4) : bottom;
  return (
    <div className={`app-shell ${rail ? "till" : ""}`}>
      {busy && (
        <div className="progress-bar" role="progressbar" aria-label="Menyimpan">
          <span />
        </div>
      )}
      <a href="#main" className="skip-link">
        Lewati ke konten
      </a>
      <aside className={`sidebar ${rail ? "rail" : ""}`}>
        <Link to="/" className="brand" aria-label="Takar">
          {/* The till's rail carries the store's own logo once one is uploaded; the full sidebar shows it beside the store name. */}
          {rail && logo ? (
            <img className="rail-logo" src={logo} alt={settings?.name || "Logo"} />
          ) : (
            <span className="brand-mark">
              <Mark size={32} />
            </span>
          )}
          <span>
            takar<span className="brand-dot">.</span>
          </span>
        </Link>
        <div className="restaurant-switch">
          <span className="restaurant-icon">{logo ? <img src={logo} alt="" /> : <Store size={19} />}</span>
          <div>
            <strong>{settings?.name || "Restoran Anda"}</strong>
            {settings?.tagline && <small title={settings.tagline}>{settings.tagline}</small>}
          </div>
          <ChevronDown size={18} />
        </div>
        {groups.map((g) => (
          <Fragment key={g.caption}>
            <p className="nav-caption">{g.caption}</p>
            <nav aria-label={g.caption}>
              {g.links.map(({ to, label, icon: Icon }) => (
                <Link
                  key={to}
                  to={to}
                  className={`nav-link ${to === "/reports" && path.startsWith("/sif") ? "active" : ""}`}
                  activeProps={{ className: "nav-link active" }}
                >
                  <Icon size={20} />
                  <span>{label}</span>
                </Link>
              ))}
            </nav>
          </Fragment>
        ))}
        <div className="sidebar-bottom">
          <div className="shift-note">
            <span className="status-dot" />
            <strong>{shift ? "Selamat melayani" : "Siap untuk hari ini?"}</strong>
            <p>
              {shift
                ? `Sif ${when(shift.openedAt, settings?.timezone, { hour: "2-digit", minute: "2-digit" })} · ${shift.cashier}`
                : "Buka sif dan mulai catat pesanan pertama Anda."}
            </p>
          </div>
          {/* Like the rail: sync speaks up only when something is wrong (offline or unsent); the Figma sidebar has none. */}
          {!rail && !user.demo && (!online || pending > 0 || pullFailed) && (
            <Link
              to="/settings"
              className="side-sync"
              aria-label={`Status sinkronisasi: ${user.demo ? "tersimpan di perangkat" : pullFailed && online ? "server tidak terjangkau" : pending ? `${pending} belum tersinkron` : lastSync ? "tersinkron" : "belum sinkron"}`}
            >
              {online ? <Cloud size={16} /> : <WifiOff size={16} />}
              <span>
                {user.demo
                  ? "Tersimpan di perangkat"
                  : !online
                    ? "Offline"
                    : pullFailed
                      ? "Server tidak terjangkau"
                      : pending
                        ? `${pending} belum tersinkron`
                        : lastSync
                          ? "Tersinkron"
                          : "Belum sinkron"}
              </span>
              <span className={`status-dot ${!online || pullFailed ? "offline" : ""}`} />
            </Link>
          )}
          {rail && !user.demo && (!online || pending > 0 || pullFailed) && (
            <Link
              to="/settings"
              className="rail-sync"
              aria-label={`Status sinkronisasi: ${user.demo ? "tersimpan di perangkat" : pullFailed && online ? "server tidak terjangkau" : pending ? `${pending} belum tersinkron` : lastSync ? "tersinkron" : "belum sinkron"}`}
            >
              {online ? <Cloud size={17} /> : <WifiOff size={17} />}
              {pending > 0 && <b>{pending}</b>}
            </Link>
          )}
          <Link
            to="/settings"
            className="profile"
            aria-label={rail ? `Lainnya: ${user.name}, akun dan perangkat` : undefined}
          >
            <span className="avatar">{initials(user.name)}</span>
            <div>
              <strong>{user.name}</strong>
              <small>{roleLabel[user.role]}</small>
            </div>
            {rail && <small className="rail-name">{user.name.split(" ")[0]}</small>}
            <ArrowUpRight size={17} />
          </Link>
          {rail && lockable && (
            <button className="rail-lock" aria-label="Kunci layar sekarang" onClick={() => setLocked(true)}>
              <LockKeyhole size={18} />
            </button>
          )}
        </div>
      </aside>
      <div className={`workspace ${rail ? "rail" : ""}`}>
        <header className="topbar">
          <div className="topbar-breadcrumb">
            <Store size={16} />
            <span>{settings?.name || "Restoran Anda"}</span>
            <span className="breadcrumb-slash">/</span>
            <span>Operasional</span>
          </div>
          <div className="topbar-right">
            {user.demo && <span className="demo-badge">Demo lokal</span>}
            <Link
              to="/settings"
              className="sync-status"
              aria-label={`Status sinkronisasi: ${user.demo ? "tersimpan di perangkat" : pullFailed && online ? "server tidak terjangkau" : pending ? `${pending} belum tersinkron` : lastSync ? "tersinkron" : "belum sinkron"}`}
            >
              {online ? <Cloud size={17} /> : <WifiOff size={17} />}
              <span>
                {user.demo
                  ? "Tersimpan di perangkat"
                  : pullFailed
                    ? "Server tidak terjangkau"
                    : pending
                      ? `${pending} belum tersinkron`
                      : lastSync
                        ? "Tersinkron"
                        : "Belum sinkron"}
              </span>
              <span className={`status-dot ${!online || pullFailed ? "offline" : ""}`} />
            </Link>
            <span className="date-label">
              {when(Date.now(), settings?.timezone, { day: "numeric", month: "short" })}
            </span>
          </div>
        </header>
        {!user.demo && movedNote && (
          <div className="demo-strip clock-strip" role="alert">
            {movedNote}
          </div>
        )}
        {!user.demo && skew !== 0 && (
          <div className="demo-strip clock-strip" role="alert">
            Jam perangkat ini {skew > 0 ? "terlambat" : "terlalu cepat"} sekitar{" "}
            {Math.max(1, Math.round(Math.abs(skew) / 60000))} menit dari server.
            <span>Atur tanggal & jam ke otomatis</span>
          </div>
        )}
        {user.demo && (
          <div className="demo-strip">
            Anda berada di ruang demo. Coba satu pesanan, dari dapur sampai struk.
            <span>Data hanya di perangkat ini</span>
          </div>
        )}
        {!user.demo && !user.primary && !user.mode && (
          <div className="demo-strip">
            Perangkat belum dipasangkan: hanya membaca. Pasangkan di Lainnya → Tim & perangkat.
          </div>
        )}
        {needRefresh && !later && (
          <div className="update-prompt">
            <RefreshCw size={20} />
            <div>
              <strong>Pembaruan tersedia</strong>
              <p>Draf dan antrean tetap disimpan. Selesaikan pembayaran sebelum memperbarui.</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setLater(true)}>
              Nanti
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void (async () => {
                  await db.meta.put({ id: "lastUpdate", value: new Date().toISOString() });
                  await updateServiceWorker(true);
                })()
              }
            >
              Perbarui sekarang
            </Button>
          </div>
        )}
        <main id="main" tabIndex={-1}>
          {hydrating && path !== "/pos" ? <PageSkeleton /> : <Outlet />}
        </main>
      </div>
      <nav className="bottom-nav" aria-label="Navigasi ponsel">
        {bar.map(({ to, label, icon: Icon }) => (
          <Link key={to} to={to} activeProps={{ className: "active" }}>
            <Icon size={21} />
            <span>{label}</span>
          </Link>
        ))}
        {bar.length < bottom.length && (
          <button
            type="button"
            className={navSheet ? "active" : ""}
            aria-expanded={navSheet}
            onClick={() => setNavSheet(!navSheet)}
          >
            <Ellipsis size={21} />
            <span>Menu</span>
          </button>
        )}
      </nav>
      <DialogPrimitive.Root open={navSheet} onOpenChange={setNavSheet}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="nav-sheet" />
          <DialogPrimitive.Content
            className="nav-sheet-panel"
            aria-describedby={undefined}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              document.querySelector<HTMLElement>(".bottom-nav>button")?.focus();
            }}
          >
            <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
            {bottom.slice(4).map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} onClick={() => setNavSheet(false)} activeProps={{ className: "active" }}>
                <Icon size={20} />
                <span>{label}</span>
              </Link>
            ))}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      {notice && (
        <div className="toast" role="status">
          <span className="status-dot" />
          {notice}
        </div>
      )}
      {/* Always mounted: an open dialog aria-hides everything except live regions that already exist, so an error raised from inside a dialog would otherwise never be announced. */}
      <div role="alert" aria-live="assertive">
        {error && (
          <div className="error-toast">
            <div>
              <strong>Tindakan belum selesai</strong>
              <p>{error}</p>
            </div>
            <button aria-label="Tutup pesan kesalahan" onClick={() => setError("")}>
              <X size={18} />
            </button>
          </div>
        )}
      </div>
      {/* The lock is the newest Radix modal layer, so even over a dialog left open it takes the taps and the focus while everything else is aria-hidden; open with no onOpenChange, so Escape or a tap outside cannot close it. */}
      {locked && (
        <DialogPrimitive.Root open>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="lock-screen">
              <DialogPrimitive.Content className="lock-card">
                <span className="avatar">{initials(user.name)}</span>
                <DialogPrimitive.Title asChild>
                  <h2 aria-label="Layar terkunci">Terkunci</h2>
                </DialogPrimitive.Title>
                <DialogPrimitive.Description asChild>
                  <p className="muted">
                    {user.name.split(" ")[0]}, masukkan {pad ? "PIN" : hasHash ? "kata sandi" : "PIN atau kata sandi"}{" "}
                    untuk lanjut.{user.primary ? " Pesanan tetap ada." : ""}
                  </p>
                </DialogPrimitive.Description>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void unlock();
                  }}
                >
                  {pad ? (
                    <PinPad
                      label="PIN"
                      value={pin}
                      onChange={(v) => {
                        setPin(v);
                        if (v.length === 6 && !checking) void unlock(v);
                      }}
                      onSubmit={() => void unlock()}
                    />
                  ) : (
                    <label>
                      {hasHash ? "Kata sandi" : "PIN atau kata sandi"}
                      <input
                        type="password"
                        autoComplete="current-password"
                        autoFocus
                        value={pin}
                        onChange={(e) => setPin(e.target.value)}
                      />
                    </label>
                  )}
                  {wrong && (
                    <p className="error" role="alert">
                      {wrong}
                    </p>
                  )}
                  {!pad && (
                    <Button className="full lock-submit" loading={checking} disabled={checking || !pin}>
                      Buka
                    </Button>
                  )}
                </form>
                {switchNote && (
                  <div className="close-missing" role="alert">
                    <p>{switchNote.text}</p>
                    {switchNote.confirm && (
                      <div className="button-row mt">
                        <Button variant="secondary" size="sm" onClick={() => setSwitchNote(null)}>
                          Batal
                        </Button>
                        <Button variant="destructive" size="sm" onClick={() => switchPerson(true)}>
                          Tetap ganti pengguna
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                {!switchNote?.confirm && (
                  <Button type="button" variant="secondary" className="full lock-switch" onClick={() => switchPerson()}>
                    <UserRound size={18} /> Ganti pengguna
                  </Button>
                )}
                <p className="lock-foot">Terkunci setelah {minutes} menit tidak dipakai.</p>
              </DialogPrimitive.Content>
            </DialogPrimitive.Overlay>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
      )}
    </div>
  );
}
