// Country rules: which currency a customer is billed in, metric or imperial takeoffs, what the trade calls the board
// and the addendum, and how the billing address is written. Pure, safe on server and client.
// India is left out on purpose: this is an export service and Stripe India requires a non-India billing address for
// export payments (docs/SPEC.md, rules that never bend).
import type { Currency } from "./pricing";

export type UnitSystem = "imperial" | "metric";

/** ISO 3166-1 alpha-2 codes, India removed. */
const CODES =
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IQ IS IT JE JM JO JP KE KG KH KI KM KN KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RW SA SB SC SE SG SH SI SK SL SM SN SO SR SS ST SV SX SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW".split(
    " ",
  );

const FALLBACK_NAMES: Record<string, string> = { XK: "Kosovo" };

function nameOf(code: string): string {
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "region" });
    return dn.of(code) ?? FALLBACK_NAMES[code] ?? code;
  } catch {
    return FALLBACK_NAMES[code] ?? code;
  }
}

/** Countries first by how often contractors from there use us, then A-Z. */
const PINNED = ["US", "GB", "CA", "AU", "NZ", "IE", "AE", "SG"];

export const COUNTRIES: { code: string; name: string }[] = (() => {
  const all = CODES.map((code) => ({ code, name: nameOf(code) }));
  const pinned = PINNED.map((c) => all.find((x) => x.code === c)!).filter(Boolean);
  const rest = all.filter((x) => !PINNED.includes(x.code)).sort((a, b) => a.name.localeCompare(b.name, "en"));
  return [...pinned, ...rest];
})();

export const PINNED_COUNTRY_COUNT = PINNED.length;

export const isAllowedCountry = (code: string | null | undefined) => !!code && code.toUpperCase() !== "IN" && CODES.includes(code.toUpperCase());

export const countryName = (code: string | null | undefined) => COUNTRIES.find((c) => c.code === code)?.name ?? code ?? "";

const EURO = new Set([
  "AT", "BE", "HR", "CY", "EE", "FI", "FR", "DE", "GR", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PT", "SK", "SI", "ES",
  "AD", "MC", "SM", "VA", "ME", "XK", "GF", "GP", "MQ", "RE", "YT", "BL", "MF", "PM", "AX",
]);

/** Billing currency for a country: the local one when we price in it, else euros in Europe, else US dollars. */
export function currencyForCountry(code: string | null | undefined): Currency {
  const c = (code ?? "").toUpperCase();
  if (c === "GB" || c === "IM" || c === "JE" || c === "GG") return "gbp";
  if (EURO.has(c)) return "eur";
  if (c === "AU") return "aud";
  if (c === "CA") return "cad";
  if (c === "AE") return "aed";
  if (c === "SG") return "sgd";
  if (c === "NZ") return "nzd";
  // Rest of Europe (Switzerland, Nordics outside the euro, Poland, Czechia, ...) is billed in euros.
  if (["CH", "LI", "NO", "SE", "DK", "IS", "PL", "CZ", "HU", "RO", "BG", "FO", "GL"].includes(c)) return "eur";
  return "usd";
}

/** Imperial only in the US (and its territories); metric everywhere else. The customer can change it. */
export function unitSystemForCountry(code: string | null | undefined): UnitSystem {
  const c = (code ?? "").toUpperCase();
  return ["US", "PR", "GU", "VI", "AS", "MP", "UM", "LR", "MM"].includes(c) ? "imperial" : "metric";
}

export type TradeWords = {
  /** "drywall", "plasterboard", "drywall/gypsum board" */
  board: string;
  /** Capitalised for titles. */
  Board: string;
  /** "addendum" or "tender addendum" */
  addendum: string;
  Addendum: string;
  addenda: string;
  /** Short name for one revision document: "Addendum 1" vs "Tender addendum 1". */
  addendumShort: string;
};

const PLASTERBOARD = new Set(["GB", "AU", "NZ", "IE", "IM", "JE", "GG"]);

export function tradeWords(code: string | null | undefined): TradeWords {
  const c = (code ?? "").toUpperCase();
  if (c === "US" || c === "CA" || c === "" || c === "PR") {
    return { board: "drywall", Board: "Drywall", addendum: "addendum", Addendum: "Addendum", addenda: "addenda", addendumShort: "Addendum" };
  }
  if (PLASTERBOARD.has(c)) {
    return {
      board: "plasterboard",
      Board: "Plasterboard",
      addendum: "tender addendum",
      Addendum: "Tender addendum",
      addenda: "tender addenda",
      addendumShort: "Addendum",
    };
  }
  return {
    board: "drywall/gypsum board",
    Board: "Drywall/gypsum board",
    addendum: "addendum",
    Addendum: "Addendum",
    addenda: "addenda",
    addendumShort: "Addendum",
  };
}

// ---------- billing address format ----------

/** Countries without postal codes (Stripe accepts an address without one there). */
const NO_POSTAL = new Set(
  "AE AG AO AW BF BI BJ BO BS BW BZ CD CF CG CI CK CM DJ DM ER FJ GA GD GH GM GN GQ GY HK KI KM KN KP LC ML MO MR MS MW NR NU QA RW SB SC SL SO SR SS ST SY TD TF TG TK TL TO TT TV UG VU YE ZW".split(" "),
);

export type AddressFormat = {
  stateLabel: string;
  stateRequired: boolean;
  /** Hide the state field: the country does not use one on addresses. */
  stateHidden: boolean;
  postalLabel: string;
  postalRequired: boolean;
  postalHidden: boolean;
  postalPlaceholder: string;
  cityLabel: string;
  /** Order of the city/state/postal row as it is written in that country. */
  order: ("city" | "state" | "postal")[];
};

export function addressFormat(code: string | null | undefined): AddressFormat {
  const c = (code ?? "").toUpperCase();
  const base: AddressFormat = {
    stateLabel: "State or region (optional)",
    stateRequired: false,
    stateHidden: false,
    postalLabel: "Postal code",
    postalRequired: !NO_POSTAL.has(c),
    postalHidden: NO_POSTAL.has(c),
    postalPlaceholder: "",
    cityLabel: "City",
    order: ["city", "state", "postal"],
  };
  switch (c) {
    case "US":
      return { ...base, stateLabel: "State", stateRequired: true, postalLabel: "ZIP code", postalPlaceholder: "78745" };
    case "CA":
      return { ...base, stateLabel: "Province", stateRequired: true, postalPlaceholder: "M5V 2T6" };
    case "AU":
      return { ...base, stateLabel: "State or territory", stateRequired: true, postalLabel: "Postcode", postalPlaceholder: "2000", cityLabel: "Suburb or town" };
    case "GB":
      return { ...base, stateLabel: "County (optional)", postalLabel: "Postcode", postalPlaceholder: "M1 1AE", cityLabel: "Town or city", order: ["city", "state", "postal"] };
    case "IE":
      return { ...base, stateLabel: "County", stateRequired: true, postalLabel: "Eircode", postalPlaceholder: "D02 X285", cityLabel: "Town or city" };
    case "NZ":
      return { ...base, stateLabel: "Region (optional)", postalLabel: "Postcode", postalPlaceholder: "1010", cityLabel: "Town or city" };
    case "AE":
      return { ...base, stateLabel: "Emirate", stateRequired: true, cityLabel: "City or area" };
    case "SG":
      return { ...base, stateHidden: true, postalPlaceholder: "018989", order: ["postal", "city", "state"] };
    case "DE":
    case "FR":
    case "NL":
    case "ES":
    case "IT":
    case "AT":
    case "BE":
    case "CH":
    case "SE":
    case "NO":
    case "DK":
    case "FI":
    case "PL":
    case "PT":
      return { ...base, stateHidden: c !== "ES" && c !== "IT", stateLabel: c === "ES" ? "Province (optional)" : c === "IT" ? "Province (optional)" : base.stateLabel, order: ["postal", "city", "state"] };
    default:
      return base;
  }
}

/** Countries where a state or province is part of a complete billing address. */
export const NEEDS_STATE = new Set(["US", "CA", "AU", "IE", "AE"]);

/** Postal code is optional in this country (no postcodes in use). */
export const postalOptional = (code: string | null | undefined) => NO_POSTAL.has((code ?? "").toUpperCase());
