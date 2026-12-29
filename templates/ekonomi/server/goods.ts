// What a grocery item is, as a path of any depth: ["Dryck", "Energidryck"]. The first step comes with the receipt, the
// next from the keyword rules here, unless the user has said where the item belongs.
import { norm } from "./parse";
import type { Db } from "./types";

/** Parts of names, per kind of goods. The first group with a hit wins. */
const GROUPS: Record<string, [string, string[]][]> = {
  "Frukt & grönt": [
    ["Örter", ["basilika", "persilja", "koriander", "dill", "timjan", "rosmarin", "mynta"]],
    ["Grönsaker", ["avokado", "champinjon", "gurka", "haricot", "sallad", "lok ", "morot", "morotter", "potatis", "tomat", "paprika", "broccoli", "spenat", "zucchini", "vitlok", "majs", "kal"]],
    ["Frukt", ["banan", "melon", "apple", "paron", "apelsin", "clementin", "citron", "lime", "druv", "mango", "blabar", "hallon", "jordgubb", "kiwi"]],
  ],
  "Mejeri & ägg": [
    ["Fil, yoghurt och kvarg", ["filmjol", "yoghurt", "kvarg", "keso", "kefir"]],
    ["Grädde och crème fraiche", ["gradde", "graddfil", "fraiche"]],
    ["Smör", ["smor", "smo rap", "bregott", "margarin"]],
    ["Växtdryck", ["havredr", "sojadr", "mandeldr"]],
    ["Mjölk", ["mjolk"]],
    ["Ost", ["ost", "mozzarella", "parmigiano", "philadelphia", "stracciatella", "prast", "cheese", "feta", "halloumi", "herrgard", "chevre", "burrata"]],
    ["Ägg", ["agg"]],
  ],
  "Kött & fisk": [
    ["Kyckling", ["kyckl"]],
    ["Korv", ["korv", "isterband", "salsiccia", "chorizo"]],
    ["Hamburgare", ["burgare"]],
    ["Färs", ["fars"]],
    ["Bacon och chark", ["bacon", "pancetta", "prosciutto", "skinka", "salami"]],
    ["Fisk", ["lax", "torsk", "fisk", "rakor", "sill", "tonfisk"]],
  ],
  Skafferi: [
    ["Kaffe och te", ["kaffe", " te "]],
    ["Såser och konserver", ["sas", "tomat", "bonor", "dressing", "ketchup", "majonnas", "senap"]],
    ["Pasta och ris", ["pasta", "ris ", "ris1", "basmati", "lasagne", "maniche", "spaghetti", "makaron", "nudl", "couscous"]],
    ["Bakning", ["bakchoklad", "vetemjol", "socker", "jast", "bakpulver"]],
    ["Kryddor", ["krydd", "spice", "dippmix", "speceri", "salt"]],
    ["Pålägg", ["nutella", "sylt", "marmelad", "honung"]],
  ],
  Färdigmat: [
    ["Pizza", ["pizza"]],
    ["Soppa", ["soppa"]],
    ["Röror", ["rora", "hummus"]],
    ["Buffé", ["buffemat", "salladsbuff", "salladsbar"]],
  ],
  Dryck: [
    ["Pant", ["pant alu", "pant eng", "pant pet", "pant burk", "burk 1p"]],
    ["Energidryck", ["energidr", "powerking", "red bull", "redbull", "monster", "m ultra", "nocco", "celsius", "latit 65", "latitud 65"]],
    ["Läsk", ["cola", "pepsi", "lask", "julmust", "paskmust", "fanta", "sprite", "zinga", "zero sugar"]],
    ["Kaffe", ["kaffe"]],
    ["Juice", ["juice", "smoothie"]],
    ["Vatten", ["vatten", "ramlosa", "loka"]],
  ],
  "Godis & snacks": [
    ["Glass", ["glass", "ben jerry", "magnum"]],
    ["Choklad", ["chokladkaka"]],
    ["Bakverk", ["gifflar", "bulle", "kaka", "donut", "bakelse", "parlboll", "lussekatt", "brownie"]],
    ["Choklad", ["chok", "choco", "exc fus", "excellence", "dumle", "marabou"]],
    ["Chips och nötter", ["chips", "sourcream", "popcorn", "ringar", "notmix", "notter", "puffar", "snack"]],
    ["Godis", ["godis", "g b ", "malaco"]],
  ],
  Hushåll: [
    ["Papper", ["toalett", "hushallspapper", "servett"]],
    ["Städ och tvätt", ["tvatt", "disk", "rengor", "sopsack", "sopse"]],
    ["Kassar", ["kasse"]],
    ["Kök", ["filter", "form", "mattsats", "bestick", "folie", "bakplat"]],
    ["Kontor", ["block", "stift", "penna"]],
    ["Lampor", ["lampa"]],
  ],
  Övrigt: [["Vejp", ["vont ", "vint cube", "cube ", "frunk", "vape", "e cig"]]],
};

/** "Dryck > Energidryck" -> ["Dryck", "Energidryck"]. */
export const toPath = (text: string): string[] =>
  text
    .split(/[>›]/)
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter(Boolean);

/** Checks what the user wrote and returns it in the form it is stored in. */
export function cleanPath(text: unknown): string {
  const path = toPath(String(text ?? ""));
  if (path.some((p) => p.length > 40)) throw new Error("En underkategori får vara högst 40 tecken.");
  if (path.join(" > ").length > 400) throw new Error("Underkategorierna får vara högst 400 tecken tillsammans.");
  return path.join(" > ");
}

/** "* PLASTKASSE HEMKÖP" -> "Plastkasse hemköp". Receipts write in capitals. */
export function itemName(name: string): string {
  const clean = name.replace(/^[*+\s]+/, "").trim() || name;
  return clean === clean.toUpperCase() ? clean.charAt(0) + clean.slice(1).toLowerCase() : clean;
}

/** Says where an item belongs, without the item itself. */
export async function goodsPaths(db: Db): Promise<(name: string, category: string) => string[]> {
  const own = new Map((await db.all<{ name: string; path: string }>("select name, path from goods")).map((g) => [g.name, toPath(g.path)]));
  return (name, category) => {
    const key = norm(name);
    const set = own.get(key);
    if (set?.length) return set;
    const group = GROUPS[category]?.find(([, words]) => words.some((w) => ` ${key} `.includes(w)))?.[0];
    return group ? [category, group] : [category];
  };
}
