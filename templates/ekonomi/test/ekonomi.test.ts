// The app's server functions against an in-memory SQLite. All data is made up.
import { placeName, tree } from "../server/subs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { guessCategory, merchantKey, storeKey } from "../server/categories";
import { approve, ingest, onFile, overview, receipt, reviews, saveBudgets, saveLoan, setBalance, setCategory, setGoods, setSub, setWasted, transactions, undo, updateAccount } from "../server/index";
import { payments, rollForward } from "../server/loan";
import { parseCsv, toDate, toOre } from "../server/parse";
import type { Ctx, IncomingFile } from "../server/types";

let db: DatabaseSync;
let owner: Ctx;
let key: (name: string) => Ctx;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const bind = (p: unknown[] = []) => p.map((v) => (v === undefined ? null : v)) as never[];
  const api = {
    run: async (sql: string, p?: unknown[]) => {
      const r = db.prepare(sql).run(...bind(p));
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    all: async (sql: string, p?: unknown[]) => db.prepare(sql).all(...bind(p)) as never,
    get: async (sql: string, p?: unknown[]) => (db.prepare(sql).get(...bind(p)) ?? null) as never,
  };
  const base = { shared: { db: api }, app: { name: "Ekonomi", slug: "ekonomi", owner: "olle", version: 1 } };
  owner = { ...base, me: { handle: "olle", name: "Olle", db: api }, service: null };
  key = (name) => ({ ...base, me: null, service: { name } });
});

let files = 0;
const file = (kind: IncomingFile["kind"], content: unknown, name = "fil.csv"): IncomingFile => ({
  id: `f${++files}`,
  name,
  kind,
  receivedAt: "2026-12-10T12:00:00.000Z",
  text: kind === "text" ? (content as string) : null,
  data: kind === "text" ? null : content,
});

const HEAD = `* Transaktioner Period 2026-12-01 - 2026-12-05,Skapad 2026-12-10 12:00 CET
Radnummer,Clearingnummer,Kontonummer,Produkt,Valuta,Bokföringsdag,Transaktionsdag,Valutadag,Referens,Beskrivning,Belopp,Bokfört saldo
`;
const line = (n: number, date: string, text: string, amount: string, saldo: string) => `${n},81059,1234567,"Privatkonto",SEK,${date},${date},${date},"${text}","${text}",${amount},${saldo}`;
const SWEDBANK =
  HEAD +
  [
    line(1, "2026-12-05", "WILLYS UPPSALA", "-300.00", "9050.00"),
    line(2, "2026-12-04", "KAFFEBAREN", "-45.00", "9350.00"),
    line(3, "2026-12-04", "KAFFEBAREN", "-45.00", "9395.00"),
    line(4, "2026-12-03", "COOP UPPSALA, VAKSALA", "-560.00", "9440.00"),
    line(5, "2026-12-01", "Startsaldo Swish", "10000.00", "10000.00"),
  ].join("\n");

const reading = (over: Record<string, unknown>) => ({ note: "Test", receipt: null, accounts: [], transactions: [], holdings: [], ...over });
const coopReceipt = (over: Record<string, unknown> = {}) =>
  reading({
    receipt: {
      store: "Coop Uppsala",
      date: "2026-12-03",
      time: "17:20",
      total: 560,
      items: [
        { name: "Lax", quantity: 1, amount: 420, category: "Kött & fisk" },
        { name: "Mjölk", quantity: 2, amount: 140, category: "Mejeri & ägg" },
      ],
      ...over,
    },
  });

describe("parsing", () => {
  it("reads Swedish amounts and dates", () => {
    expect(["1 234,56", "-1234.56", "1.234,56 kr", "−45,00", "1,234.50", "10", "abc", ""].map(toOre)).toEqual([123456, -123456, 123456, -4500, 123450, 1000, null, null]);
    expect(["2026-12-03", "20261203", "3/12/2026", "2026-02-30", "igår"].map(toDate)).toEqual(["2026-12-03", "2026-12-03", "2026-12-03", null, null]);
  });

  it("recognises shops despite bank noise, without matching inside words", () => {
    expect(merchantKey("KORTKÖP 261203 WILLYS UPPSALA 1234")).toBe("willys uppsala");
    expect(storeKey("ICA Supermarket Väst")).toBe("ica");
    expect(guessCategory("ICA NÄRA")).toBe("Mat");
    expect(guessCategory("AMERICAN TOURISTER")).toBeNull();
  });

  it("nets Swish between people instead of calling it income", async () => {
    await onFile(file("text", HEAD + [line(1, "2026-12-02", "+46700000001 Swish skickad", "-500.00", "700.00"), line(2, "2026-12-01", "+46700000002 Swish mottagen", "200.00", "1200.00")].join("\n")), owner);
    expect(await overview({}, owner)).toMatchObject({ income: 0, categories: [{ category: "Swish", amount: 30000 }] });
    expect(["Systembolaget", "Swish Tickster", "ATM HORNSGATAN", "STORA PUB", "BARILLA AB", "MCDSTHLMCENTRALE", "Max Burgers 2010", "Restaurang Max", "T-SNABBEN STOCKH", "7-ELEVEN 123", "RAILWAY"].map(guessCategory)).toEqual(["Alkohol", "Nöje", "Kontanter", "Utekvällar", null, "Casual restaurang", "Casual restaurang", "Casual restaurang", "Kiosk & närbutik", "Kiosk & närbutik", "Hobbyprojekt"]);
  });

  it("reads Avanza exports with semicolons and decimal commas, and explains unknown files", () => {
    const trades = parseCsv("Datum;Konto;Typ av transaktion;Värdepapper/beskrivning;Antal;Kurs;Belopp;Courtage;Valuta;ISIN\n2026-12-01;ISK;Köp;Testbolaget B;10;101,5;-1 016,00;1,00;SEK;SE0000000001");
    expect(trades).toMatchObject({ type: "trades", trades: [{ account: "ISK", type: "Köp", name: "Testbolaget B", quantity: 10, price: 101.5, amount: -101600, fee: 100 }] });
    const pos = parseCsv("Kontonummer;Namn;Kortnamn;Volym;Marknadsvärde;GAV (SEK);Valuta;ISIN\n111;Testfonden;TF;12,5;2 500,00;180,00;SEK;SE0000000002");
    expect(pos).toMatchObject({ type: "positions", positions: [{ name: "Testfonden", quantity: 12.5, value: 250000 }] });
    expect(() => parseCsv("a;b\n1;2")).toThrow(/känner inte igen/);
  });
});

describe("bank exports", () => {
  it("reads Skandia exports, which name the account above the header", async () => {
    const csv = "\ufeffKontonummer;9159-123.456-7;;\r\nPeriod;2026-09-24 - 2026-12-28;;\r\n;;;\r\nBokf. datum;Beskrivning;Belopp;Saldo\r\n2026-11-30;Avibetalning 9152-1111111;-8 832,00;8 442,93\r\n2026-11-25;Insättning OLLE;13 000,00;17 274,93\r\n";
    expect(await onFile(file("text", csv), owner)).toMatchObject({ status: "done", summary: "2 nya av 2 transaktioner" });
    expect(parseCsv(csv)).toMatchObject({ accounts: [{ number: "91591234567", balances: expect.arrayContaining([{ date: "2026-11-30", amount: 844293 }]) }] });
    expect(guessCategory("Avibetalning 9152-1111111")).toBe("Boende");
  });

  it("imports once, however often and in whatever overlap the files come", async () => {
    expect(await onFile(file("text", SWEDBANK), owner)).toMatchObject({ status: "done", summary: "5 nya av 5 transaktioner" });
    const later = HEAD + [line(1, "2026-12-06", "SPOTIFY", "-129.00", "8921.00"), ...SWEDBANK.split("\n").slice(2)].join("\n");
    expect(await onFile(file("text", later), owner)).toMatchObject({ summary: "1 nya av 6 transaktioner" });
    const o = await overview({}, owner);
    expect(o.accounts).toMatchObject([{ name: "Privatkonto 4567", balance: 892100, date: "2026-12-06" }]);
    expect(o.total).toBe(892100);
    expect(o.series.map((s) => s.amount)).toEqual([1000000, 944000, 935000, 905000, 892100]);
    expect(o.todo.gaps).toEqual([]);
    expect(o.categories).toMatchObject([{ category: "Mat", amount: 86000 }, { category: "Abonnemang", amount: 12900 }, { category: "Övrigt", amount: 9000 }]);
  });

  it("adds the missing half when a day was exported before it was over", async () => {
    await onFile(file("text", HEAD + line(1, "2026-12-04", "KIOSKEN", "-100.00", "900.00")), owner);
    await onFile(file("text", HEAD + [line(1, "2026-12-04", "BIOGRAFEN", "-100.00", "800.00"), line(2, "2026-12-04", "KIOSKEN", "-100.00", "900.00")].join("\n")), owner);
    expect((await transactions({ month: "2026-12" }, owner)).map((t) => t.description).sort()).toEqual(["BIOGRAFEN", "KIOSKEN"]);
  });

  it("points out money that moved without a transaction", async () => {
    await onFile(file("text", HEAD + line(1, "2026-12-01", "A", "10.00", "1000.00")), owner);
    await onFile(file("text", HEAD + line(1, "2026-12-05", "B", "-50.00", "900.00")), owner);
    expect((await overview({}, owner)).todo.gaps).toEqual([{ account: "Privatkonto 4567", from: "2026-12-01", to: "2026-12-05", missing: -5000 }]);
  });

  it("does not count transfers between own accounts, and learns categories", async () => {
    await onFile(file("text", HEAD + line(1, "2026-12-02", "Flytt", "-2000.00", "5000.00")), owner);
    await ingest({ accounts: [{ id: "s", name: "Spar", kind: "savings", transactions: [{ date: "2026-12-02", amount: 2000, description: "Insättning" }] }] }, key("bank2"));
    await onFile(file("text", SWEDBANK), owner);
    const o = await overview({ month: "2026-12" }, owner);
    expect(o.income).toBe(1000000);
    expect(o.categories.reduce((a, c) => a + c.amount, 0)).toBe(95000);
    const coffee = (await transactions({ month: "2026-12", search: "kaffe" }, owner)) as unknown as { id: number }[];
    expect(await setCategory({ id: coffee[0]!.id, category: "Casual restaurang" }, owner)).toMatchObject({ changed: 2 });
    await onFile(file("text", HEAD + line(1, "2026-12-07", "KAFFEBAREN", "-50.00", "1.00")), owner);
    expect(await transactions({ month: "2026-12", category: "Casual restaurang" }, owner)).toHaveLength(3);
  });

  it("can sort a single purchase, and leave a returned one out", async () => {
    await onFile(file("text", HEAD + line(1, "2026-12-01", "K*KLARNA", "-300.00", "700.00") + "\n" + line(2, "2026-12-02", "K*KLARNA", "-100.00", "600.00")), owner);
    const rows = (await transactions({ month: "2026-12" }, owner)) as unknown as { id: number; amount: number }[];
    const [returned, kept] = [rows.find((r) => r.amount === -30000)!, rows.find((r) => r.amount === -10000)!];
    expect(await setCategory({ id: returned.id, category: "Räknas inte" }, owner)).toMatchObject({ changed: 1 });
    expect(await setCategory({ id: kept.id, category: "Nöje" }, owner)).toMatchObject({ changed: 1 });
    const o = await overview({ month: "2026-12" }, owner);
    expect(o.categories).toMatchObject([{ category: "Nöje", amount: 10000 }]);
    expect(o.perMonth.at(-1)).toMatchObject({ spent: 10000, income: 0 });
    await setCategory({ id: kept.id, category: "Hobbyprojekt", only: true }, owner);
    await onFile(file("text", HEAD + line(1, "2026-12-03", "K*KLARNA", "-50.00", "550.00")), owner);
    expect(await transactions({ month: "2026-12", category: "Nöje" }, owner)).toHaveLength(1);
  });

  it("opens on the current month", async () => {
    const now = new Date().toISOString().slice(0, 7);
    await onFile(file("text", HEAD + line(1, `${now}-01`, "ICA NARA", "-100.00", "600.00")), owner);
    expect((await overview({}, owner)).month).toBe(now);
    await onFile(file("text", HEAD + line(1, "2026-08-03", "ICA NARA", "-100.00", "700.00") + "\n" + line(2, "2026-09-03", "ICA NARA", "-50.00", "650.00")), owner);
    expect(await overview({}, owner)).toMatchObject({ month: now, months: [now, "2026-09", "2026-08"] });
    expect((await overview({ month: "2026-09" }, owner)).month).toBe("2026-09");
  });

  it("follows the average until a budget is set, and lists the purchases behind the analyses", async () => {
    await onFile(file("text", SWEDBANK), owner);
    const o = await overview({}, owner);
    expect(o.budgets.map((b) => b.amount)).toEqual([null, null, null, null, null, null]);
    // Every kind of spending is in exactly one group.
    expect(o.budgets.flatMap((b) => b.categories).sort()).toEqual(o.allCategories.filter((c) => !["Inkomst", "Överföring", "Räknas inte"].includes(c)).sort());
    expect(o.bankTo).toBe("2026-12-05");
    expect(o.spending).toContainEqual({ date: "2026-12-05", category: "Mat", amount: 30000, place: "Willys Uppsala" });
    await saveBudgets({ amounts: { "Mat hemma": 400000, Resor: 100000 } }, owner);
    await saveBudgets({ amounts: { Resor: null } }, owner);
    expect((await overview({}, owner)).budgets.map((b) => b.amount)).toEqual([400000, null, null, null, null, null]);
    await expect(saveBudgets({ amounts: { "Boende och fast": 1 } }, owner)).rejects.toThrow(/Okänd/);
    await expect(saveBudgets({ amounts: { Resor: 1.5 } }, owner)).rejects.toThrow(/inte ett belopp/);
  });

  it("splits housing into interest, amortization and the rest, and takes the user's own subcategories", async () => {
    await onFile(file("text", HEAD + line(1, "2026-10-30", "AVIBETALNING 9152", "-4500.00", "9000.00") + "\n" + line(2, "2026-10-29", "TESTFORENINGEN", "-1500.00", "13500.00") + "\n" + line(3, "2026-10-02", "GJENSIDIGE", "-111.00", "15000.00") + "\n" + line(4, "2026-10-01", "SAS 1", "-900.00", "15111.00") + "\n" + line(5, "2026-09-01", "SAS 2", "-100.00", "16011.00")), owner);
    const account = (await overview({}, owner)).accounts[0]!.id;
    const loan = (await setBalance({ name: "Bolån", kind: "loan", date: "2026-09-30", amount: 100_000_000 }, owner)).id;
    await saveLoan({ accountId: loan, from: "2026-09-30", rate: 3, amortization: 200_000, payDay: 30, fromAccount: account, start: { date: "2026-09-30", amount: 100_000_000 } }, owner);
    const rows = (await transactions({ month: "2026-10" }, owner)) as unknown as { id: number; description: string; sub: string }[];
    const row = (text: string) => rows.find((r) => r.description.startsWith(text))!;
    expect([row("AVI").sub, row("GJEN").sub, row("TEST").sub]).toEqual(["Ränta och Amortering", "Försäkring", ""]);
    await setCategory({ id: row("TEST").id, category: "Boende" }, owner);
    const parts = async (category: string, month = "2026-10") => (await overview({ month }, owner)).categories.find((c) => c.category === category)!.parts;
    expect(await parts("Boende")).toEqual([{ name: "Ränta", amount: 250_000 }, { name: "Amortering", amount: 200_000 }, { name: "Försäkring", amount: 11_100 }, { name: "Ej uppdelat", amount: 150_000 }]);
    await setSub({ id: row("TEST").id, sub: "  Avgift " }, owner);
    expect((await parts("Boende"))[2]).toEqual({ name: "Avgift", amount: 150_000 });

    expect(await parts("Resor")).toEqual([]);
    await setSub({ id: row("SAS").id, sub: "Skidresa", only: true }, owner);
    expect(await parts("Resor")).toEqual([{ name: "Skidresa", amount: 90_000 }]);
    expect(await parts("Resor", "2026-09")).toEqual([]);
    await setSub({ id: row("SAS").id, sub: "Skidresa > Flyg>Ut", only: true }, owner);
    expect(await parts("Resor")).toEqual([{ name: "Skidresa", amount: 90_000, parts: [{ name: "Flyg", amount: 90_000, parts: [{ name: "Ut", amount: 90_000 }] }] }]);
    expect(((await transactions({ month: "2026-10", category: "Resor" }, owner)) as unknown as { sub: string }[])[0]!.sub).toBe("Skidresa › Flyg › Ut");
    // A subcategory belongs to its category.
    await setCategory({ id: row("SAS").id, category: "Nöje", only: true }, owner);
    expect(await parts("Nöje")).toEqual([]);
    await expect(setSub({ id: row("SAS").id, sub: "x".repeat(41) }, owner)).rejects.toThrow(/40 tecken/);
  });

  it("counts restaurants as nice ones unless they are known to be casual, and divides them by place", async () => {
    expect(["Restaurang Max", "KEBAB HUSET", "HILLYDAY RESTAUR", "Bistro Nord", "ESPRESSO HOUSE"].map(guessCategory)).toEqual(["Casual restaurang", "Casual restaurang", "Fin restaurang", "Fin restaurang", "Casual restaurang"]);
    expect(["MCDSTHLMCENTRALE", "McDonalds 752000", "MaxBurgers", "Max Burgers 2010", "ANGELOSSTOCKHOLM", "Zettle_*Corella", "SumUp *EL CAFET", "Foodora AB", "Hörnan Bar & Kök · Swish Hörnan", "VETE-KATTEN CONT"].map(placeName)).toEqual(["McDonald's", "McDonald's", "Max", "Max", "Angelos", "Corella", "El Cafet", "Foodora", "Hörnan Bar & Kök", "Vete-Katten Cont"]);
    await onFile(file("text", HEAD + line(1, "2026-10-30", "MCDSTHLMCENTRALE", "-100.00", "900.00") + "\n" + line(2, "2026-10-29", "McDonalds 752000", "-50.00", "1000.00") + "\n" + line(3, "2026-10-02", "RESTAURANG TEST", "-400.00", "1050.00")), owner);
    const find = async (category: string) => (await overview({ month: "2026-10" }, owner)).categories.find((c) => c.category === category);
    expect((await find("Casual restaurang"))!.parts).toEqual([{ name: "McDonald's", amount: 15000 }]);
    expect((await find("Fin restaurang"))!.parts).toEqual([{ name: "Restaurang Test", amount: 40000 }]);
    // Saying so once puts the place on the casual list.
    const [row] = (await transactions({ month: "2026-10", category: "Fin restaurang" }, owner)) as unknown as { id: number }[];
    await setCategory({ id: row!.id, category: "Casual restaurang" }, owner);
    expect(await find("Fin restaurang")).toBeUndefined();
  });

  it("puts what stops halfway down the levels in a rest of its own", () => {
    expect(tree([{ path: ["A"], amount: 100 }, { path: ["A", "B", "C"], amount: 300 }, { path: ["D"], amount: 500 }])).toEqual([
      { name: "D", amount: 500 },
      { name: "A", amount: 400, parts: [{ name: "B", amount: 300, parts: [{ name: "C", amount: 300 }] }, { name: "Ej uppdelat", amount: 100 }] },
    ]);
  });

  it("stamps a purchase as unnecessary without changing its category", async () => {
    await onFile(file("text", HEAD + line(1, "2026-12-01", "K*KLARNA", "-300.00", "700.00") + "\n" + line(2, "2026-12-02", "ICA NARA", "-100.00", "600.00")), owner);
    const rows = (await transactions({ month: "2026-12" }, owner)) as unknown as { id: number; amount: number; wasted: number }[];
    expect(rows.map((r) => r.wasted)).toEqual([0, 0]);
    const id = rows.find((r) => r.amount === -30000)!.id;
    await setWasted({ id, wasted: true }, owner);
    await setWasted({ id, wasted: true }, owner);
    expect(await transactions({ month: "2026-12", wasted: true }, owner)).toMatchObject([{ id, category: "Shopping", wasted: 1 }]);
    const o = await overview({ month: "2026-12" }, owner);
    expect(o.wasted).toEqual({ amount: 30000, count: 1 });
    expect(o.categories.reduce((a, c) => a + c.amount, 0)).toBe(40000);
    await setWasted({ id, wasted: false }, owner);
    expect((await overview({ month: "2026-12" }, owner)).wasted).toEqual({ amount: 0, count: 0 });
    await expect(setWasted({ id: 9999, wasted: true }, owner)).rejects.toThrow(/finns inte/);
  });

  it("asks for the account when the file does not name it, and can be taken back", async () => {
    const f = file("text", "Datum;Text;Belopp\n2026-12-01;Hyra;-5000,00\n2026-12-02;Lön;30 000,00");
    expect(await onFile(f, owner)).toMatchObject({ status: "review" });
    const [r] = (await reviews({}, owner)).reviews;
    expect(r!.targets).toEqual([{ label: "Okänt konto", accountId: null, kind: "bank" }]);
    await expect(approve({ id: f.id, keep: { accounts: [], transactions: [0, 1], holdings: [] } }, owner)).rejects.toThrow(/Välj konto/);
    await approve({ id: f.id, accounts: { "Okänt konto": { name: "Skandia", kind: "bank" } }, keep: { accounts: [], transactions: [0, 1], holdings: [] } }, owner);
    expect(await transactions({ month: "2026-12" }, owner)).toHaveLength(2);
    await undo({ id: f.id }, owner);
    expect(await transactions({ month: "2026-12" }, owner)).toHaveLength(0);
    expect(await onFile(f, owner)).toMatchObject({ status: "review" });
  });
});

describe("receipts", () => {
  it("links to the card purchase whichever comes first, and estimates purchases without one", async () => {
    const f = file("image", coopReceipt(), "kvitto.jpg");
    expect(await onFile(f, owner)).toMatchObject({ status: "done", summary: "Coop Uppsala, 560,00 kr, 2 varor, väntar på kortköpet" });
    await onFile(file("text", SWEDBANK), owner);
    const o = await overview({ month: "2026-12" }, owner);
    expect(o.todo.waitingReceipts).toEqual([]);
    // Coop is measured (560 kr); Willys (300 kr) has no receipt and is spread like the Coop receipt, 3:1.
    expect(o.groceries).toEqual({
      purchases: 2,
      withReceipt: 1,
      unknown: 0,
      rows: [
        { category: "Kött & fisk", measured: 42000, estimated: 22500 },
        { category: "Mejeri & ägg", measured: 14000, estimated: 7500 },
      ],
    });
    expect(o.categories.find((c) => c.category === "Mat")!.parts).toEqual([
      // The estimate reaches the groups, but no item is made up.
      { name: "Kött & fisk", amount: 64500, parts: [{ name: "Fisk", amount: 64500, parts: [{ name: "Lax", amount: 42000, item: "Lax" }, { name: "Uppskattat, utan kvitto", amount: 22500 }] }] },
      { name: "Mejeri & ägg", amount: 21500, parts: [{ name: "Mjölk", amount: 21500, parts: [{ name: "Mjölk", amount: 14000, item: "Mjölk" }, { name: "Uppskattat, utan kvitto", amount: 7500 }] }] },
    ]);
    // The user can put an item anywhere, at any depth, and get the rules back.
    const food = async () => (await overview({ month: "2026-12" }, owner)).categories.find((c) => c.category === "Mat")!.parts;
    await setGoods({ name: "MJÖLK", path: " Dryck >Vitt›Från ko " }, owner);
    expect((await food())[1]).toEqual({ name: "Dryck", amount: 21500, parts: [{ name: "Vitt", amount: 21500, parts: [{ name: "Från ko", amount: 21500, parts: [{ name: "Mjölk", amount: 14000, item: "Mjölk" }, { name: "Uppskattat, utan kvitto", amount: 7500 }] }] }] });
    await setGoods({ name: "Mjölk", path: "" }, owner);
    expect((await food())[1]!.name).toBe("Mejeri & ägg");
    expect(await receipt({ id: f.id }, owner)).toMatchObject({ store: "Coop Uppsala", items: [{ name: "Lax", amount: 42000 }, { name: "Mjölk" }] });
    expect(await onFile(file("image", coopReceipt(), "samma igen.jpg"), owner)).toMatchObject({ summary: expect.stringContaining("fanns redan") });
  });

  it("recognises a photo without the shop's name by its amount and time", async () => {
    await onFile(file("text", SWEDBANK), owner);
    const nameless = coopReceipt() as unknown as { receipt: Record<string, unknown> };
    nameless.receipt.store = "Skanstull";
    expect(await onFile(file("image", nameless, "foto.jpg"), owner)).toMatchObject({ summary: expect.stringContaining("kopplat till kortköpet") });
    expect(await onFile(file("image", coopReceipt(), "samma.jpg"), owner)).toMatchObject({ summary: expect.stringContaining("fanns redan") });
  });

  it("estimates a chain by itself only when it has enough receipts to say what is usual", async () => {
    const one = (store: string, day: number, category: string) =>
      onFile(file("image", { note: "", receipt: { store, date: `2026-12-0${day}`, time: `10:0${day}`, total: 100, items: [{ name: "Vara", quantity: 1, amount: 100, category }] }, accounts: [], transactions: [], holdings: [] }), owner);
    await onFile(file("text", HEAD + line(1, "2026-12-20", "ICA NARA", "-300.00", "700.00") + "\n" + line(2, "2026-12-20", "LIDL 1", "-60.00", "1000.00")), owner);
    await one("ICA Nära", 1, "Godis & snacks");
    await one("Lidl", 2, "Bröd");
    const rows = async () => Object.fromEntries((await overview({ month: "2026-12" }, owner)).groceries.rows.map((r) => [r.category, r.estimated]));
    expect(await rows()).toEqual({ "Godis & snacks": 18000, Bröd: 18000 });
    // Odd things are not expected elsewhere.
    await one("Lidl", 7, "Övrigt");
    expect(await rows()).toEqual({ "Godis & snacks": 18000, Bröd: 18000 });
    for (const day of [3, 4, 5, 6]) await one("ICA Nära", day, "Godis & snacks");
    expect(await rows()).toEqual({ "Godis & snacks": 35000, Bröd: 1000 });
  });

  it("counts buffet lunches from grocery shops as eating out, and lets the user move them back", async () => {
    await onFile(file("text", HEAD + line(1, "2026-12-03", "HEMKOP STOCKHOLM", "-100.00", "800.00") + "\n" + line(2, "2026-12-02", "HEMKOP STOCKHOLM", "-100.00", "900.00") + "\n" + line(3, "2026-12-01", "COOP 1", "-50.00", "1000.00")), owner);
    const lunch = (day: number, buffet: number) =>
      onFile(file("image", { note: "", receipt: { store: "Hemköp City", date: `2026-12-0${day}`, time: "12:00", total: 100, items: [{ name: "BUFFEMAT", quantity: null, amount: buffet, category: "Färdigmat" }, { name: "Läsk", quantity: 1, amount: 100 - buffet, category: "Dryck" }] }, accounts: [], transactions: [], holdings: [] }), owner);
    await lunch(3, 80);
    await lunch(2, 40);
    const o = await overview({ month: "2026-12" }, owner);
    expect(o.categories.find((c) => c.category === "Casual restaurang")).toMatchObject({ amount: 10000, parts: [{ name: "Hemköp-buffé", amount: 10000 }] });
    // Only the receipt that is still groceries is used to estimate Coop: 40 % and 60 % of 50 kr.
    expect(o.groceries.rows).toEqual([{ category: "Dryck", measured: 6000, estimated: 3000 }, { category: "Färdigmat", measured: 4000, estimated: 2000 }]);
    const [row] = (await transactions({ month: "2026-12", category: "Casual restaurang" }, owner)) as unknown as { id: number }[];
    await setCategory({ id: row!.id, category: "Mat", only: true }, owner);
    expect(await transactions({ month: "2026-12", category: "Casual restaurang" }, owner)).toHaveLength(0);
  });

  it("holds receipts that do not add up until the user confirms the total", async () => {
    const f = file("image", coopReceipt({ total: 600 }));
    expect(await onFile(f, owner)).toMatchObject({ status: "review", summary: "Coop Uppsala: Varorna blir 560.00 kr men totalsumman är 600.00 kr." });
    expect((await overview({}, owner)).todo.reviews).toBe(1);
    await approve({ id: f.id, receipt: { store: "Coop", date: "2026-12-03", total: 60000 } }, owner);
    expect(await receipt({ id: f.id }, owner)).toMatchObject({ total: 60000, items: [{}, {}, { name: "Ej avläst", amount: 4000 }] });
    await expect(approve({ id: f.id }, owner)).rejects.toThrow(/redan granskad/);
  });
});

describe("screenshots", () => {
  it("wait for review, suggest the account and flag purchases that exist", async () => {
    await onFile(file("text", SWEDBANK), owner);
    const f = file(
      "image",
      reading({
        accounts: [
          { name: "Privatkonto", digits: "456-7", balance: 9000, kind: "bank" },
          { name: "Bolån", digits: null, balance: 1500000, kind: "loan" },
        ],
        transactions: [
          { account: "Privatkonto", date: "2026-12-06", description: "Willys", amount: -300 },
          { account: "Privatkonto", date: null, description: "Bion", amount: -160 },
        ],
      }),
      "skärm.png",
    );
    expect(await onFile(f, owner)).toMatchObject({ status: "review", summary: "2 saldon, 2 transaktioner att granska" });
    expect((await overview({}, owner)).total).toBe(905000);
    const { reviews: list } = await reviews({}, owner);
    expect(list[0]!.targets).toEqual([{ label: "Privatkonto", accountId: "bank:810591234567", kind: "bank" }, { label: "Bolån", accountId: null, kind: "loan" }]);
    expect(list[0]!.draft.transactions).toMatchObject([{ exists: true }, { exists: false, date: "2026-12-10" }]);
    await approve({ id: f.id, accounts: { Privatkonto: { id: "bank:810591234567" }, Bolån: { name: "Bolån", kind: "loan" } }, keep: { accounts: [0, 1], transactions: [1], holdings: [] } }, owner);
    const o = await overview({}, owner);
    // The debt counts against the total.
    expect(o.total).toBe(900000 - 150000000);
    // Before the screenshot the loan counts with its first known debt.
    expect(o.series[0]).toEqual({ date: "2026-12-01", amount: 1000000 - 150000000 });
    expect(o.series[o.series.length - 1]).toEqual({ date: "2026-12-10", amount: 900000 - 150000000 });
  });

  it("says so when a picture has nothing to do with money", async () => {
    await expect(onFile(file("image", reading({ note: "En katt" })), owner)).rejects.toThrow(/En katt/);
  });
});

describe("loans", () => {
  const plan = { account_id: "l", start_date: "2026-09-30", start_amount: 100_000_000, pay_day: 30, from_account: null };
  const terms = [{ from_date: "2026-09-30", rate: 300, amortization: 200_000 }];

  it("charges a twelfth of the yearly interest in whole kronor, on the last day of short months", () => {
    const p = payments(plan, terms, [], "2027-02-28");
    expect(p.map((x) => x.date)).toEqual(["2026-10-30", "2026-11-30", "2026-12-30", "2027-01-30", "2027-02-28"]);
    expect(p[0]).toEqual({ date: "2026-10-30", interest: 250_000, amortization: 200_000, total: 450_000, left: 99_800_000 });
    expect(p[1]).toMatchObject({ interest: 249_500, left: 99_600_000 });
  });

  it("follows new terms from their date, real debts on the way, and stops when paid", () => {
    const changed = payments(plan, [...terms, { from_date: "2026-11-15", rate: 600, amortization: 0 }], [{ date: "2026-11-01", amount: 50_000_000 }], "2026-11-30");
    expect(changed).toMatchObject([{ total: 450_000 }, { interest: 250_000, amortization: 0, left: 50_000_000 }]);
    expect(payments({ ...plan, start_amount: 300_000 }, terms, [], "2027-12-31").map((x) => x.left)).toEqual([100_000, 0]);
  });

  it("works out the account a loan is paid from, until its real figures come", async () => {
    const skandia = (rows: string) => `Kontonummer;9159-123.456-7;;\nBokf. datum;Beskrivning;Belopp;Saldo\n${rows}`;
    await onFile(file("text", skandia("2026-09-30;Avibetalning;-4 500,00;1 000,00")), owner);
    await onFile(file("text", HEAD + line(1, "2026-10-26", "1234567 Överföring", "-5000.00", "3000.00") + "\n" + line(2, "2026-10-01", "Start", "8000.00", "8000.00")), owner);
    const loan = (await setBalance({ name: "Bolån", kind: "loan", date: "2026-10-01", amount: 100_000_000 }, owner)).id;
    await saveLoan({ accountId: loan, from: "2026-09-30", rate: 3, amortization: 200_000, payDay: 30, fromAccount: "bank:91591234567", start: { date: "2026-09-30", amount: 100_000_000 } }, owner);
    const { all } = owner.shared.db;
    const computed = () => all("select account_id, date, amount, category from transactions where source = 'computed' and date <= '2026-11-30' order by date, amount");
    await rollForward(owner.shared.db, "2026-11-30");
    expect(await computed()).toEqual([
      { account_id: "bank:91591234567", date: "2026-10-26", amount: 500_000, category: "Överföring" },
      { account_id: "bank:91591234567", date: "2026-10-30", amount: -450_000, category: "Boende" },
      { account_id: "bank:91591234567", date: "2026-11-30", amount: -449_500, category: "Boende" },
    ]);
    const balance = async (id: string) => (await all<{ amount: number }>("select amount from balances where account_id = ? and date <= '2026-11-30' order by date desc limit 1", [id]))[0]!.amount;
    expect([await balance("bank:91591234567"), await balance(loan)]).toEqual([100_000 + 500_000 - 450_000 - 449_500, -99_600_000]);
    // The transfer itself is neither spending nor income, and running again changes nothing.
    expect(await all("select category from transactions where description like '1234567%'")).toEqual([{ category: "Överföring" }]);
    const ids = await all("select id from transactions where source = 'computed'");
    await rollForward(owner.shared.db, "2026-11-30");
    expect(await all("select id from transactions where source = 'computed'")).toEqual(ids);

    await onFile(file("text", skandia("2026-10-30;Avibetalning;-4 500,00;1 500,00\n2026-10-26;Insättning;5 000,00;6 000,00")), owner);
    await rollForward(owner.shared.db, "2026-11-30");
    expect(await computed()).toMatchObject([{ date: "2026-11-30", amount: -449_500 }]);
    expect(await balance("bank:91591234567")).toBe(150_000 - 449_500);
  });

  it("keeps a loan without terms as it is, and checks what is typed", async () => {
    const { id } = await setBalance({ name: "Familjen", kind: "loan", date: "2026-12-01", amount: 40_000_000 }, owner);
    await setBalance({ name: "Lägenhet", kind: "home", date: "2026-12-01", amount: 200_000_000 }, owner);
    expect(await overview({}, owner)).toMatchObject({ total: 160_000_000, loans: [] });
    await expect(setBalance({ name: "familjen", kind: "loan", date: "2026-12-01", amount: 1 }, owner)).rejects.toThrow(/redan ett konto/);
    await expect(saveLoan({ accountId: id, from: "2026-12-01", rate: 99, amortization: 0, payDay: 1, fromAccount: null }, owner)).rejects.toThrow(/räntan/);
  });
});

describe("collectors and access", () => {
  it("lets a key deliver to the account a CSV created, but not to another key's", async () => {
    await onFile(file("text", SWEDBANK), owner);
    const delivery = {
      accounts: [{ id: "x", name: "Privatkonto", number: "8105-9, 123 456-7", balance: { date: "2026-12-06", amount: 8921 }, transactions: [{ date: "2026-12-05", amount: -300, description: "Willys Uppsala Kortköp" }, { date: "2026-12-06", amount: -129, description: "Spotify" }] }],
    };
    expect(await ingest(delivery, key("swedbank"))).toEqual({ newTransactions: 1, balances: 1, holdings: 0 });
    expect(await ingest(delivery, key("swedbank"))).toMatchObject({ newTransactions: 0 });
    await expect(ingest(delivery, key("iphone"))).rejects.toThrow(/delivered by swedbank/);
    await expect(ingest({ accounts: [{ id: "y", name: "Y", transactions: [{ date: "igår", amount: 1, description: "" }] }] }, key("swedbank"))).rejects.toThrow(/transactions\[0\] needs date/);
    expect((await overview({}, owner)).todo.gaps).toEqual([]);
  });

  it("shows nothing to anyone but the owner, and nothing to keys", async () => {
    const guest: Ctx = { ...owner, me: { ...owner.me!, handle: "gast" } };
    for (const ctx of [guest, key("swedbank")]) {
      for (const fn of [overview, reviews, transactions, undo, approve, setCategory, setSub, setWasted, receipt, updateAccount, setBalance, saveLoan, saveBudgets]) {
        await expect((fn as (a: unknown, c: Ctx) => Promise<unknown>)({ month: "2026-12", id: "x" }, ctx)).rejects.toThrow(/Bara ägaren/);
      }
    }
    await expect(onFile(file("text", SWEDBANK), guest)).rejects.toThrow(/Bara ägaren/);
    await expect(ingest({}, owner)).rejects.toThrow(/service key/);
  });
});
