import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Paged } from "../../src/components/ui/paged";

const items = Array.from({ length: 25 }, (_, i) => ({ name: `Bahan ${String(i + 1).padStart(2, "0")}` }));
const list = (rows: { name: string }[]) => (
  <ul>
    {rows.map((r) => (
      <li key={r.name}>{r.name}</li>
    ))}
  </ul>
);
const shown = () => screen.queryAllByRole("listitem").map((li) => li.textContent);

describe("Paged", () => {
  it("shows one page at a time and walks forward and back", () => {
    render(
      <Paged items={items} match={(i, q) => i.name.toLowerCase().includes(q.toLowerCase())}>
        {list}
      </Paged>,
    );
    expect(shown()).toHaveLength(10);
    expect(shown()[0]).toBe("Bahan 01");
    expect(screen.getByText("1–10 dari 25 bahan")).toBeTruthy();
    const back = screen.getByRole("button", { name: "Halaman sebelumnya" }) as HTMLButtonElement;
    expect(back.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Halaman berikutnya" }));
    expect(shown()[0]).toBe("Bahan 11");
    fireEvent.click(screen.getByRole("button", { name: "Halaman berikutnya" }));
    expect(shown()).toEqual(["Bahan 21", "Bahan 22", "Bahan 23", "Bahan 24", "Bahan 25"]);
    expect(screen.getByText("21–25 dari 25 bahan")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Halaman berikutnya" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(back);
    expect(shown()[0]).toBe("Bahan 11");
  });

  it("searches the whole list, goes back to page 1, and says so when nothing fits", () => {
    render(
      <Paged items={items} match={(i, q) => i.name.toLowerCase().includes(q.toLowerCase())}>
        {list}
      </Paged>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Halaman berikutnya" }));
    const box = screen.getByRole("searchbox");
    fireEvent.change(box, { target: { value: "bahan 2" } });
    expect(shown()).toEqual(["Bahan 20", "Bahan 21", "Bahan 22", "Bahan 23", "Bahan 24", "Bahan 25"]);
    expect(screen.queryByRole("navigation")).toBeNull();
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(shown()).toHaveLength(0);
    expect(screen.getByText(/Tidak ada bahan yang cocok/)).toBeTruthy();
  });

  it("has no search box or pager for a short list, and a page size of its own", () => {
    const { rerender } = render(
      <Paged items={items.slice(0, 8)} match={() => true}>
        {list}
      </Paged>,
    );
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(shown()).toHaveLength(8);
    rerender(
      <Paged items={items} size={20}>
        {list}
      </Paged>,
    );
    expect(shown()).toHaveLength(20);
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("returns to page 1 when the outside filter changes", () => {
    const { rerender } = render(
      <Paged items={items} resetKey="a">
        {list}
      </Paged>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Halaman berikutnya" }));
    expect(shown()[0]).toBe("Bahan 11");
    rerender(
      <Paged items={items.slice(0, 22)} resetKey="b">
        {list}
      </Paged>,
    );
    expect(shown()[0]).toBe("Bahan 01");
  });
});
