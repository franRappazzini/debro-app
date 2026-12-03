import { en } from "./catalogs/en.mts";

export const defaultLocale = "en";
export const defaultCurrency = "USD";
export const catalogs = { en } as const;
export type Locale = keyof typeof catalogs;
export type MessageKey = keyof typeof en;
type TextKey = {
  [K in MessageKey]: (typeof en)[K] extends string ? K : never;
}[MessageKey];
type PluralKey = Exclude<MessageKey, TextKey>;
type PluralMessage = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own(value: unknown, key: string): unknown {
  return record(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

function intlLocale(locale: string): string {
  try {
    return Intl.NumberFormat.supportedLocalesOf(locale)[0] ?? defaultLocale;
  } catch {
    return defaultLocale;
  }
}

export function resolveLocale(requested: string): Locale {
  const locale = intlLocale(requested);
  const language = locale.split("-")[0];
  if (Object.hasOwn(catalogs, locale)) return locale as Locale;
  return Object.hasOwn(catalogs, language) ? (language as Locale) : defaultLocale;
}

function validText(value: unknown): value is string {
  // Plain text only. Interpolation is intentionally limited to plural {count}.
  return typeof value === "string" && value.trim().length > 0 && !/[{}]/u.test(value);
}

function validPlural(value: unknown, locale: string): value is PluralMessage {
  if (!record(value)) return false;
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  const allowed = ["zero", "one", "two", "few", "many", "other"];
  return (
    [...categories, "other"].every((key) => Object.hasOwn(value, key)) &&
    Object.entries(value).every(
      ([key, text]) =>
        allowed.includes(key) &&
        typeof text === "string" &&
        text.includes("{count}") &&
        validText(text.replaceAll("{count}", "0")),
    )
  );
}

/** Validate complete catalogs in CI; runtime fallbacks still protect partial/bad data. */
export function validateCatalog(catalog: unknown, locale: string): string[] {
  if (!record(catalog)) return ["Catalog must be an object"];
  const errors: string[] = [];
  const resolved = intlLocale(locale);
  if (resolved !== locale) errors.push(`Invalid or unsupported Intl locale: ${locale}`);
  for (const [key, reference] of Object.entries(en)) {
    const value = own(catalog, key);
    if (!(typeof reference === "string" ? validText(value) : validPlural(value, resolved))) {
      errors.push(`Missing or invalid message: ${key}`);
    }
  }
  for (const key of Object.keys(catalog)) {
    if (!Object.hasOwn(en, key)) errors.push(`Unknown message key: ${key}`);
  }
  return errors;
}

/** Native Intl and plain-text catalogs: no routing, client provider, or message parser. */
export function createI18n(requestedLocale: string, catalog: unknown) {
  const locale = intlLocale(requestedLocale);
  return {
    locale,
    t(key: TextKey): string {
      const reference = own(en, key);
      if (typeof reference !== "string") return en["common.unavailable"];
      const translated = own(catalog, key);
      return validText(translated) ? translated : reference;
    },
    plural(key: PluralKey, count: number): string {
      if (!Number.isFinite(count)) throw new RangeError("Plural count must be finite");
      const reference = own(en, key);
      if (!validPlural(reference, defaultLocale)) return en["common.unavailable"];
      const translated = own(catalog, key);
      const translatedValid = validPlural(translated, locale);
      const message = translatedValid ? translated : reference;
      const category = new Intl.PluralRules(translatedValid ? locale : defaultLocale).select(count);
      return (message[category] ?? message.other).replaceAll(
        "{count}",
        new Intl.NumberFormat(locale).format(count),
      );
    },
    number(value: number, options: Intl.NumberFormatOptions = {}): string {
      return new Intl.NumberFormat(locale, options).format(value);
    },
    decimal(value: string, options: Intl.NumberFormatOptions = {}): string {
      // Intl accepts exact decimal strings without converting them to binary64.
      return new Intl.NumberFormat(locale, options).format(value as `${number}`);
    },
    currency(value: number, currency = defaultCurrency): string {
      return new Intl.NumberFormat(locale, { style: "currency", currency }).format(value);
    },
    date(value: Date | number, options: Intl.DateTimeFormatOptions = {}): string {
      // Explicit UTC default avoids server/browser or host time-zone differences.
      return new Intl.DateTimeFormat(locale, {
        ...(options.dateStyle || options.timeStyle
          ? {}
          : { year: "numeric", month: "short", day: "numeric" }),
        ...options,
        timeZone: options.timeZone ?? "UTC",
      }).format(value);
    },
  };
}

export function getI18n(requestedLocale: string = defaultLocale) {
  const locale = resolveLocale(requestedLocale);
  return createI18n(locale, catalogs[locale]);
}
