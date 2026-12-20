const nonPiercingTypes = new Set(["retorno", "avaliacao", "troca de joia", "manutencao", "tatuagem"]);

// A categoria antigamente vinha preenchida como Piercing mesmo em serviços
// com um tipo explícito, como "Retorno". Preserve os registros legados.
// Só os rótulos completos vencem a categoria: "Retorno com perfuração",
// por exemplo, continua dependendo da classificação cadastrada.
export function isPiercing(category, name) {
  const type = String(name || "").trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  if (nonPiercingTypes.has(type)) return false;
  return /^(piercing|perfura[çc][ãa]o|perfura[çc][õo]es)(?:$|[\s/-])/i.test(String(category || name || "").trim());
}
