-- Um registro já existente representa um indicador químico.
ALTER TABLE procedure_chemical_indicators
  ADD COLUMN IF NOT EXISTS indicator_kind TEXT NOT NULL DEFAULT 'chemical'
    CHECK (indicator_kind IN ('chemical', 'biological'));

-- NULL mantém a identificação pelo tipo de procedimento nos serviços legados.
ALTER TABLE services ADD COLUMN IF NOT EXISTS is_perforation BOOLEAN;
