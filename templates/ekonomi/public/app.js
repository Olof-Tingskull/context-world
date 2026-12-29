"use strict";
const $ = (id) => document.getElementById(id);
const root = $("app");
const dialog = $("dialog");
const tip = $("tip");

// --- small helpers -----------------------------------------------------------------------------

/** h("p", { class: "x", onclick: fn }, "text", node): text is always set as text, never as HTML. */
function h(tag, props, ...children) {
  const svg = ["svg", "g", "path", "line", "rect", "circle", "text"].includes(tag);
  const el = svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (["value", "checked", "disabled", "selected"].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}
const whole = new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const kr = (ore) => `${whole.format(Math.round(ore / 100) || 0)} kr`;
const krExact = (ore) => `${exact.format(ore / 100)} kr`;
const day = (iso) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("sv-SE", { day: "numeric", month: "short", ...(iso.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: "numeric" }) });
const monthName = (m, style = "long") => {
  const s = new Date(`${m}-15T12:00:00`).toLocaleDateString("sv-SE", { month: style, ...(style === "long" ? { year: "numeric" } : {}) });
  return s[0].toUpperCase() + s.slice(1);
};
/** A line icon from icons.js. It is always beside a text or a label, so screen readers skip it. */
const icon = (name) => h("svg", { class: "icon", viewBox: "0 0 24 24", "aria-hidden": "true" }, ICONS[name].map(([tag, props]) => h(tag, props)));
const KINDS = { bank: "Bankkonto", savings: "Sparkonto", isk: "ISK / depå", home: "Bostad", loan: "Lån" };
function showTip(e, text) {
  tip.textContent = text;
  tip.hidden = false;
  const box = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, e.clientX + 12))}px`;
  tip.style.top = `${Math.max(8, e.clientY - box.height - 12)}px`;
}
const hideTip = () => (tip.hidden = true);
const hover = (text) => ({ onpointermove: (e) => showTip(e, text), onpointerleave: hideTip });

// --- state -------------------------------------------------------------------------------------

let data = null;
let files = [];
let month = null;
let filter = { category: "", search: "", wasted: false };
let onlyOne = false;
const opened = new Set(); // categories and levels below them that are unfolded, as "Mat > Dryck"
const allParts = new Set(); // levels that show every part, not just the largest
let message = null;
let polling = null;
let loadedAt = 0;

/** The overview is one page with three parts to jump between; the purchases have a page of their own. */
const PLACES = [
  { id: "manaden", name: "Månaden", icon: "chart-pie" },
  { id: "analys", name: "Analys", icon: "chart-line" },
  { id: "kapital", name: "Kapital", icon: "landmark" },
  { id: "kop", name: "Köp", icon: "receipt-text" },
];
const placeNow = () => (PLACES.find((p) => `#${p.id}` === location.hash) ?? PLACES[0]).id;
let scope = "Allt"; // the group of categories the analyses are about
let show = "month"; // what the categories show: month, mean or year

async function load() {
  data = await sys.call("overview", month ? { month } : {});
  month = data.month;
  loadedAt = Date.now();
  render();
}

function fail(err) {
  if (err.code === "LOGIN_REQUIRED") return sys.login();
  message = err.message;
  if (data) render();
  else root.replaceChildren(h("section", { class: "empty" }, h("h2", {}, "Det gick inte att öppna"), h("p", { class: "muted" }, err.message), h("button", { class: "primary", onclick: () => location.reload() }, "Försök igen")));
}

// --- uploads -----------------------------------------------------------------------------------

/** Files sent since the page was opened: id -> name. Their progress is shown until they are done. */
const sent = new Map();

/** Files on their way: phones drop the connection, so a few go at a time and each group is tried again. */
const uploading = { waiting: [], total: 0, busy: false };
let unsent = []; // files that did not get through; they can be sent again from the page
const GROUP = 3;
const PAUSES = [1000, 3000, 8000];
const REFUSED = ["INVALID", "TOO_LARGE", "FORBIDDEN", "UNAUTHORIZED"]; // trying again does not help

async function sendGroup(group) {
  for (let i = 0; ; i++) {
    let timer;
    try {
      const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error("Uppladdningen tog för lång tid.")), 90000)));
      // The app itself skips what it has already saved, so sending a file again also restores a removed import.
      return await Promise.race([sys.upload(group, { again: true }), late]);
    } catch (err) {
      if (i >= PAUSES.length || REFUSED.includes(err.code)) throw err;
    } finally {
      clearTimeout(timer);
    }
    await new Promise((r) => setTimeout(r, PAUSES[i]));
  }
}

async function upload(list) {
  if (!list.length) return;
  message = null;
  uploading.waiting.push(...list);
  uploading.total += list.length;
  render();
  if (uploading.busy) return;
  uploading.busy = true;
  const errors = [];
  while (uploading.waiting.length) {
    const group = uploading.waiting.slice(0, GROUP);
    try {
      for (const f of await sendGroup(group)) {
        if (f.error) errors.push(f.error);
        if (f.id) sent.set(f.id, f.name);
      }
    } catch (err) {
      const refused = REFUSED.includes(err.code);
      if (refused) errors.push(err.message);
      if (!refused || group.length > 1) unsent.push(...group);
    }
    uploading.waiting.splice(0, group.length);
    render();
  }
  uploading.busy = false;
  uploading.total = 0;
  if (errors.length) message = errors.join("\n");
  files = await sys.files().catch(() => files);
  render();
  poll();
}

const uploadCard = () =>
  uploading.total
    ? h("section", { class: "todo", role: "status" }, h("p", {}, `Laddar upp ${uploading.total - uploading.waiting.length} av ${uploading.total}. Låt sidan vara öppen.`))
    : unsent.length
      ? h(
          "section",
          { class: "todo", role: "alert" },
          h("div", { class: "row" }, h("p", { class: "grow" }, unsent.length === 1 ? "1 fil kom inte fram." : `${unsent.length} filer kom inte fram.`), h("button", { class: "primary", onclick: () => upload(unsent.splice(0)) }, "Försök igen")),
        )
      : null;

function poll() {
  clearTimeout(polling);
  polling = setTimeout(async () => {
    try {
      files = await sys.files();
    } catch {
      return poll();
    }
    if (files.some((f) => sent.has(f.id) && f.status === "queued")) {
      render();
      poll();
    } else load().catch(fail);
  }, 1500);
}

for (const id of ["picker", "camera"]) {
  $(id).addEventListener("change", (e) => {
    upload(e.target.files);
    e.target.value = "";
  });
}
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $("drop").hidden = false;
});
addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) $("drop").hidden = true;
});
addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $("drop").hidden = true;
  upload(e.dataTransfer.files);
});
addEventListener("paste", (e) => {
  if (e.clipboardData && e.clipboardData.files.length) upload(e.clipboardData.files);
});

// --- the page ----------------------------------------------------------------------------------

const card = (title, extra, ...body) => h("section", {}, h("header", {}, h("h2", {}, title), extra), ...body);
const uploadButton = () => h("button", { class: "primary", onclick: () => $("picker").click() }, icon("upload"), "Lägg till filer");
/** Opens the camera; shown on phones and tablets only (style.css). */
const cameraButton = () => h("button", { class: "camera", onclick: () => $("camera").click() }, icon("camera"), h("span", {}, "Fota kvitto"));

/** The bar at the top. On phones its places and the camera move to the bottom of the screen. */
function renderBar() {
  $("bar").replaceChildren(
    h("a", { class: "brand", href: "#manaden" }, h("img", { src: "icons/icon.svg", alt: "", width: 28, height: 28 }), "Ekonomi"),
    h("nav", { "aria-label": "Delar av sidan" }, PLACES.map((p) => h("a", { href: `#${p.id}`, id: `to-${p.id}`, onclick: () => p.id === placeNow() && goTo(p.id) }, icon(p.icon), h("span", {}, p.name))), cameraButton()),
    uploadButton(),
  );
  markPlace();
}

function goTo(id) {
  const el = $(id);
  scrollTo(0, id === "manaden" || !el ? 0 : el.offsetTop - $("bar").offsetHeight - 20);
}

/** Marks the part of the page that is being read. */
function markPlace() {
  const parts = ["manaden", "analys", "kapital"].map($).filter(Boolean);
  const end = scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
  const now = $("kop") ? "kop" : (end && scrollY > 0 ? parts[parts.length - 1] : parts.filter((el) => el.offsetTop <= scrollY + innerHeight / 3).pop())?.id;
  for (const p of PLACES) p.id === now ? $(`to-${p.id}`)?.setAttribute("aria-current", "true") : $(`to-${p.id}`)?.removeAttribute("aria-current");
}
addEventListener("scroll", markPlace, { passive: true });

const part = (id, title, extra, ...body) => h("div", { id, class: "chapter" }, h("header", {}, h("h2", {}, title), extra), ...body);

function overviewPage(d) {
  return [
    d.months.length > 0 && monthPart(d),
    todoCard(d.todo),
    d.months.length > 0 && part("analys", "Analys", null, scopePicker(d), ...analyses(d)),
    capitalPart(d),
    d.imports.length > 0 && importsCard(d.imports),
  ];
}

function render() {
  const scroll = scrollY;
  const d = data;
  root.removeAttribute("aria-busy");
  const empty = !d.accounts.length && !d.holdings.length && !d.imports.length && !d.todo.waitingReceipts.length && !d.todo.reviews;
  renderBar();
  root.replaceChildren(
    ...[
      message && h("section", { class: "todo row", role: "alert" }, h("p", { class: "grow", style: { whiteSpace: "pre-line" } }, message), h("button", { onclick: () => ((message = null), render()) }, "Stäng")),
      uploadCard(),
      progress(),
      ...(empty
        ? [
            h(
              "section",
              { class: "empty" },
              h("h2", {}, "Börja med en export från banken"),
              h("p", { class: "muted" }, "Ladda ner transaktionerna som CSV från Swedbank eller Avanza och släpp filen här. Skärmbilder av saldon och foton av kvitton fungerar också. Samma fil kan läggas in flera gånger utan att något räknas dubbelt."),
              uploadButton(),
            ),
          ]
        : placeNow() === "kop"
          ? [d.months.length > 0 && transactionsPage()]
          : overviewPage(d)),
    ].filter(Boolean),
  );
  scrollTo(0, scroll);
  markPlace();
}

addEventListener("hashchange", () => {
  if (!data) return;
  render();
  goTo(placeNow());
});

// An app on the home screen has no reload button: fetch again when it comes back after a while.
addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && data && !dialog.open && !uploading.busy && Date.now() - loadedAt > 60000) load().catch(fail);
});

function progress() {
  const list = files.filter((f) => sent.has(f.id));
  if (!list.length) return null;
  const text = (f) => (f.status === "queued" ? "Läser…" : f.status === "error" ? f.error : ((f.result && f.result.summary) || "Klar"));
  return card(
    "Dina filer",
    list.every((f) => f.status !== "queued") && h("button", { class: "link small", onclick: () => (sent.clear(), render()) }, "Dölj"),
    h("ul", { class: "list", "aria-live": "polite" }, list.map((f) => h("li", {}, h("div", { class: "clip" }, f.name), h("div", { class: `small ${f.status === "error" ? "bad" : "muted"}` }, text(f))))),
  );
}

function todoCard(t) {
  const items = [];
  if (t.reviews) items.push(h("li", { class: "row" }, h("div", { class: "grow" }, t.reviews === 1 ? "En inläsning väntar på att du granskar den" : `${t.reviews} inläsningar väntar på att du granskar dem`), h("button", { class: "primary", onclick: () => openReview().catch(fail) }, "Granska")));
  for (const g of t.gaps) items.push(h("li", {}, `${g.account}: ${kr(Math.abs(g.missing))} saknar förklaring mellan ${day(g.from)} och ${day(g.to)}`, h("div", { class: "small muted" }, "Saldot stämmer inte med transaktionerna. Exportera perioden igen från banken.")));
  const missing = t.missingReceipts;
  if (missing.length) {
    const list = missing.map((m) => h("li", { class: "row small" }, h("div", { class: "grow clip" }, m.description), h("span", { class: "muted" }, day(m.date)), h("span", { class: "num" }, krExact(m.amount))));
    items.push(
      h(
        "li",
        {},
        h("div", { class: "row" }, h("div", { class: "grow" }, missing.length === 1 ? "Ett matköp den senaste veckan saknar kvitto" : `${missing.length} matköp den senaste veckan saknar kvitto`), h("button", { onclick: () => $("picker").click() }, "Lägg till kvitto")),
        h("details", { style: { marginTop: "4px" } }, h("summary", {}, "Visa köpen"), h("ul", { class: "list", style: { marginTop: "10px" } }, list)),
      ),
    );
  }
  for (const r of t.waitingReceipts) items.push(h("li", {}, `Kvittot från ${r.store} väntar på sitt kortköp`, h("div", { class: "small muted" }, `${day(r.date)}, ${krExact(r.total)}`)));
  if (!items.length) return null;
  return h("section", { class: "todo" }, h("ul", { class: "list" }, items));
}

/** What is owned and owed: the home, the loans, shares and funds, and free money, each with what it consists of. */
function capitalPart(d) {
  const sum = (list, of) => list.reduce((s, x) => s + of(x), 0);
  const kind = (...kinds) => d.accounts.filter((a) => kinds.includes(a.kind));
  const homes = kind("home");
  const loans = kind("loan");
  const invested = sum(d.holdings, (x) => x.value ?? 0);
  // Money on an investment account that is not in any holding is as free as money in the bank.
  const isk = kind("isk");
  const iskCash = Math.max(0, sum(isk, (a) => a.balance ?? 0) - invested);
  const free = [...kind("bank", "savings").map((a) => ({ account: a, amount: a.balance })), ...(isk.length === 1 ? [{ account: isk[0], amount: isk[0].balance === null ? null : iskCash, note: "inte placerat" }] : iskCash > 0 ? [{ name: "Investeringskonton, inte placerat", amount: iskCash }] : [])];
  const values = { home: sum(homes, (a) => a.balance ?? 0), shares: invested, free: sum(free, (f) => f.amount ?? 0), debt: -sum(loans, (a) => a.balance ?? 0) };
  const owned = values.home + values.shares + values.free;
  const max = Math.max(1, owned, values.debt);
  const share = (v) => (owned > 0 ? `${Math.round((v / owned) * 100)} % av det du äger` : "");
  const accountRow = (a, amount, note) =>
    h("li", {}, h("button", { class: "item", title: "Ändra namn, typ eller saldo", onclick: () => editAccount(a) }, h("span", { class: "grow" }, h("span", { class: "clip" }, a.name), h("span", { class: "small muted" }, [note, a.date ? day(a.date) : "inget saldo än", a.computed && "uträknat"].filter(Boolean).join(", "))), h("span", { class: "num" }, amount === null ? "–" : kr(amount))));
  const box = (name, color, amount, under, ...body) => h("section", { class: "asset", style: { borderTopColor: color } }, h("h3", {}, name), h("p", { class: "figure" }, kr(amount)), h("p", { class: "small muted" }, under), ...body);
  const strip = (label, parts) => h("div", { class: "strip" }, h("span", { class: "line" }, h("span", {}, label), h("span", { class: "num" }, kr(sum(parts, (p) => p.amount)))), h("span", { class: "meter tall" }, parts.filter((p) => p.amount > 0).map((p) => h("i", { style: { ...width(p.amount, max), background: p.color }, ...hover(`${p.name}: ${kr(p.amount)}`) }))));
  const loanFacts = loans.map((a) => d.loans.find((l) => l.accountId === a.id)).filter(Boolean);
  return part(
    "kapital",
    "Kapital",
    h("button", { onclick: () => editAccount(null) }, "Lägg till konto"),
    h("p", { class: "muted" }, values.debt > 0 ? "Ditt när lånen är borträknade" : "Totalt"),
    h("p", { class: "total" }, d.accounts.some((a) => a.balance !== null) ? kr(d.total) : "–"),
    strip("Du äger", [{ name: "Bostad", amount: values.home, color: "var(--series-1)" }, { name: "Aktier och fonder", amount: values.shares, color: "var(--series-2)" }, { name: "Fria pengar", amount: values.free, color: "var(--series-3)" }]),
    values.debt > 0 && strip("Du lånar", [{ name: "Lån", amount: values.debt, color: "var(--ink)" }]),
    h(
      "div",
      { class: "assets" },
      homes.length > 0 && box("Bostad", "var(--series-1)", values.home, share(values.home), h("ul", { class: "list" }, homes.map((a) => accountRow(a, a.balance)))),
      loans.length > 0 && box("Lån", "var(--ink)", values.debt, values.home > 0 ? `${Math.round((values.debt / values.home) * 100)} % av bostadens värde` : "", h("ul", { class: "list" }, loans.map((a) => accountRow(a, a.balance === null ? null : -a.balance)))),
      box("Aktier och fonder", "var(--series-2)", values.shares, d.holdings.length ? share(values.shares) : "Inget placerat just nu", d.holdings.length > 0 && holdingsList(d.holdings, invested)),
      box("Fria pengar", "var(--series-3)", values.free, share(values.free), h("ul", { class: "list" }, free.sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0)).map((f) => (f.account ? accountRow(f.account, f.amount, f.note) : h("li", { class: "row" }, h("span", { class: "grow" }, f.name), h("span", { class: "num" }, kr(f.amount))))))),
    ),
    h("div", { class: "two" }, worthCard(d.series), loanFacts.length > 0 && h("div", {}, loanFacts.map(loanCard))),
  );
}

function holdingsList(rows, total) {
  return h("ul", { class: "list" }, rows.map((r) => h("li", { class: "row" }, h("span", { class: "grow" }, h("span", { class: "clip" }, r.name), h("span", { class: "small muted" }, [r.quantity !== null && `${new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 4 }).format(r.quantity)} st`, r.account, total > 0 && r.value !== null && `${Math.round((r.value / total) * 100)} %`].filter(Boolean).join(", "))), h("span", { class: "num" }, r.value === null ? "–" : kr(r.value)))));
}

const percent = (rate) => `${exact.format(rate / 100)} %`;

function loanCard(l) {
  const next = l.upcoming[0];
  const last = l.upcoming[l.upcoming.length - 1];
  const el = card(
    l.name,
    h("button", { onclick: () => editLoan(l) }, "Ändra"),
    next
      ? h("p", {}, h("strong", {}, krExact(next.total)), ` dras ${day(next.date)}${l.fromName ? ` från ${l.fromName}` : ""}: ${kr(next.interest)} ränta och ${kr(next.amortization)} amortering.`)
      : h("p", {}, "Lånet är betalt."),
    h("p", { class: "small muted", style: { marginTop: "4px" } }, `Räknat med ${percent(l.rate)} ränta.${last ? ` Skulden är ${kr(last.left)} efter betalningen ${day(last.date)}.` : ""}`),
    l.upcoming.length > 0 &&
      h("details", {}, h("summary", {}, "Visa kommande betalningar"), h("div", { class: "scroll" }, h("table", {}, h("tr", {}, ["Datum", "Betalning", "Ränta", "Amortering", "Skuld efter"].map((c, i) => h("th", { class: [i && "num", (i === 2 || i === 3) && "wide"].filter(Boolean).join(" ") || null }, c))), l.upcoming.map((p) => h("tr", {}, h("td", {}, day(p.date)), h("td", { class: "num" }, kr(p.total)), h("td", { class: "num wide" }, kr(p.interest)), h("td", { class: "num wide" }, kr(p.amortization)), h("td", { class: "num" }, kr(p.left))))))),
  );
  return el;
}

/** Round axis steps that cover [min, max] in about four intervals. */
function ticks(min, max) {
  const raw = (max - min || Math.abs(max) || 1) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  const out = [];
  for (let v = Math.floor(min / step) * step; v < max + step; v += step) out.push(v);
  return out;
}
const axis = (ore) => whole.format(Math.round(ore / 100));

function worthCard(series) {
  if (series.length < 2) return card("Kapitalet över tid", null, h("p", { class: "muted" }, "Diagrammet börjar när alla konton har saldon från minst två dagar."));
  const W = 520, H = 240, L = 64, R = 12, T = 12, B = 24;
  const t = series.map((s) => Date.parse(s.date));
  const grid = ticks(Math.min(...series.map((s) => s.amount)), Math.max(...series.map((s) => s.amount)));
  const lo = grid[0], hi = grid[grid.length - 1];
  const x = (i) => L + ((t[i] - t[0]) / (t[t.length - 1] - t[0])) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const cross = h("line", { y1: T, y2: H - B, stroke: "var(--ink-2)", visibility: "hidden" });
  const dot = h("circle", { r: 5, fill: "var(--series-1)", stroke: "var(--page)", "stroke-width": 2, cx: x(series.length - 1), cy: y(series[series.length - 1].amount) });
  const move = (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let i = 0;
    for (let j = 1; j < series.length; j++) if (Math.abs(x(j) - px) < Math.abs(x(i) - px)) i = j;
    for (const k of ["x1", "x2"]) cross.setAttribute(k, x(i));
    cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", x(i));
    dot.setAttribute("cy", y(series[i].amount));
    showTip(e, `${day(series[i].date)}\n${kr(series[i].amount)}`);
  };
  const leave = () => {
    hideTip();
    cross.setAttribute("visibility", "hidden");
    dot.setAttribute("cx", x(series.length - 1));
    dot.setAttribute("cy", y(series[series.length - 1].amount));
  };
  const svg = h(
    "svg",
    { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Totalt från ${kr(series[0].amount)} ${day(series[0].date)} till ${kr(series[series.length - 1].amount)} ${day(series[series.length - 1].date)}`, onpointermove: move, onpointerleave: leave },
    grid.map((v) => h("g", {}, h("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: "var(--line)" }), h("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, axis(v)))),
    h("text", { x: L, y: H - 4 }, day(series[0].date)),
    h("text", { x: W - R, y: H - 4, "text-anchor": "end" }, day(series[series.length - 1].date)),
    h("path", { d: series.map((s, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(s.amount).toFixed(1)}`).join(""), fill: "none", stroke: "var(--series-1)", "stroke-width": 3 }),
    cross,
    dot,
    h("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent" }),
  );
  return card("Kapitalet över tid", h("span", { class: "small muted" }, "Efter lån, kr"), svg, tableView(["Datum", "Totalt"], series.map((s) => [day(s.date), kr(s.amount)]).reverse()));
}

function tableView(head, rows) {
  return h("details", {}, h("summary", {}, "Visa som tabell"), h("div", { class: "scroll" }, h("table", {}, h("tr", {}, head.map((c, i) => h("th", { class: i && "num" }, c))), rows.map((r) => h("tr", {}, r.map((c, i) => h("td", { class: i && "num" }, c)))))));
}

const setMonth = (m) => ((month = m), load().catch(fail));

/** The month with arrows to the ones beside it. data.months has the newest first. */
function monthPicker() {
  const all = data.months.includes(month) ? data.months : [month, ...data.months].sort().reverse();
  const at = all.indexOf(month);
  const step = (to, name, label) => h("button", { class: "step", "aria-label": label, disabled: !all[to], onclick: () => setMonth(all[to]) }, icon(name));
  return h("div", { class: "months" }, step(at + 1, "chevron-left", "Föregående månad"), h("select", { "aria-label": "Månad", onchange: (e) => setMonth(e.target.value) }, all.map((m) => h("option", { value: m, selected: m === month }, monthName(m)))), step(at - 1, "chevron-right", "Nästa månad"));
}

const isNow = () => month === data.today.slice(0, 7);
/** The day of the month that is known: a file from the bank can be older than today, and it can date purchases ahead. */
const knownDay = () => {
  if (!isNow()) return 31;
  if (!data.bankTo || data.bankTo < month) return 0;
  return +(data.bankTo < data.today ? data.bankTo : data.today).slice(8);
};
const basis = () => basisFor(data.months, month, data.today.slice(0, 7));
const inGroup = (g) => data.spending.filter((r) => g.categories.includes(r.category));
const rounded = (ore) => Math.round(ore / 10000) * 10000;

/** Each group with its budget and where it stands. Without a budget of its own it is measured against its average. */
const groupsNow = () =>
  data.budgets.map((g) => {
    const o = outlook(inGroup(g), month, basis(), knownDay());
    return { ...g, ...o, budget: g.amount ?? (o.average === null ? null : Math.max(0, rounded(o.average))), own: g.amount !== null };
  });

/** What the page is opened for: what the month has cost, what is left of the budget and what each group has used. */
function monthPart(d) {
  const all = groupsNow();
  const free = all.filter((g) => !g.fixed);
  const fixed = all.find((g) => g.fixed);
  const total = outlook(d.spending, month, basis(), knownDay());
  const now = isNow();
  const budget = free.some((g) => g.budget === null) ? null : free.reduce((s, g) => s + g.budget, 0);
  const left = budget === null ? null : budget - free.reduce((s, g) => s + g.spent, 0);
  const days = daysIn(month) - +d.today.slice(8) + 1;
  const fact = (label, value, under, alarm) => h("div", { class: alarm ? "fact alarm" : "fact" }, h("p", { class: "label" }, label), h("p", { class: "figure" }, value), h("p", { class: "small" }, under));
  return h(
    "div",
    { id: "manaden", class: "hero" },
    h(
      "div",
      { class: "inner" },
      monthPicker(),
      h("p", { class: "label" }, now ? "Spenderat hittills" : "Spenderat"),
      h("p", { class: "total" }, kr(total.spent)),
      h(
        "div",
        { class: "facts" },
        left !== null && fact(left < 0 ? "Över budget" : "Kvar av budgeten", kr(Math.abs(left)), left < 0 ? "boende och fast är inte med" : now ? `${kr(left / days)} per dag ${days === 1 ? "sista dagen" : `i ${days} dagar`}` : "boende och fast är inte med", left < 0),
        now && total.forecast !== null ? fact("Månaden landar på", `ca ${kr(rounded(total.forecast))}`, `snittet är ${kr(rounded(total.average))}`, total.forecast > total.average * 1.1) : total.average !== null && fact("Mot snittet", `${total.spent > total.average ? "+" : "−"}${kr(Math.abs(total.spent - total.average))}`, `snittet är ${kr(rounded(total.average))}`, total.spent > total.average * 1.1),
        fact("In", kr(d.income), d.income >= total.spent ? `${kr(d.income - total.spent)} mer in än ut` : `${kr(total.spent - d.income)} mer ut än in`, d.income < total.spent),
      ),
      h("div", { class: "budgets" }, free.map((g) => budgetBlock(g, now))),
      h(
        "div",
        { class: "foot" },
        h("p", { class: "small" }, `${fixed.name}: ${kr(fixed.spent)}${now && fixed.forecast > fixed.spent + 10000 ? `, väntas bli ${kr(rounded(fixed.forecast))}` : ""}. `, d.bankTo && now ? `Köp till och med ${day(d.bankTo).replace(/\.$/, "")}. ` : "", budget !== null && !free.some((g) => g.own) && "Budgeten följer snittet tills du sätter en egen. ", now && free.some((g) => g.average > 0) && "Det vita strecket är var du brukar vara vid den här tiden."),
        d.wasted.count > 0 && h("button", { class: "link small", onclick: () => showCategory("", true) }, `${kr(d.wasted.amount)} onödigt`),
        h("button", { onclick: editBudgets }, "Ändra budget"),
      ),
    ),
  );
}

function budgetBlock(g, now) {
  const left = g.budget === null ? null : g.budget - g.spent;
  const heading = now && left !== null && left >= 0 && g.forecast > g.budget * 1.05;
  const max = Math.max(1, g.budget ?? 0, g.spent);
  // Where an average month is by now, scaled to the budget: right of the bar means there is room.
  const mark = now && g.average > 0 && g.budget ? (Math.min(1, Math.max(0, g.usualByNow / g.average)) * g.budget) / max : null;
  return h(
    "button",
    { class: `budget${left !== null && left < 0 ? " over" : ""}`, title: `Analysera ${g.name}`, onclick: () => ((scope = g.name), render(), goTo("analys")) },
    h("span", { class: "name" }, g.name),
    h("span", { class: "figure" }, kr(g.spent)),
    h("span", { class: "meter" }, h("i", { style: width(g.spent, max) }), mark !== null && h("b", { style: { left: `${mark * 100}%` } })),
    h("span", { class: "small" }, left === null ? "Inget snitt än" : left < 0 ? `${kr(-left)} över ${kr(g.budget)}` : `${kr(left)} kvar av ${kr(g.budget)}`),
    heading && h("span", { class: "small warn" }, `Landar på ca ${kr(rounded(g.forecast))}`),
  );
}

function editBudgets() {
  const rows = groupsNow()
    .filter((g) => !g.fixed)
    .map((g) => ({ g, input: h("input", { inputmode: "numeric", value: g.own ? whole.format(g.amount / 100) : "", placeholder: g.average === null ? "" : `Snitt ${whole.format(rounded(g.average) / 100)}` }) }));
  const save = action("Spara", async () => void (await sys.call("saveBudgets", { amounts: Object.fromEntries(rows.map(({ g, input }) => [g.name, input.value.trim() ? Math.round(number(input, g.name) * 100) : null])) })));
  openDialog(
    h("h2", {}, "Budget per månad"),
    h("p", { class: "muted" }, "Kronor. Lämna tomt för att följa snittet av de senaste månaderna."),
    h("div", { class: "fields stacked" }, rows.map(({ g, input }) => h("label", {}, g.name, input, h("span", { class: "small muted" }, g.categories.join(", "))))),
    save.error,
    h("div", { class: "actions" }, closeButton("Avbryt"), save.button),
  );
}

// --- analyses ----------------------------------------------------------------------------------

const scopeCategories = (d) => (scope === "Allt" ? null : scope === "Utan boende" ? d.budgets.filter((g) => !g.fixed).flatMap((g) => g.categories) : d.budgets.find((g) => g.name === scope).categories);

function scopePicker(d) {
  return h("div", { class: "scopes", role: "group", "aria-label": "Vad analyserna gäller" }, ["Allt", "Utan boende", ...d.budgets.filter((g) => !g.fixed).map((g) => g.name)].map((name) => h("button", { "aria-pressed": name === scope ? "true" : "false", onclick: () => ((scope = name), render()) }, name)));
}

function analyses(d) {
  const inScope = scopeCategories(d);
  const rows = inScope ? d.spending.filter((r) => inScope.includes(r.category)) : d.spending;
  const own = rows.filter((r) => r.date.startsWith(month));
  const categories = d.categories.filter((c) => !inScope || inScope.includes(c.category));
  return [
    h("div", { class: "two" }, paceCard(rows), monthsCard(rows)),
    h("div", { class: "two" }, h("div", {}, categoriesCard(categories, rows, inScope), sizesCard(own)), h("div", {}, changeCard(rows), placesCard(own))),
    (!inScope || inScope.includes("Mat")) && groceryCard(d.groceries),
  ];
}

/** The month day by day against an average month, with the way it is heading. */
function paceCard(rows) {
  const len = daysIn(month);
  const until = Math.min(knownDay(), len);
  const own = runningTotal(rows, month);
  const typical = typicalTotal(rows, basis());
  const ahead = isNow() ? outlook(rows, month, basis(), knownDay()).forecast : null;
  const W = 520, H = 240, L = 54, R = 10, T = 12, B = 24;
  const at = (list, d) => (d === len ? list[31] : list[d]);
  const grid = ticks(0, Math.max(1, ...own, ...(typical ?? []), ahead ?? 0));
  const hi = grid[grid.length - 1];
  const x = (d) => L + (d / len) * (W - L - R);
  const y = (v) => T + (1 - Math.max(0, v) / hi) * (H - T - B);
  // Steps, because money is spent in steps.
  const steps = (list, to) => `M${x(0)} ${y(0)}` + Array.from({ length: to }, (_, i) => `H${x(i + 1).toFixed(1)}V${y(at(list, i + 1)).toFixed(1)}`).join("");
  const last = isNow() ? own[31] : own[until];
  const cross = h("line", { y1: T, y2: H - B, stroke: "var(--ink)", visibility: "hidden" });
  const move = (e) => {
    const box = svg.getBoundingClientRect();
    const d = Math.min(len, Math.max(1, Math.round((((e.clientX - box.left) / box.width) * W - L) / ((W - L - R) / len))));
    for (const k of ["x1", "x2"]) cross.setAttribute(k, x(d));
    cross.setAttribute("visibility", "visible");
    showTip(e, [`${d} ${monthName(month).split(" ")[0].toLowerCase()}`, d <= until && `Ut ${kr(at(own, d))}`, typical && `Snitt ${kr(at(typical, d))}`].filter(Boolean).join("\n"));
  };
  const svg = h(
    "svg",
    { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Spenderat dag för dag: ${kr(last)}${typical ? `, i snitt ${kr(at(typical, until))} vid samma dag` : ""}`, onpointermove: move, onpointerleave: () => (hideTip(), cross.setAttribute("visibility", "hidden")) },
    grid.map((v) => h("g", {}, h("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: "var(--line)" }), h("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, axis(v)))),
    [1, 10, 20, len].map((d) => h("text", { x: x(d), y: H - 5, "text-anchor": d === len ? "end" : "middle" }, String(d))),
    typical && h("path", { d: steps(typical, len), fill: "none", stroke: "var(--series-1)", "stroke-width": 2 }),
    ahead !== null && until < len && h("path", { d: `M${x(until)} ${y(own[until])}L${x(len)} ${y(ahead)}`, fill: "none", stroke: "var(--series-3)", "stroke-width": 2, "stroke-dasharray": "5 5" }),
    h("path", { d: steps(own, until), fill: "none", stroke: "var(--series-3)", "stroke-width": 3 }),
    cross,
    h("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent" }),
  );
  const diff = typical && own[until] - at(typical, until);
  return card(
    "Dag för dag",
    legend(["var(--series-3)", isNow() ? "Den här månaden" : monthName(month)], typical && ["var(--series-1)", "Snitt"]),
    h("p", { class: "say" }, typical ? `${kr(Math.abs(diff))} ${diff > 0 ? "mer" : "mindre"} än snittet${isNow() ? " så här långt" : ""}.` : "Snittet börjar när en månad till är över."),
    svg,
  );
}

const legend = (...items) => h("div", { class: "legend" }, items.filter(Boolean).map(([color, name]) => h("span", {}, h("i", { style: { background: color } }), name)));

/** Every month, the rolling mean over them and where the running one is heading. */
function monthsCard(all) {
  const now = data.today.slice(0, 7);
  const rows = rollingMean(all, data.months.filter((m) => m <= now).slice(0, 12), now);
  const W = 520, H = 240, L = 54, T = 12, B = 24;
  const ahead = (m) => (m === now ? outlook(all, m, basisFor(data.months, m, now), isNow() ? knownDay() : +data.today.slice(8)).forecast : null);
  const forecast = ahead(rows[rows.length - 1].month);
  const grid = ticks(0, Math.max(1, forecast ?? 0, ...rows.map((r) => Math.max(r.spent, r.mean ?? 0))));
  const hi = grid[grid.length - 1];
  const y = (v) => T + (1 - Math.max(0, v) / hi) * (H - T - B);
  const band = (W - L) / rows.length;
  const w = Math.min(56, band * 0.66);
  const svg = h(
    "svg",
    { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Utgifter per månad med rullande snitt" },
    grid.map((v) => h("g", {}, h("line", { x1: L, x2: W, y1: y(v), y2: y(v), stroke: "var(--line)" }), h("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, axis(v)))),
    rows.map((r, i) => {
      const x = L + band * i + (band - w) / 2;
      const f = ahead(r.month);
      return h(
        "g",
        { style: { cursor: "pointer" }, onclick: () => (hideTip(), setMonth(r.month)), ...hover([monthName(r.month), `Ut ${kr(r.spent)}`, f !== null && `Väntas bli ca ${kr(rounded(f))}`, r.mean !== null && `Rullande snitt ${kr(r.mean)}`].filter(Boolean).join("\n")) },
        h("rect", { x: L + band * i, y: T, width: band, height: H - T, fill: "transparent" }),
        f !== null && h("rect", { x: x + 1, y: y(f), width: w - 2, height: H - B - y(f), fill: "none", stroke: "var(--series-3)", "stroke-width": 2, "stroke-dasharray": "5 5" }),
        h("rect", { x, y: y(r.spent), width: w, height: H - B - y(r.spent), fill: r.month === month ? "var(--series-3)" : "var(--quiet)" }),
        h("text", { x: x + w / 2, y: H - 5, "text-anchor": "middle", class: r.month === month ? "on" : null }, monthName(r.month, "short").replace(".", "")),
      );
    }),
    h("path", { d: rows.map((r, i) => (r.mean === null ? "" : `${i && rows[i - 1].mean !== null ? "L" : "M"}${L + band * (i + 0.5)} ${y(r.mean)}`)).join(""), fill: "none", stroke: "var(--series-1)", "stroke-width": 3, "pointer-events": "none" }),
  );
  const mean = rows[rows.length - 1].mean;
  return card("Månad för månad", legend(["var(--series-1)", "Rullande snitt, 3 månader"]), h("p", { class: "say" }, mean === null ? "Snittet börjar när en månad är över." : `${kr(rounded(mean))} i snitt per månad.`), svg, tableView(["Månad", "Ut", "Snitt"], rows.map((r) => [monthName(r.month), kr(r.spent), r.mean === null ? "–" : kr(r.mean)]).reverse()));
}

/** Per category, what differs most from an average month at the same day. */
function changeCard(rows) {
  if (!basis().length) return null;
  const list = [...new Set(rows.map((r) => r.category))]
    .map((category) => {
      const own = rows.filter((r) => r.category === category);
      const o = outlook(own, month, basis(), knownDay());
      return { category, diff: o.spent - o.usualByNow };
    })
    .filter((c) => Math.abs(c.diff) >= 5000)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
    .slice(0, 8)
    .sort((a, b) => b.diff - a.diff);
  if (!list.length) return null;
  const max = Math.max(...list.map((c) => Math.abs(c.diff)));
  return card(
    isNow() ? "Mot snittet så här långt" : "Mot snittet",
    legend(["var(--series-3)", "Mer"], ["var(--series-1)", "Mindre"]),
    list.map((c) => h("button", { class: "change", title: `Visa köp i ${c.category}`, onclick: () => showCategory(c.category) }, h("span", { class: "clip" }, c.category), h("span", { class: "both" }, h("i", { class: c.diff > 0 ? "more" : "less", style: { width: `${(Math.abs(c.diff) / max) * 50}%` } })), h("span", { class: "num" }, `${c.diff > 0 ? "+" : "−"}${kr(Math.abs(c.diff))}`))),
  );
}

function placesCard(rows) {
  const list = topPlaces(rows, 8);
  if (!list.length) return null;
  return card(
    "Här hamnar pengarna",
    null,
    h("ol", { class: "list places" }, list.map((p) => h("li", { class: "row" }, h("span", { class: "grow" }, h("span", { class: "clip" }, p.place), h("span", { class: "small muted" }, p.count === 1 ? "1 köp" : `${p.count} köp, ${kr(p.amount / p.count)} i snitt`)), h("span", { class: "num" }, kr(p.amount))))),
  );
}

function sizesCard(rows) {
  const list = bySize(rows);
  const total = list.reduce((s, x) => s + x.amount, 0);
  if (!total) return null;
  const max = Math.max(...list.map((x) => x.amount));
  return card(
    "Små och stora köp",
    null,
    list.map((x) => h("div", { class: "part" }, h("span", { class: "line" }, h("span", {}, x.name, h("span", { class: "muted" }, ` ${x.count} köp`)), h("span", { class: "num" }, kr(x.amount))), h("span", { class: "meter" }, h("i", { style: width(x.amount, max) })))),
  );
}

const width = (amount, max) => ({ width: `${(Math.max(0, amount) / max) * 100}%` });

const SHOWS = { month: "Månaden", mean: "Snitt", year: "Per år" };

/** The categories of the month with their parts, or what they cost in an average month or a year of those. */
function categoriesCard(list, rows, inScope) {
  const n = basis().length;
  const mean = show !== "month" && n > 0;
  const months = basis();
  const shown = mean
    ? [...new Set(rows.map((r) => r.category))].map((category) => ({ category, parts: [], amount: Math.round((sumOf(rows.filter((r) => r.category === category && months.includes(r.date.slice(0, 7)))) / n) * (show === "year" ? 12 : 1)) })).filter((c) => c.amount).sort((a, b) => b.amount - a.amount)
    : list;
  const max = Math.max(1, ...shown.map((c) => c.amount));
  const row = (c) => {
    const parts = c.parts.length > 0;
    // A single category is the whole card: show what it is made of at once.
    const open = opened.has(c.category) || (parts && shown.length === 1);
    const go = parts ? () => (opened.delete(c.category) || opened.add(c.category), render()) : () => showCategory(c.category);
    return h(
      "li",
      {},
      h(
        "button",
        { class: "item", "aria-expanded": parts ? String(open) : null, title: parts ? null : `Visa köp i ${c.category}`, onclick: go },
        h("span", { class: "grow" }, h("span", { class: "line" }, h("span", { class: "clip" }, c.category), h("span", { class: "num" }, kr(c.amount))), h("span", { class: "meter" }, h("i", { style: width(c.amount, max) }))),
        h("span", { class: "turn" }, icon("chevron-right")),
      ),
      open &&
        parts &&
        h(
          "div",
          { class: "parts" },
          partRows([c.category], c.parts, Math.max(1, ...c.parts.map((p) => p.amount))),
          h("button", { class: "link small", onclick: () => showCategory(c.category) }, c.count === 1 ? "Visa köpet" : `Visa ${c.count} köp`),
        ),
    );
  };
  return card(
    "Kategorier",
    n > 0 && h("div", { class: "switch", role: "group", "aria-label": "Visa kategorierna som" }, Object.entries(SHOWS).map(([k, name]) => h("button", { "aria-pressed": k === show ? "true" : "false", onclick: () => ((show = k), render()) }, name))),
    mean && h("p", { class: "say" }, `${kr(sumOf(shown))} ${show === "year" ? "på ett år i samma takt" : "en vanlig månad"}.`),
    shown.length ? h("ul", { class: "list cats" }, shown.map(row)) : h("p", { class: "muted" }, "Inga köp här den här månaden."),
    !inScope && h("p", { class: "small muted note" }, "Flyttar mellan egna konton och köp märkta Räknas inte är inte med."),
  );
}

/** Rows for the parts below a path, and for the parts of those that are unfolded. Bars compare with the category's largest part. */
function partRows(path, parts, max) {
  const here = path.join(" > ");
  return shownParts(here, parts).flatMap((p) => {
    const key = `${here} > ${p.name}`;
    const open = opened.has(key);
    const click = p.more ? () => (allParts.add(here), render()) : p.parts ? () => (opened.delete(key) || opened.add(key), render()) : p.item ? () => editGoods(p, path) : null;
    const inside = [
      h("span", { class: "line" }, h("span", {}, p.name, p.parts && h("span", { class: "turn" }, icon("chevron-right"))), h("span", { class: "num" }, p.item ? krExact(p.amount) : kr(p.amount))),
      !p.more && h("span", { class: "meter" }, h("i", { style: width(p.amount, max) })),
    ];
    const props = { class: `part${p.more ? " more" : ""}`, style: { paddingLeft: `${(path.length - 1) * 14}px` } };
    return [
      click ? h("button", { ...props, "aria-expanded": p.parts ? String(open) : null, title: p.item ? "Flytta varan" : null, onclick: click }, inside) : h("div", props, inside),
      ...(p.parts && open ? partRows([...path, p.name], p.parts, max) : []),
    ];
  });
}

/** The largest parts of a level, with the rest as one row that opens them all. */
function shownParts(key, parts) {
  if (parts.length <= 7 || allParts.has(key)) return parts;
  const rest = parts.slice(6);
  return [...parts.slice(0, 6), { name: `Visa ${rest.length} till`, amount: rest.reduce((s, p) => s + p.amount, 0), more: true }];
}

/** Every path below a category that leads to a group, for suggestions: "Dryck > Energidryck". */
function knownPaths(category, groupsOnly) {
  const walk = (parts, path) => parts.flatMap((p) => (p.name === "Ej uppdelat" || (groupsOnly && !p.parts && p.item) || p.name.startsWith("Uppskattat") ? [] : [[...path, p.name].join(" > "), ...walk(p.parts ?? [], [...path, p.name])]));
  return walk(data.categories.find((c) => c.category === category)?.parts ?? [], []);
}

function showCategory(category, wasted = false) {
  filter = { category, search: "", wasted };
  location.hash = "kop";
}

function groceryCard(g) {
  if (!g.purchases) return null;
  const title = "I matbutikerna";
  if (!g.rows.length) return card(title, null, h("p", { class: "muted" }, "Lägg till ett kvitto så visas vad maten går till. Köp utan kvitto uppskattas från kvitton i samma butik."));
  const max = Math.max(1, ...g.rows.map((r) => r.measured + r.estimated));
  return card(
    title,
    legend(["var(--series-1)", "Från kvitton"], ["var(--series-2)", "Uppskattat"]),
    h("p", { class: "small muted", style: { marginBottom: "16px" } }, `${g.withReceipt} av ${g.purchases} köp har kvitto.${g.unknown ? ` ${kr(g.unknown)} går inte att uppskatta.` : ""}`),
    h("div", { class: "columns" }, g.rows.map((r) =>
      h(
        "div",
        { class: "part", ...hover(`${r.category}\nFrån kvitton ${kr(r.measured)}\nUppskattat ${kr(r.estimated)}`) },
        h("span", { class: "line" }, h("span", {}, r.category), h("span", { class: "num" }, kr(r.measured + r.estimated))),
        h("span", { class: "meter" }, r.measured > 0 && h("i", { style: width(r.measured, max) }), r.estimated > 0 && h("i", { class: "est", style: width(r.estimated, max) })),
      ),
    )),
    tableView(["Varor", "Från kvitton", "Uppskattat"], g.rows.map((r) => [r.category, kr(r.measured), kr(r.estimated)])),
  );
}

function transactionsPage() {
  const body = h("div", {}, h("p", { class: "muted" }, "Laddar…"));
  let typing;
  const refresh = async () => {
    try {
      const rows = await sys.call("transactions", { month, ...filter });
      body.replaceChildren(...(rows.length ? transactionList(rows) : [h("p", { class: "muted" }, "Inga köp matchar.")]));
    } catch (err) {
      body.replaceChildren(h("p", { class: "bad" }, err.message));
    }
  };
  const search = h("input", { type: "search", placeholder: "Sök butik", "aria-label": "Sök", value: filter.search, oninput: (e) => ((filter.search = e.target.value), clearTimeout(typing), (typing = setTimeout(refresh, 250))) });
  const category = h("select", { "aria-label": "Kategori", onchange: (e) => ((filter.category = e.target.value), refresh()) }, h("option", { value: "" }, "Alla kategorier"), data.allCategories.map((c) => h("option", { value: c, selected: c === filter.category }, c)));
  const wasted = h("label", { class: "check" }, h("input", { type: "checkbox", checked: filter.wasted, onchange: (e) => ((filter.wasted = e.target.checked), refresh()) }), "Bara onödigt");
  refresh();
  return part("kop", "Köp", monthPicker(), h("div", { class: "filters" }, search, category, wasted), body);
}

/** Purchases under the day they were made. Each opens in a dialog where it can be changed. */
function transactionList(rows) {
  const spent = rows.reduce((s, r) => s + r.amount, 0);
  const days = Map.groupBy(rows, (r) => r.date);
  const text = (iso) => {
    const s = new Date(`${iso}T12:00:00`).toLocaleDateString("sv-SE", { weekday: "long", day: "numeric", month: "long" });
    return s[0].toUpperCase() + s.slice(1);
  };
  return [
    h("p", { class: "small muted" }, `${rows.length === 1 ? "1 rad" : `${rows.length} rader`}, ${krExact(spent)}`),
    ...[...days].flatMap(([date, list]) => [
      h("h3", { class: "day" }, text(date)),
      h(
        "ul",
        { class: "list" },
        list.map((r) =>
          h(
            "li",
            {},
            h(
              "button",
              { class: "item", onclick: () => editPurchase(r) },
              h("span", { class: "grow" }, h("span", { class: "clip" }, r.description), h("span", { class: "small muted clip" }, [r.category, r.sub, r.receipt && "kvitto"].filter(Boolean).join(" · "), r.wasted ? h("span", { class: "bad" }, " · onödigt") : null)),
              h("span", { class: r.amount > 0 ? "num in" : "num" }, krExact(r.amount)),
            ),
          ),
        ),
      ),
    ]),
  ];
}

function importsCard(rows) {
  return card(
    "Senaste inläsningar",
    null,
    h(
      "ul",
      { class: "list" },
      rows.map((r) =>
        h(
          "li",
          { class: "row" },
          h("div", { class: "grow" }, h("div", { class: "clip" }, h("a", { href: sys.fileUrl(r.id), target: "_blank", style: { color: "inherit" } }, r.name)), h("div", { class: "small muted" }, r.status === "removed" ? `${day(r.at)}, borttagen` : `${day(r.at)}, ${r.summary}`)),
          r.status === "done" && h("button", { onclick: () => confirmUndo(r) }, "Ta bort"),
        ),
      ),
    ),
  );
}

// --- dialogs -----------------------------------------------------------------------------------

function openDialog(...content) {
  dialog.replaceChildren(...content.flat().filter(Boolean));
  if (!dialog.open) dialog.showModal();
}
const closeButton = (text = "Stäng") => h("button", { type: "button", onclick: () => dialog.close() }, text);

/** A button that runs `work`, then closes the dialog and reloads. Errors are shown in the dialog. */
function action(label, work, cls = "primary") {
  const error = h("p", { class: "bad", role: "alert" });
  const button = h(
    "button",
    {
      type: "button",
      class: cls,
      onclick: async () => {
        button.disabled = true;
        error.textContent = "";
        try {
          const more = await work();
          if (!more) dialog.close();
          await load();
        } catch (err) {
          error.textContent = err.message;
        } finally {
          button.disabled = false;
        }
      },
    },
    label,
  );
  return { button, error };
}

function confirmUndo(r) {
  const a = action("Ta bort", () => sys.call("undo", { id: r.id }).then(() => null));
  openDialog(h("h2", {}, `Ta bort ${r.name}?`), h("p", { class: "muted", style: { marginTop: "8px" } }, "Allt som lades till från filen försvinner ur ekonomin. Originalfilen finns kvar, och du kan läsa in den igen."), a.error, h("div", { class: "actions" }, closeButton("Avbryt"), a.button));
}

const isoToday = () => new Date().toLocaleDateString("sv-SE");
const number = (input, what) => {
  const n = Number(input.value.replace(/\s/g, "").replace("−", "-").replace(",", "."));
  if (!input.value.trim() || !Number.isFinite(n)) throw new Error(`${what} är inte ett tal.`);
  return n;
};

/** Changes an account, or adds one when `a` is null. The balance is only sent when the user has changed it. */
function editAccount(a) {
  const before = a && a.balance !== null ? exact.format((a.kind === "loan" ? -a.balance : a.balance) / 100) : "";
  const name = h("input", { value: a ? a.name : "" });
  const kind = h("select", {}, Object.entries(KINDS).map(([k, v]) => h("option", { value: k, selected: a && k === a.kind }, v)));
  const amount = h("input", { inputmode: "decimal", value: before });
  const date = h("input", { type: "date", value: isoToday(), max: isoToday() });
  const save = action("Spara", async () => {
    const changed = !a || amount.value !== before;
    const ore = changed ? Math.round(number(amount, "Saldot") * 100) : 0;
    if (a) await sys.call("updateAccount", { id: a.id, name: name.value, kind: kind.value });
    if (changed) await sys.call("setBalance", { id: a ? a.id : undefined, name: name.value, kind: kind.value, date: date.value, amount: ore });
  });
  const loan = a && a.kind === "loan" && !data.loans.some((l) => l.accountId === a.id);
  openDialog(
    h("h2", {}, a ? "Ändra konto" : "Lägg till konto"),
    h("div", { class: "fields" }, h("label", {}, "Namn", name), h("label", {}, "Typ", kind), h("label", {}, "Saldo (kr)", amount), h("label", {}, "Saldot gäller", date)),
    h("p", { class: "small muted" }, "Ett lån räknas som skuld och dras av från totalen. Skriv skulden utan minustecken."),
    save.error,
    h("div", { class: "actions" }, loan && a.balance !== null && h("button", { type: "button", onclick: () => editLoan({ accountId: a.id, name: a.name, rate: null, amortization: null, payDay: 30, fromAccount: null }) }, "Räkna ut betalningarna"), closeButton("Avbryt"), save.button),
  );
}

function editLoan(l) {
  const rate = h("input", { inputmode: "decimal", value: l.rate === null ? "" : exact.format(l.rate / 100) });
  const amortization = h("input", { inputmode: "decimal", value: l.amortization === null ? "" : whole.format(l.amortization / 100) });
  const from = h("input", { type: "date", value: isoToday() });
  const payDay = h("input", { inputmode: "numeric", value: String(l.payDay) });
  const account = h("select", {}, h("option", { value: "" }, "Inget av kontona"), data.accounts.filter((a) => a.kind === "bank" || a.kind === "savings").map((a) => h("option", { value: a.id, selected: a.id === l.fromAccount }, a.name)));
  const save = action("Spara", async () => {
    await sys.call("saveLoan", { accountId: l.accountId, from: from.value, rate: number(rate, "Räntan"), amortization: Math.round(number(amortization, "Amorteringen") * 100), payDay: number(payDay, "Betaldagen"), fromAccount: account.value || null });
  });
  openDialog(
    h("h2", {}, l.name),
    h("div", { class: "fields" }, h("label", {}, "Ränta (%)", rate), h("label", {}, "Amortering per månad (kr)", amortization), h("label", {}, "Gäller från", from)),
    h("div", { class: "fields" }, h("label", {}, "Dras den", payDay), h("label", {}, "Betalas från", account)),
    h("p", { class: "small muted" }, "Betalningar före datumet ändras inte."),
    save.error,
    h("div", { class: "actions" }, closeButton("Avbryt"), save.button),
  );
}

/** Changes a purchase: category, subcategory and the stamp. Only what the user has changed is sent. */
function editPurchase(r) {
  const before = r.sub.includes(" och ") ? "" : r.sub.replaceAll(" › ", " > ");
  const suggestions = h("datalist", { id: "subs" });
  const sub = h("input", { value: before, maxlength: 400, list: "subs", placeholder: "Till exempel Skidresa > Liftkort" });
  // Groceries are divided by their receipts, not per purchase.
  const subField = h("label", {}, "Underkategori", sub);
  const category = h("select", {}, data.allCategories.map((c) => h("option", { value: c, selected: c === r.category }, c)));
  const only = h("input", { type: "checkbox", checked: onlyOne, onchange: (e) => (onlyOne = e.target.checked) });
  const wasted = h("input", { type: "checkbox", checked: !!r.wasted });
  const sync = () => {
    subField.hidden = category.value === "Mat";
    suggestions.replaceChildren(...knownPaths(category.value, false).map((n) => h("option", { value: n })));
  };
  category.addEventListener("change", () => {
    sub.value = category.value === r.category ? before : "";
    sync();
  });
  sync();
  const save = action("Spara", async () => {
    const moved = category.value !== r.category;
    message = null;
    if (moved) {
      const res = await sys.call("setCategory", { id: r.id, category: category.value, only: only.checked });
      if (res.changed > 1) message = `Ändrade ${res.changed} köp från samma butik till ${category.value}. Nya köp där sorteras likadant.`;
    }
    if (!subField.hidden && sub.value.trim() !== (moved ? "" : before)) await sys.call("setSub", { id: r.id, sub: sub.value, only: only.checked });
    if (wasted.checked !== !!r.wasted) await sys.call("setWasted", { id: r.id, wasted: wasted.checked });
  });
  openDialog(
    h("p", { class: "total" }, krExact(r.amount)),
    h("h2", {}, r.description),
    h("p", { class: "small muted" }, `${day(r.date)}, ${r.account}`),
    r.receipt && h("button", { type: "button", style: { marginTop: "12px" }, onclick: () => openReceipt(r.receipt).catch(fail) }, icon("receipt-text"), "Visa kvitto"),
    h("div", { class: "fields" }, h("label", {}, "Kategori", category), subField),
    suggestions,
    h("label", { class: "check" }, only, "Ändra bara det här köpet, inte alla från butiken"),
    r.amount < 0 && h("label", { class: "check" }, wasted, "Det här var onödigt"),
    save.error,
    h("div", { class: "actions" }, closeButton("Avbryt"), save.button),
  );
}

/** Moves a grocery item to another place among the groceries. `path` is where it is now, with the category first. */
function editGoods(p, path) {
  const place = h("input", { value: path.slice(1).join(" > "), maxlength: 400, list: "goods", placeholder: "Till exempel Dryck > Energidryck" });
  const save = action("Spara", async () => void (await sys.call("setGoods", { name: p.item, path: place.value })));
  openDialog(
    h("h2", {}, p.name),
    h("p", { class: "muted" }, `${krExact(p.amount)} i ${monthName(month).toLowerCase()}`),
    h("div", { class: "fields" }, h("label", {}, "Ligger under", place)),
    h("datalist", { id: "goods" }, knownPaths(path[0], true).map((n) => h("option", { value: n }))),
    h("p", { class: "small muted" }, "Skriv > mellan nivåerna. Det gäller varan på alla kvitton. Lämna tomt för att gå tillbaka till den automatiska sorteringen."),
    save.error,
    h("div", { class: "actions" }, closeButton("Avbryt"), save.button),
  );
}

const receiptTable = (items) => h("div", { class: "scroll" }, h("table", {}, h("tr", {}, h("th", {}, "Vara"), h("th", {}, "Typ"), h("th", { class: "num" }, "Pris")), items.map((i) => h("tr", {}, h("td", {}, i.name, i.quantity && i.quantity !== 1 ? ` × ${i.quantity}` : ""), h("td", { class: "muted" }, i.category), h("td", { class: "num" }, krExact(i.amount))))));

// Receipts that came without a file have an id of another kind, and no original to show.
async function openReceipt(id) {
  const r = await sys.call("receipt", { id });
  openDialog(h("h2", {}, r.store), h("p", { class: "muted" }, `${day(r.date)}${r.time ? ` ${r.time.slice(0, 5)}` : ""}, ${krExact(r.total)}`), receiptTable(r.items), h("div", { class: "actions" }, /^[0-9a-f-]{36}$/.test(id) && h("a", { class: "button", href: sys.fileUrl(id), target: "_blank", style: { color: "inherit", textDecoration: "none" } }, "Visa originalet"), closeButton()));
}

async function openReview() {
  const { reviews, accounts } = await sys.call("reviews");
  const r = reviews[0];
  if (!r) return dialog.close();
  const d = r.draft;
  const image = /\.(png|jpe?g|webp|gif)$/i.test(r.name) && h("a", { href: sys.fileUrl(r.id), target: "_blank" }, h("img", { src: sys.fileUrl(r.id), alt: "Originalbilden" }));
  const next = async (fn) => {
    await fn();
    if (reviews.length < 2) return false;
    await openReview();
    return true;
  };
  const discard = action("Släng", () => next(() => sys.call("undo", { id: r.id })), "");

  if (d.receipt) {
    const store = h("input", { value: d.receipt.store });
    const date = h("input", { type: "date", value: d.receipt.date || "" });
    const total = h("input", { inputmode: "decimal", value: d.receipt.total === null ? "" : exact.format(d.receipt.total / 100) });
    const save = action("Spara kvittot", () =>
      next(() => {
        const amount = Number(total.value.replace(/\s/g, "").replace(",", "."));
        if (!total.value.trim() || !Number.isFinite(amount)) throw new Error("Totalsumman är inte ett tal.");
        return sys.call("approve", { id: r.id, receipt: { store: store.value, date: date.value, total: Math.round(amount * 100) } });
      }),
    );
    openDialog(h("h2", {}, "Granska kvittot"), h("p", { class: "muted" }, d.note), image, h("div", { class: "fields" }, h("label", {}, "Butik", store), h("label", {}, "Datum", date), h("label", {}, "Totalt (kr)", total)), receiptTable(d.receipt.items), save.error, discard.error, h("div", { class: "actions" }, discard.button, save.button));
    return;
  }

  const choices = r.targets.map((t) => {
    const name = h("input", { value: t.label === "Okänt konto" ? "" : t.label, placeholder: "Namn på kontot" });
    const kind = h("select", {}, Object.entries(KINDS).map(([k, v]) => h("option", { value: k, selected: k === t.kind }, v)));
    const extra = [h("label", {}, "Namn", name), h("label", {}, "Typ", kind)];
    const which = h("select", { onchange: () => sync() }, h("option", { value: "" }, "Nytt konto"), accounts.map((a) => h("option", { value: a.id, selected: a.id === t.accountId }, a.name)));
    const sync = () => extra.forEach((e) => (e.hidden = !!which.value));
    sync();
    return { label: t.label, get: () => (which.value ? { id: which.value } : { name: name.value, kind: kind.value }), el: h("div", { class: "fields" }, h("label", {}, `${t.label} sparas i`, which), extra) };
  });
  const boxes = (list, text, on) => {
    const inputs = list.map((x) => h("input", { type: "checkbox", checked: on(x) }));
    const rows = list.slice(0, 300).map((x, i) => {
      const [left, sub, amount] = text(x);
      return h("li", {}, h("label", { class: "row" }, inputs[i], h("span", { class: "grow" }, h("span", { class: "clip", style: { display: "block" } }, left), sub && h("span", { class: "small muted" }, sub)), h("span", { class: "num" }, amount)));
    });
    return { el: h("ul", { class: "list" }, rows, list.length > 300 && h("li", { class: "muted" }, `och ${list.length - 300} till`)), get: () => inputs.flatMap((b, i) => (b.checked ? [i] : [])) };
  };
  const bal = boxes(d.accounts, (a) => [a.name, KINDS[a.kind], krExact(a.balance)], () => true);
  const tx = boxes(d.transactions, (t) => [t.description, `${day(t.date)}${t.exists ? ", finns troligen redan" : ""}`, krExact(t.amount)], (t) => !t.exists);
  const hold = boxes(d.holdings, (x) => [x.name, x.quantity === null ? "" : `${x.quantity} st`, x.value === null ? "–" : krExact(x.value)], () => true);
  const save = action("Spara", () => next(() => sys.call("approve", { id: r.id, accounts: Object.fromEntries(choices.map((c) => [c.label, c.get()])), keep: { accounts: bal.get(), transactions: tx.get(), holdings: hold.get() } })));
  openDialog(
    h("h2", {}, "Stämmer det här?"),
    h("p", { class: "muted" }, d.note),
    image,
    choices.map((c) => c.el),
    d.accounts.length ? [h("h3", {}, "Saldon"), bal.el] : [],
    d.transactions.length ? [h("h3", {}, "Transaktioner"), tx.el] : [],
    d.holdings.length ? [h("h3", {}, "Innehav"), hold.el] : [],
    save.error,
    discard.error,
    h("div", { class: "actions" }, discard.button, save.button),
  );
}

load().catch(fail);
