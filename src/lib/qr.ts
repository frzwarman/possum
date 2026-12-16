import QRCode from "qrcode";

// A QR as a grid of dark modules, drawn by the receipt (screen and bitmap print) and the guest page; no images, no HTML strings.
export function qrModules(text: string) {
  const m = QRCode.create(text, { errorCorrectionLevel: "M" }).modules;
  return { size: m.size, on: (x: number, y: number) => Boolean(m.data[y * m.size + x]) };
}
// The link on a receipt: the guest opens it, signs in and claims their number with the one-time code.
export const claimUrl = (code: string) => `${location.origin}/kartu?c=${code}`;
