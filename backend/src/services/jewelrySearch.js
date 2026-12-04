import { foldSearch } from "./textSearch.js";

const filterFields = {
  material: "material",
  color: "color",
  size: "size",
  thickness: "thickness",
  length: "length",
  diameter: "diameter",
  top_size_mm: "top_size_mm",
  thread_type: "thread_type",
  supplier: "supplier",
};

const itemTerms = [
  "j.name",
  "j.description",
  "j.category",
  "j.subcategory",
  "j.sku",
  "j.gtin",
  "j.supplier_item_code",
  "j.stone",
  "j.piercing_type",
];
const variantTerms = [
  "sku",
  "gtin",
  "supplier_item_code",
  "variation_name",
  "material",
  "color",
  "stone_color",
  "size",
  "thickness",
  "length",
  "length_mm",
  "diameter",
  "thread_type",
  "top_size_mm",
];
const baseTerms = ["material", "color", "size", "thickness", "stem_length", "thread_type", "top_size_mm"];

function normalizedSql(columns) {
  const joined = `concat_ws(' ',${columns.join(",")})`;
  return `regexp_replace(translate(lower(${joined}), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]+',' ','g')`;
}

function likeLiteral(text) {
  return `%${text.replace(/[\\%_]/g, "\\$&")}%`;
}

export function buildJewelrySearch(query = {}) {
  const value = String(query.search ?? "")
    .trim()
    .slice(0, 120);
  const normalized = foldSearch(value)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const isPontoDeLuz = /\bponto de luz\b/.test(normalized);
  const words = (isPontoDeLuz ? normalized.replace(/\bponto de luz\b/g, "") : normalized)
    .split(" ")
    .filter(Boolean)
    .slice(0, 14);
  const exactCode = /^(?:[a-z0-9]+[-_][a-z0-9-]+|\d{6,})$/i.test(value) && /\d/.test(value);
  const selectedFilters = Object.keys(filterFields).filter((key) => query[key]);
  if (!words.length && !isPontoDeLuz && !selectedFilters.length) return null;

  function conditions(withVariant) {
    const params = [];
    const parts = [];
    if (exactCode) {
      parts.push(
        `(${[...itemTerms.slice(4, 7), ...(withVariant ? ["v.sku", "v.gtin", "v.supplier_item_code"] : [])]
          .map((column) => `upper(COALESCE(${column},''))=?`)
          .join(" OR ")})`,
      );
      params.push(...Array(withVariant ? 6 : 3).fill(value.toUpperCase()));
      if (/^\d+$/.test(value)) {
        parts[parts.length - 1] = `(${parts.at(-1)} OR j.id::text=?)`;
        params.push(value);
      }
    } else if (words.length || isPontoDeLuz) {
      const text = normalizedSql([
        ...itemTerms,
        ...(withVariant ? variantTerms.map((key) => `v.${key}`) : baseTerms.map((key) => `j.${key}`)),
      ]);
      const terms = [];
      if (/^\d+$/.test(value)) {
        terms.push("j.id::text=?");
        params.push(value);
      }
      const clauses = words.map((word) => {
        params.push(likeLiteral(word === "dourada" || word === "dourado" ? "dourad" : word));
        return `${text} LIKE ?`;
      });
      if (isPontoDeLuz) clauses.push(`${text} ~ '(^| )(ponto de luz|cristal|zirconia|brilhante)( |$)'`);
      terms.push(`(${clauses.join(" AND ")})`);
      parts.push(`(${terms.join(" OR ")})`);
    }
    for (const key of selectedFilters) {
      const base = key === "length" ? "j.stem_length" : key === "diameter" ? "NULL" : `j.${filterFields[key]}`;
      const column = withVariant
        ? `COALESCE(NULLIF(CAST(v.${filterFields[key]} AS text),''),CAST(${base} AS text),'')`
        : `COALESCE(CAST(${base} AS text),'')`;
      parts.push(`${column} ILIKE ?`);
      params.push(likeLiteral(String(query[key])));
    }
    return { sql: parts.join(" AND "), params };
  }
  const variant = conditions(true);
  const base = conditions(false);
  return {
    sql: `(EXISTS (SELECT 1 FROM jewelry_variants v WHERE v.jewelry_id=j.id AND v.is_active=1 AND ${variant.sql})
      OR (NOT EXISTS (SELECT 1 FROM jewelry_variants v WHERE v.jewelry_id=j.id AND v.is_active=1) AND ${base.sql}))`,
    params: [...variant.params, ...base.params],
  };
}
