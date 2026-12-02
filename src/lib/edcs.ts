// The EDC machines the cashier ticked (switched on, paper loaded) when opening the shift. Only those are offered at payment
// and asked for at close; a machine that still took a payment stays at close (CloseShift adds it). Kept on this tablet,
// since the shift is opened and closed on the kasir utama; without a record for this shift, every machine in settings.
const KEY = "takar-shift-edcs";

export function rememberEdcs(shiftId: string, edcs: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ shiftId, edcs }));
  } catch {
    /* private mode: all machines are offered */
  }
}

export function shiftEdcs(shiftId: string | undefined, all: string[]) {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null") as { shiftId?: string; edcs?: unknown } | null;
    if (shiftId && saved?.shiftId === shiftId && Array.isArray(saved.edcs)) {
      const on = all.filter((e) => (saved.edcs as unknown[]).includes(e));
      if (on.length) return on;
    }
  } catch {
    /* unreadable: fall back to every machine */
  }
  return all;
}
