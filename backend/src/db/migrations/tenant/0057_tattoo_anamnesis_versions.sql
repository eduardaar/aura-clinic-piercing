CREATE TABLE tattoo_anamnesis_versions (
  id SERIAL PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  professional_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE RESTRICT,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version > 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  draft JSONB NOT NULL DEFAULT '{}',
  snapshot JSONB,
  signature JSONB,
  signed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (client_id, professional_id, version),
  CHECK ((signed_at IS NULL AND snapshot IS NULL AND signature IS NULL) OR
         (signed_at IS NOT NULL AND snapshot IS NOT NULL AND signature IS NOT NULL AND draft = '{}'::jsonb))
);

CREATE UNIQUE INDEX tattoo_anamnesis_open_draft
  ON tattoo_anamnesis_versions (client_id, professional_id, COALESCE(appointment_id, 0))
  WHERE signed_at IS NULL;

CREATE INDEX tattoo_anamnesis_signed_cpf
  ON tattoo_anamnesis_versions ((snapshot->'personal'->>'cpf')) WHERE signed_at IS NOT NULL;

CREATE FUNCTION preserve_signed_tattoo_anamnesis() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Uma ficha de tatuagem assinada é imutável' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tattoo_anamnesis_immutable
  BEFORE UPDATE OR DELETE ON tattoo_anamnesis_versions
  FOR EACH ROW EXECUTE FUNCTION preserve_signed_tattoo_anamnesis();
