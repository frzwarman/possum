import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Button } from "./button";

// A long list as pages with a search box above it: a shop with 277 bahan at zero stock should not scroll for minutes.
// `match` decides whether an item fits the typed words (leave it out for no search box, e.g. when the page already has one);
// `resetKey` sends the list back to page 1 when something outside it (a filter) changed what it holds.
export function Paged<T>({
  items,
  children,
  match,
  size = 10,
  label = "Cari",
  placeholder = "Cari",
  noun = "bahan",
  resetKey,
}: {
  items: T[];
  children: (rows: T[]) => ReactNode;
  match?: (item: T, query: string) => boolean;
  size?: number;
  label?: string;
  placeholder?: string;
  noun?: string;
  resetKey?: unknown;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [resetKey]);
  const found = match && query.trim() ? items.filter((i) => match(i, query)) : items;
  const pages = Math.max(1, Math.ceil(found.length / size)),
    at = Math.min(page, pages - 1);
  const from = found.length ? at * size + 1 : 0,
    to = Math.min(found.length, at * size + size);
  return (
    <>
      {match && items.length > size && (
        <div className="search-box compact paged-search">
          <Search size={16} aria-hidden />
          <input
            type="search"
            aria-label={label}
            placeholder={placeholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </div>
      )}
      {found.length ? (
        children(found.slice(at * size, at * size + size))
      ) : (
        <p className="muted">
          Tidak ada {noun} yang cocok dengan “{query.trim()}”.
        </p>
      )}
      {pages > 1 && (
        <nav className="pager" aria-label="Halaman daftar">
          <span className="small muted" aria-live="polite">
            {from}–{to} dari {found.length} {noun}
          </span>
          <div className="button-row">
            <Button
              variant="secondary"
              size="sm"
              disabled={at === 0}
              onClick={() => setPage(at - 1)}
              aria-label="Halaman sebelumnya"
            >
              <ChevronLeft size={16} /> Sebelumnya
            </Button>
            <span className="small muted pager-at">
              {at + 1} / {pages}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={at >= pages - 1}
              onClick={() => setPage(at + 1)}
              aria-label="Halaman berikutnya"
            >
              Berikutnya <ChevronRight size={16} />
            </Button>
          </div>
        </nav>
      )}
    </>
  );
}
