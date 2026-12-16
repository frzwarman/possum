import { qrModules } from "../lib/qr";

export function QrCode({ value, label, size = 132 }: { value: string; label: string; size?: number }) {
  const q = qrModules(value),
    path: string[] = [];
  for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.on(x, y)) path.push(`M${x} ${y}h1v1h-1z`);
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`-2 -2 ${q.size + 4} ${q.size + 4}`}
      shapeRendering="crispEdges"
    >
      <rect x="-2" y="-2" width={q.size + 4} height={q.size + 4} fill="#fff" />
      <path d={path.join("")} fill="#000" />
    </svg>
  );
}
