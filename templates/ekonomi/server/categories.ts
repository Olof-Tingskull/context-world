// Sorting purchases with plain rules: bank transactions are never sent to a model.
import { norm } from "./parse";

export const TRANSFER = "Överföring";
export const INCOME = "Inkomst";
export const GROCERIES = "Mat";
/** Neither income nor spending, such as a purchase that was returned and the money that came back. Set per purchase. */
export const IGNORED = "Räknas inte";
/** Small shops for small things, kept apart from the grocery stores. */
export const KIOSK = "Kiosk & närbutik";
/** Fast food, cafés and the like. What looks like a restaurant is a nice one unless it is listed here or the user has said it is casual. */
export const CASUAL = "Casual restaurang";
export const FINE = "Fin restaurang";
/** Swish to and from people. Both directions, so that being paid back lowers what was spent instead of being income. */
export const SWISH = "Swish";
export const CATEGORIES = [GROCERIES, KIOSK, CASUAL, FINE, "Utekvällar", "Alkohol", "Boende", "Transport", "Resor", "Abonnemang", "Hobbyprojekt", "Shopping", "Presenter", "Olyckor", "Hälsa", "Nöje", "Kontanter", SWISH, "Övrigt", INCOME, TRANSFER, IGNORED];

/**
 * The few groups a budget is set for: what one can choose to spend less on, few enough to keep in mind. The fixed one
 * has no budget. A category that is in none of them belongs to the last.
 */
export const BUDGETS: { name: string; categories: string[]; fixed?: boolean }[] = [
  { name: "Mat hemma", categories: [GROCERIES] },
  { name: "Äta ute", categories: [CASUAL, FINE, KIOSK] },
  { name: "Utgång och nöje", categories: ["Utekvällar", "Alkohol", "Nöje"] },
  { name: "Resor", categories: ["Resor", "Transport"] },
  { name: "Allt annat", categories: ["Hobbyprojekt", "Shopping", "Presenter", "Olyckor", "Hälsa", "Kontanter", SWISH, "Övrigt"] },
  { name: "Boende och fast", categories: ["Boende", "Abonnemang"], fixed: true },
];

/** Grocery chains, used to tell which receipts resemble a purchase without one. */
const CHAINS = ["willys", "hemkop", "coop", "ica", "lidl", "city gross", "mathem", "tempo", "matoppet", "stora coop", "xtra", "handlarn", "pressbyran", "7 eleven"];

const WORDS: [string, string[]][] = [
  [SWISH, ["swish skickad", "swish mottagen"]],
  [TRANSFER, ["avanza", "nordnet", "eget konto", "egen overforing", "overforing egna konton", "sparkonto"]],
  [GROCERIES, ["willys", "hemkop", "coop", "ica", "lidl", "city gross", "mathem", "tempo", "matoppet", "xtra", "handlarn"]],
  [KIOSK, ["pressbyran", "7 eleven", "t snabben", "selecta", "kiosk", "narbutik", "servicebutik", "narlivs", "livs", "tobak"]],
  ["Alkohol", ["systembolaget"]],
  [CASUAL, ["lunch", "mcdonalds", "max burgers", "maxburgers", "restaurang max", "burger king", "burger", "burgers", "kfc", "subway", "sibylla", "pizza hut", "dominos", "five guys", "bastard burgers", "pizzeria", "pizza", "kebab", "falafel", "gatukok", "grill", "wok", "sushi", "cafe", "kafe", "bageri", "espresso house", "waynes", "foodora", "uber eats", "wolt"]],
  ["Utekvällar", ["pub", "bar", "nattklubb"]],
  // The bank cuts long names short, hence the halves.
  [FINE, ["restaurang", "restaurant", "restauran", "restaura", "restaur", "ristorante", "trattoria", "osteria", "bistro", "brasserie", "krog", "steakhouse"]],
  ["Boende", ["hyra", "bostad", "bolan", "brf", "vattenfall", "ellevio", "eon", "e on", "fortum", "tibber", "ikea", "bauhaus", "hornbach", "jula", "clas ohlson", "hemforsakring", "skandia", "avibetalning", "gjensidige"]],
  ["Transport", ["sl", "ul", "vasttrafik", "skanetrafiken", "circle k", "okq8", "preem", "st1", "ingo", "parkering", "easypark", "parkster", "taxi", "uber", "bolt", "voi", "tier", "ryde", "ubr"]],
  ["Resor", ["sj", "mtrx", "flixbus", "flix", "sas", "norwegian", "ryanair", "hotel", "hotell", "airbnb", "booking com"]],
  ["Hobbyprojekt", ["railway", "anthropic", "claude", "openai", "elevenlabs", "cloudflare", "github", "vercel", "hetzner"]],
  ["Abonnemang", ["spotify", "netflix", "hbo", "max com", "disney", "viaplay", "tv4", "youtube", "google", "apple com", "icloud", "telia", "tele2", "telenor", "tre", "comviq", "hallon", "vimla", "bredband", "bahnhof", "patreon"]],
  ["Hälsa", ["apotek", "apoteket", "apotea", "kronans", "vardcentral", "tandlakare", "folktandvarden", "sats", "nordic wellness", "gym", "friskis", "matchi", "optiker", "synsam"]],
  ["Shopping", ["hm", "h m", "zalando", "amazon", "amazonretail", "dressmann", "kjellco", "oob", "elgiganten", "netonnet", "webhallen", "inet", "komplett", "zara", "uniqlo", "stadium", "xxl", "ahlens", "nk", "lagerhaus", "klarna", "tradera", "blocket", "akademibokhandeln", "adlibris", "bokus", "biltema", "normal", "rusta", "dollarstore"]],
  ["Nöje", ["sf bio", "filmstaden", "bio", "ticketmaster", "tickster", "steam", "steamgames", "playstation", "nintendo", "xbox", "museum", "konsert", "teater"]],
  ["Kontanter", ["bankomat", "atm", "kontantuttag", "uttag"]],
];

const has = (padded: string, word: string) => padded.includes(` ${word} `);

/** Words that say how something was paid, not to whom. */
const NOISE = new Set(["kortkop", "kortkop uttag", "kort", "kop", "betalning", "swish", "autogiro", "bg", "pg", "bankgiro", "plusgiro", "reservation", "sek", "ab", "se", "zettle", "izettle", "k", "till", "fran"]);

/** What identifies the shop in a bank text: "KORTKÖP 261203 WILLYS UPPSALA 1234" -> "willys uppsala". */
export function merchantKey(description: string): string {
  const words = norm(description)
    .split(" ")
    .filter((w) => w && !/^\d+$/.test(w) && !NOISE.has(w));
  return words.slice(0, 3).join(" ") || norm(description);
}

/** The chain of a shop name or bank text, else its first two words. */
export function storeKey(name: string): string {
  const padded = ` ${norm(name)} `;
  return CHAINS.find((c) => has(padded, c)) ?? merchantKey(name).split(" ").slice(0, 2).join(" ");
}

export const isChain = (key: string) => (CHAINS as readonly string[]).includes(key);

/** Category by keyword, or null when no rule knows the shop. */
export function guessCategory(description: string): string | null {
  const padded = ` ${norm(description)} `;
  // Card terminals at McDonald's write "MCDSTHLMCENTRALE".
  if (/^ mcd[a-z]{4}/.test(padded)) return CASUAL;
  for (const [category, words] of WORDS) if (words.some((w) => has(padded, w))) return category;
  return null;
}
