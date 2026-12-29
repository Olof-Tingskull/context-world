// The sums behind the budget and the analyses. Plain functions of data.spending: { date, category, amount, place }[],
// where amount is öre spent (negative when money came back). Tested in test/calc.test.ts.

const daysIn = (month) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
const sumOf = (rows) => rows.reduce((s, r) => s + r.amount, 0);

/** The months an average is made of: the last `n` that were over before `month`, or else other finished ones. */
function basisFor(months, month, now, n = 3) {
  const over = months.filter((m) => m < now && m !== month).sort();
  const before = over.filter((m) => m < month);
  return (before.length ? before : over).slice(-n);
}

/** Spent so far on each day of a month: index 0 is before the 1st, index 31 the whole month. */
function runningTotal(rows, month) {
  const days = Array(32).fill(0);
  for (const r of rows) if (r.date.startsWith(month)) days[+r.date.slice(8, 10)] += r.amount;
  for (let d = 1; d < 32; d++) days[d] += days[d - 1];
  return days;
}

/** The running total of an average month, or null without months to compare with. */
function typicalTotal(rows, basis) {
  if (!basis.length) return null;
  const all = basis.map((m) => runningTotal(rows, m));
  return all[0].map((_, d) => all.reduce((s, t) => s + t[d], 0) / all.length);
}

/**
 * Where a month stands on `day`, and where it is heading: what is spent, plus what is usually spent after that day.
 * day = 31 for a month that is over, which makes the forecast the real total.
 */
function outlook(rows, month, basis, day) {
  const own = runningTotal(rows, month);
  const typical = typicalTotal(rows, basis);
  const spent = own[31];
  if (!typical || day >= daysIn(month)) return { spent, average: typical && typical[31], usualByNow: typical && typical[day >= daysIn(month) ? 31 : day], forecast: day >= daysIn(month) ? spent : null };
  // Purchases the bank has dated ahead are part of what usually comes, so they are not added on top.
  return { spent, average: typical[31], usualByNow: typical[day], forecast: Math.max(spent, own[day] + Math.max(0, typical[31] - typical[day])) };
}

/** The average of up to `n` months ending with each month: [{ month, spent, mean }]. The running month is not in any mean. */
function rollingMean(rows, months, now, n = 3) {
  const list = [...months].sort().map((month) => ({ month, spent: runningTotal(rows, month)[31] }));
  return list.map((m, i) => {
    const window = list.slice(0, i + 1).filter((x) => x.month < now).slice(-n);
    return { ...m, mean: window.length ? window.reduce((s, x) => s + x.spent, 0) / window.length : null };
  });
}

/** Places by what was spent there, largest first. */
function topPlaces(rows, limit) {
  const places = new Map();
  for (const r of rows) {
    const p = places.get(r.place) ?? { place: r.place, amount: 0, count: 0 };
    p.amount += r.amount;
    if (r.amount > 0) p.count++;
    places.set(r.place, p);
  }
  return [...places.values()].filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, limit);
}

const SIZES = [
  { name: "Under 100 kr", below: 10000 },
  { name: "100–300 kr", below: 30000 },
  { name: "300–1 000 kr", below: 100000 },
  { name: "Över 1 000 kr", below: Infinity },
];
/** Purchases by size: many small ones can weigh more than a few large. */
function bySize(rows) {
  const out = SIZES.map((s) => ({ name: s.name, amount: 0, count: 0 }));
  for (const r of rows) {
    if (r.amount <= 0) continue;
    const size = out[SIZES.findIndex((s) => r.amount < s.below)];
    size.amount += r.amount;
    size.count++;
  }
  return out;
}
