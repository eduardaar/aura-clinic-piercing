export function isPerforation(name, explicitType) {
  if (typeof explicitType === "boolean") return explicitType;
  const type = String(name ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase();
  // A categoria comercial "Piercing" também inclui cursos, retornos e
  // aplicações dentais. O nome só é usado quando o tipo ainda não foi definido.
  return /^perfurac(?:ao|oes)(?:$|[\s:/(–—-])/.test(type) ||
    /^(?:piercing|(?:piercing\s+)?(?:helix|anti[ -]?helix|septo|nostril|tragus|conch|daith|rook|snug|industrial))$/.test(type);
}
