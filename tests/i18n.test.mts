import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogs,
  createI18n,
  defaultCurrency,
  getI18n,
  resolveLocale,
  validateCatalog,
} from "../lib/i18n/index.mts";
import { en } from "../lib/i18n/catalogs/en.mts";

test("every registered catalog has complete valid keys and messages", () => {
  for (const [locale, catalog] of Object.entries(catalogs)) {
    assert.deepEqual(validateCatalog(catalog, locale), []);
  }
});

test("stable text and accessibility keys resolve to English", () => {
  assert.equal(getI18n().t("brand.name"), "DeBro");
  assert.equal(getI18n().t("accessibility.skipToContent"), "Skip to main content");
});

test("regional English resolves to launch locale; unsupported and malformed locales fall back", () => {
  for (const locale of ["en", "en-US", "en-GB", "fr", "not_a_locale", "", "constructor"]) {
    assert.equal(resolveLocale(locale), "en");
    assert.equal(getI18n(locale).t("brand.name"), "DeBro");
  }
});

test("missing, blank, wrong-type and inherited translations fall back to English", () => {
  const invalid = [null, [], {}, { "brand.name": " " }, { "brand.name": 42 },
    { "brand.name": "{unsupported}" }, Object.create({ "brand.name": "Inherited" })];
  for (const catalog of invalid) {
    assert.equal(createI18n("en", catalog).t("brand.name"), "DeBro");
  }
  assert.equal(createI18n("en", { "brand.name": "Translated" }).t("brand.name"), "Translated");
});

test("unknown runtime keys and wrong message kinds use a safe generic fallback", () => {
  // @ts-expect-error Unknown keys are also rejected at compile time.
  assert.equal(getI18n().t("missing.key"), "Content unavailable");
  // @ts-expect-error Prototype properties are not translation keys.
  assert.equal(getI18n().t("toString"), "Content unavailable");
  // @ts-expect-error Plurals require an explicit count via plural().
  assert.equal(getI18n().t("accessibility.itemCount"), "Content unavailable");
});

test("English plural rules cover zero, one, multiple and fractional counts", () => {
  const i18n = getI18n();
  for (const [count, expected] of [[0, "0 items"], [1, "1 item"], [2, "2 items"], [1.5, "1.5 items"]] as const) {
    assert.equal(i18n.plural("accessibility.itemCount", count), expected);
  }
  assert.throws(() => i18n.plural("accessibility.itemCount", NaN), RangeError);
  assert.throws(() => i18n.plural("accessibility.itemCount", Infinity), RangeError);
});

test("new language catalogs work through the same API, including plural categories", () => {
  const catalog = { ...en, "accessibility.itemCount": {
    one: "{count} предмет", few: "{count} предмета", many: "{count} предметов", other: "{count} предмета",
  }, "preview.results": {
    one: "{count} демоактив", few: "{count} демоактива", many: "{count} демоактивов", other: "{count} демоактива",
  }, "broker.search.results": {
    one: "{count} актив", few: "{count} актива", many: "{count} активов", other: "{count} актива",
  }, "broker.table.results": {
    one: "{count} актив", few: "{count} актива", many: "{count} активов", other: "{count} актива",
  }, "history.page": {
    one: "Страница {count}", few: "Страница {count}", many: "Страница {count}", other: "Страница {count}",
  }, "history.trades": {
    one: "{count} сделка", few: "{count} сделки", many: "{count} сделок", other: "{count} сделки",
  }, "investment.validFor": {
    one: "Цена действительна {count} секунду", few: "Цена действительна {count} секунды",
    many: "Цена действительна {count} секунд", other: "Цена действительна {count} секунды",
  }, "investment.retryIn": {
    one: "Повтор через {count} секунду", few: "Повтор через {count} секунды",
    many: "Повтор через {count} секунд", other: "Повтор через {count} секунды",
  }, "portfolio.performance.holdingsCount": {
    one: "{count} позиция", few: "{count} позиции", many: "{count} позиций", other: "{count} позиции",
  } };
  assert.deepEqual(validateCatalog(catalog, "ru"), []);
  const i18n = createI18n("ru", catalog);
  assert.equal(i18n.plural("accessibility.itemCount", 1), "1 предмет");
  assert.equal(i18n.plural("accessibility.itemCount", 2), "2 предмета");
  assert.equal(i18n.plural("accessibility.itemCount", 5), "5 предметов");
});

test("invalid or incomplete translated plurals use complete English rules", () => {
  for (const message of [undefined, "bad", {}, { one: "{count} chose" },
    { one: "{count} chose", other: "{invalid} choses" }]) {
    const i18n = createI18n("fr", { "accessibility.itemCount": message });
    // French selects 'one' for zero; English fallback must select English 'other'.
    assert.equal(i18n.plural("accessibility.itemCount", 0), "0 items");
  }
});

test("catalog validation rejects missing/unknown keys, empty text and mismatched shapes", () => {
  const catalog: Record<string, unknown> = { ...en, "unexpected.key": "Extra" };
  delete catalog["home.title"];
  catalog["brand.name"] = " ";
  catalog["home.status"] = { other: "Wrong type" };
  const errors = validateCatalog(catalog, "en");
  assert.equal(errors.length, 4);
  for (const key of ["home.title", "brand.name", "home.status", "unexpected.key"]) {
    assert.ok(errors.some((error) => error.includes(key)));
  }
  assert.deepEqual(validateCatalog([], "en"), ["Catalog must be an object"]);
});

test("catalog validation catches missing locale plural forms and invalid placeholders", () => {
  assert.ok(validateCatalog(en, "ru").some((error) => error.includes("accessibility.itemCount")));
  for (const message of [
    { one: "{count} item", other: "{total} items" },
    { one: "{count} item", other: "{count} items", unexpected: "{count} items" },
    { one: "item", other: "items" },
  ]) {
    assert.ok(validateCatalog({ ...en, "accessibility.itemCount": message }, "en").length > 0);
  }
  assert.ok(validateCatalog(en, "not_a_locale").some((error) => error.includes("locale")));
});

test("numbers use locale separators and support explicit formatting options", () => {
  assert.equal(getI18n().number(1234.56), "1,234.56");
  assert.equal(createI18n("de-DE", en).number(1234.56), "1.234,56");
  assert.equal(getI18n().number(0.125, { style: "percent", maximumFractionDigits: 1 }), "12.5%");
});

test("display currency defaults to USD and explicit currencies retain their identity", () => {
  assert.equal(defaultCurrency, "USD");
  assert.equal(getI18n().currency(1234.5), "$1,234.50");
  assert.equal(createI18n("de-DE", en).currency(1234.5), "1.234,50\u00a0$");
  assert.equal(getI18n().currency(12, "EUR"), "€12.00");
});

test("dates use locale formatting with deterministic UTC and explicit timezone overrides", () => {
  const instant = new Date("2026-01-01T01:30:00Z");
  assert.equal(getI18n().date(instant), "Jan 1, 2026");
  assert.equal(createI18n("de-DE", en).date(instant), "1. Jan. 2026");
  assert.equal(getI18n().date(instant, { timeZone: "America/Los_Angeles" }), "Dec 31, 2025");
  assert.equal(getI18n().date(instant.getTime()), "Jan 1, 2026");
});

test("invalid Intl locales use English formatting without throwing", () => {
  const i18n = createI18n("not_a_locale", {});
  assert.equal(i18n.locale, "en");
  assert.equal(i18n.currency(12), "$12.00");
});


test("date and time style options work without conflicting component defaults", () => {
  const instant = new Date("2026-01-01T01:30:00Z");
  assert.equal(getI18n().date(instant, { dateStyle: "short" }), "1/1/26");
  assert.equal(getI18n().date(instant, { timeStyle: "short" }), "1:30 AM");
  assert.equal(getI18n().date(instant, { dateStyle: "short", timeStyle: "short" }), "1/1/26, 1:30 AM");
});


test("an undefined timezone still uses UTC on a host in a different timezone", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(getI18n().date(new Date("2026-01-01T01:30:00Z"), { timeZone: undefined }), "Jan 1, 2026");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
