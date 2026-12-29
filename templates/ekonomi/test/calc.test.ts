// The page's sums (public/calc.js is a plain script, so it is run here and its functions picked out). All data is made up.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../public/calc.js", import.meta.url), "utf8");
const { basisFor, bySize, outlook, rollingMean, topPlaces } = new Function(`${source}; return { basisFor, bySize, outlook, rollingMean, topPlaces };`)();

const row = (date: string, kronor: number, place = "Affären") => ({ date, category: "Mat", amount: kronor * 100, place });
const ROWS = [row("2026-08-31", 900), row("2026-09-05", 100), row("2026-09-25", 300), row("2026-10-05", 300), row("2026-10-30", 500), row("2026-11-04", 250, "Kiosken"), row("2026-11-04", -50, "Kiosken"), row("2026-11-20", 40)];

describe("calc", () => {
  it("averages the months before, and other finished ones when there are none", () => {
    const months = ["2026-08", "2026-09", "2026-10", "2026-11"];
    expect(basisFor(months, "2026-11", "2026-11")).toEqual(["2026-08", "2026-09", "2026-10"]);
    expect(basisFor(months, "2026-11", "2026-11", 2)).toEqual(["2026-09", "2026-10"]);
    expect(basisFor(months, "2026-08", "2026-11")).toEqual(["2026-09", "2026-10"]);
    expect(basisFor(["2026-11"], "2026-11", "2026-11")).toEqual([]);
  });

  it("adds what usually comes later in the month, without counting purchases dated ahead twice", () => {
    const basis = ["2026-09", "2026-10"];
    // Usually 200 kr by the 10th and 600 in all.
    expect(outlook(ROWS, "2026-11", basis, 10)).toEqual({ spent: 24000, average: 60000, usualByNow: 20000, forecast: 60000 });
    expect(outlook([...ROWS, row("2026-11-12", 2000)], "2026-11", basis, 10).forecast).toBe(224000);
  });

  it("does not forecast a month that is over, or without anything to go by", () => {
    expect(outlook(ROWS, "2026-09", ["2026-10"], 31)).toEqual({ spent: 40000, average: 80000, usualByNow: 80000, forecast: 40000 });
    expect(outlook(ROWS, "2026-11", [], 10)).toEqual({ spent: 24000, average: null, usualByNow: null, forecast: null });
  });

  it("keeps the running month out of the rolling mean", () => {
    expect(rollingMean(ROWS, ["2026-11", "2026-10", "2026-09"], "2026-11", 2)).toEqual([
      { month: "2026-09", spent: 40000, mean: 40000 },
      { month: "2026-10", spent: 80000, mean: 60000 },
      { month: "2026-11", spent: 24000, mean: 60000 },
    ]);
  });

  it("ranks places after money back, and sorts purchases by size", () => {
    expect(topPlaces(ROWS, 5)).toEqual([
      { place: "Affären", amount: 214000, count: 6 },
      { place: "Kiosken", amount: 20000, count: 1 },
    ]);
    expect(bySize(ROWS).map((s: { count: number }) => s.count)).toEqual([1, 2, 4, 0]);
  });
});
