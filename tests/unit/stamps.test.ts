import { describe, expect, it } from "vitest";
import { maskPhone, normalizePhone, showPhone, stampRuleText } from "../../src/domain/stamps";

describe("stamp helpers", () => {
  it("normalizes 0812-3456 7890 to 6281234567890", () => {
    expect(normalizePhone("0812-3456 7890")).toBe("6281234567890");
  });
  it("accepts +62, 62 and a bare 8", () => {
    expect(normalizePhone("+62 812 3456 7890")).toBe("6281234567890");
    expect(normalizePhone("6281234567890")).toBe("6281234567890");
    expect(normalizePhone("81234567890")).toBe("6281234567890");
  });
  it("rejects 8 digits, letters and empty", () => {
    for (const bad of ["12345678", "abc", "", "0812 34"]) expect(normalizePhone(bad)).toBeNull();
  });
  it("shows a number for typing back and a masked one for display", () => {
    expect(showPhone("6281234567890")).toBe("0812 3456 7890");
    expect(maskPhone("6281234567890")).toBe("6281••••••890");
  });
  it("reads a card's rule on one line", () => {
    expect(
      stampRuleText({
        earn: "unit",
        step: 0,
        scope: "category",
        category: "beverage",
        itemIds: [],
        onePerBill: true,
        minSpend: 0,
      }),
    ).toBe("1 stamp tiap item · Minuman · maks. 1 per struk");
  });
});
