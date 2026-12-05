import { describe, expect, it } from "vitest";

import { addMonths, lastDay, spanName, thisMonth } from "./months.js";

describe("months", () => {
  it("counts months across years", () => {
    expect(addMonths("2026-11", 2)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-06", -17)).toBe("2025-01");
  });

  it("knows a month's last day, February's in a leap year too", () => {
    expect(lastDay("2026-11")).toBe("2026-11-30");
    expect(lastDay("2026-12")).toBe("2026-12-31");
    expect(lastDay("2028-02")).toBe("2028-02-29");
    expect(lastDay("2026-02")).toBe("2026-02-28");
  });

  it("names a span: one month alone, a range, or from the start", () => {
    expect(spanName({ from: "2026-11", through: "2026-11" })).toBe("Nov 2026");
    expect(spanName({ from: "2026-01", through: "2027-12" })).toBe("Jan 2026 – Dec 2027");
    expect(spanName({ from: "start", through: thisMonth() })).toBe("All time");
    expect(spanName({ from: "start", through: "2020-03" })).toBe("Start – Mar 2020");
  });
});
