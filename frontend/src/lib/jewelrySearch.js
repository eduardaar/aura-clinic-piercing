import { levenshtein, normalizeSearch } from "./smartSearch.js";

export const jewelryFilters = [
  ["category", "Categoria"],
  ["material", "Material"],
  ["color", "Cor"],
  ["stone_color","Cor da pedraria"],
  ["subcategory", "Subcategoria"],
  ["thickness", "Espessura"],
  ["length", "Comprimento"],
  ["size", "Tamanho"],
  ["thread_type", "Tipo de fechamento"],
];

const itemWords = ["name", "description", "category", "subcategory", "stone", "piercing_type", "variation_label"];
const variantWords = [
  "variation_name","model","modelo",
  "material",
  "color",
  "stone_color",
  "size",
  "top_size_mm",
  "thickness",
  "stem_length",
  "length",
  "length_mm",
  "diameter",
  "thread_type",
  "closure_type",
];
const codeWords = ["sku", "gtin", "supplier_item_code", "internal_code", "code"];
const pointOfLight = /\b(?:ponto de luz|cristal|zirconia|brilhante)\b/;

export const stockVariants = (item) =>
  (Array.isArray(item.variants) ? item.variants : []).filter((variant) => Number(variant.is_active ?? 1) === 1);

function codesOf(item) {
  return (item ? codeWords.map((key) => item[key]) : [])
    .filter(Boolean)
    .map((value) => String(value).trim().toUpperCase());
}

function field(item, variant, key) {
  return variant?.[key] || item[key] || (key === "length" ? item.stem_length : "") || "";
}

export function indexJewelry(options) {
  const seen=new Set();
  return options.flatMap((item) => {
    const variants = stockVariants(item);
    return (variants.length ? variants : [null]).map((variant) => {
      const codes = codesOf(variant);
      const productCodes = codesOf(item);
      const criteria = Object.fromEntries(jewelryFilters.map(([key]) => [key, String(field(item, variant, key))]));
      const text = normalizeSearch(
        [
          ...itemWords.map((key) => item[key]),
          ...variantWords.map((key) => field(item, variant, key)),
          ...codes,
          ...productCodes,
        ]
          .filter(Boolean)
          .join(" "),
      );
      return {
        item,
        variant,
        criteria,
        codes,
        productCodes,
        key: variant ? `${item.id}-v${variant.id}` : String(item.id),
        text,
        words: [...new Set(text.split(" "))],
      };
    });
  }).filter(row=>{
    if(seen.has(row.key)) return false;
    seen.add(row.key);
    return true;
  });
}

export function matchJewelry(index, query, filters, available, separateVariants, limit = 200) {
  const raw = String(query || "")
    .trim()
    .slice(0, 120);
  const code = raw.toUpperCase();
  const normalizeQuery = normalizeSearch(raw);
  const phrase = /\bponto de luz\b/.test(normalizeQuery);
  const terms = (phrase ? normalizeQuery.replace(/\bponto de luz\b/g, "") : normalizeQuery).split(" ").filter(Boolean);
  const approximate = !/\d/.test(raw);
  const explicitCode = /^(?:[a-z0-9]+[-_/.][a-z0-9-]+|\d{6,})$/i.test(raw) && /\d/.test(raw);
  const exact = raw
    ? index.filter(
        (row) =>
          row.codes.includes(code) ||
          row.productCodes.includes(code) ||
          (/^\d+$/.test(raw) && String(row.item.id) === raw),
      )
    : [];
  const searchingExact = exact.length > 0;
  const results = [];
  const groups = new Map();
  const activeCriteria = Object.entries(filters).filter(([key, value]) => value && key !== "stock");
  for (const row of searchingExact ? exact : index) {
    if (!activeCriteria.every(([key, value]) => row.criteria[key] === value)) continue;
    if (filters.stock && (filters.stock === "available") !== available(row)) continue;
    if (!searchingExact && raw) {
      const codeMatch = [...row.codes, ...row.productCodes].some((entry) => entry.includes(code));
      if (!codeMatch && (explicitCode || (phrase && !pointOfLight.test(row.text)))) continue;
      if (
        !codeMatch &&
        !terms.every(
          (term) =>
            row.text.includes(term) ||
            (approximate &&
              term.length >= 4 &&
              row.words.some((word) => Math.abs(word.length - term.length) <= 1 && levenshtein(word, term) <= 1)),
        )
      )
        continue;
    }
    if (separateVariants) {
      results.push(row);
      if (results.length >= limit) break;
      continue;
    }
    const previous = groups.get(row.item.id);
    if (!previous || (!available(previous) && available(row))) groups.set(row.item.id, row);
  }
  return separateVariants ? results : [...groups.values()].slice(0, limit);
}
