import { useEffect, useRef, useState } from "react";
import { ScanLine } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { normalizePhone, showPhone, type MemberState } from "../../domain/stamps";
import { lookupMember } from "../../lib/members";

// Figma Cashier 8: the cashier types the guest's phone number (or scans the QR on the guest's phone) and sees who it is and how
// many stamps they have before using it. Needs internet; the till says so when it has none.
type Detector = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
const canScan = () => "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);

export function MemberDialog({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (m: MemberState) => void;
}) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<MemberState>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  async function look(raw: string) {
    setBusy(true);
    setError("");
    try {
      setFound(await lookupMember(raw));
    } catch (e) {
      setFound(undefined);
      setError(e instanceof Error ? e.message : "Nomor belum bisa dicek");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!scanning) return;
    let stream: MediaStream | undefined,
      stop = false;
    (async () => {
      try {
        const Detector = (window as unknown as { BarcodeDetector: new (o: object) => Detector }).BarcodeDetector;
        const detector = new Detector({ formats: ["qr_code"] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        while (!stop) {
          const hit = (await detector.detect(v).catch(() => []))[0]?.rawValue;
          const phone = hit && normalizePhone(hit.replace(/^takar:/i, ""));
          if (phone) {
            stop = true;
            setText(showPhone(phone));
            setScanning(false);
            void look(phone);
          } else await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        setScanning(false);
        setError("Kamera tidak bisa dibuka. Ketik nomornya.");
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [scanning]); // eslint-disable-line react-hooks/exhaustive-deps
  const online = navigator.onLine;
  return (
    <Dialog
      open={open}
      onOpenChange={onClose}
      title="Nomor member"
      description="Stamp ikut nomor telepon tamu."
      className="member-dialog"
    >
      {!online && <p className="small muted">Member butuh internet. Pembayaran tetap bisa tanpa member.</p>}
      <form
        className="member-form"
        onSubmit={(e) => {
          e.preventDefault();
          void look(text);
        }}
      >
        <label>
          Nomor telepon
          <input
            type="tel"
            inputMode="tel"
            autoFocus
            autoComplete="off"
            placeholder="0812 3456 7890"
            value={text}
            onChange={(e) => (setText(e.target.value), setFound(undefined))}
          />
        </label>
        <Button type="submit" disabled={busy || !online || !normalizePhone(text)}>
          Cek nomor
        </Button>
        {canScan() && (
          <Button type="button" variant="secondary" disabled={!online} onClick={() => setScanning((s) => !s)}>
            <ScanLine size={17} /> {scanning ? "Tutup kamera" : "Pindai QR"}
          </Button>
        )}
      </form>
      {scanning && <video ref={video} className="member-video" muted playsInline />}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {found && (
        <div className="member-found" aria-live="polite">
          <strong>{found.name || (found.known ? "Member" : "Tamu baru")}</strong>
          <span className="muted small">{showPhone(found.phone)}</span>
          <ul>
            {found.cards.map((c) => (
              <li key={c.id} className={c.stamps >= c.needed ? "ready" : ""}>
                <span>{c.name}</span>
                <b>
                  {Math.min(c.stamps, c.needed)} dari {c.needed}
                </b>
                {c.stamps >= c.needed && <em>Hadiah siap: {c.reward}</em>}
              </li>
            ))}
            {!found.cards.length && <li className="muted">Belum ada kartu stamp aktif.</li>}
          </ul>
          <Button
            className="btn-accent"
            onClick={() => {
              onPick(found);
              onClose();
            }}
          >
            Pakai nomor ini
          </Button>
        </div>
      )}
    </Dialog>
  );
}
