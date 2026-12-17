// Cadastros antigos sem categoria usam o tipo do procedimento.
export function isPiercing(category, name) {
  return /^(piercing|perfura[çc][ãa]o|perfura[çc][õo]es)(?:$|[\s/-])/i.test(String(category || name || "").trim());
}
