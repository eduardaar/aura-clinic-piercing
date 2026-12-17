ALTER TABLE tattoo_anamnesis_versions
  ADD COLUMN share_hash TEXT,
  ADD COLUMN share_expires_at TIMESTAMPTZ,
  ADD COLUMN remote_submission JSONB;

CREATE UNIQUE INDEX tattoo_share_hash ON tattoo_anamnesis_versions(share_hash)
  WHERE share_hash IS NOT NULL;
CREATE INDEX tattoo_session_forms ON tattoo_anamnesis_versions(appointment_id, professional_id);

-- Uma resposta devolvida para correção não substitui o documento anterior.
CREATE TABLE tattoo_anamnesis_returns (
  version_id INTEGER NOT NULL REFERENCES tattoo_anamnesis_versions(id),
  revision INTEGER NOT NULL,
  submission JSONB NOT NULL,
  returned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(version_id, revision)
);
