ALTER TABLE professionals ADD COLUMN professional_category TEXT NOT NULL DEFAULT 'piercer'
  CHECK (professional_category IN ('piercer', 'tattoo'));

CREATE TABLE tattoo_clients (
  professional_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE RESTRICT,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  notes TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (professional_id, client_id)
);

CREATE TABLE tattoo_projects (
  id SERIAL PRIMARY KEY,
  professional_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  FOREIGN KEY (professional_id, client_id) REFERENCES tattoo_clients(professional_id, client_id),
  UNIQUE (id, professional_id, client_id)
);

ALTER TABLE appointments ADD COLUMN tattoo_project_id INTEGER,
  ADD COLUMN tattoo_executed_minutes INTEGER CHECK (tattoo_executed_minutes > 0),
  ADD CONSTRAINT appointments_tattoo_project_fk FOREIGN KEY (tattoo_project_id, professional_id, client_id)
    REFERENCES tattoo_projects(id, professional_id, client_id) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT appointments_tattoo_service_only CHECK (tattoo_project_id IS NULL OR
    (jewelry_id IS NULL AND jewelry_variant_id IS NULL AND service_id IS NULL AND jewelry_value = 0));

CREATE INDEX appointments_tattoo_professional_date ON appointments(professional_id, appointment_date)
  WHERE tattoo_project_id IS NOT NULL;
CREATE INDEX appointments_tattoo_project ON appointments(tattoo_project_id) WHERE tattoo_project_id IS NOT NULL;

CREATE TABLE tattoo_anamneses (
  appointment_id INTEGER PRIMARY KEY REFERENCES appointments(id) ON DELETE RESTRICT,
  template_version INTEGER,
  answers JSONB NOT NULL DEFAULT '{}',
  consent_text TEXT,
  signature_data_url TEXT,
  signed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
