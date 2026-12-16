ALTER TABLE procedure_chemical_indicators ADD COLUMN IF NOT EXISTS crop_filename TEXT;
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS appointment_id INTEGER,
 ADD COLUMN IF NOT EXISTS appointment_client_id INTEGER,
 ADD COLUMN IF NOT EXISTS appointment_professional_id INTEGER;
CREATE INDEX IF NOT EXISTS ix_stock_appointment ON stock_movements(appointment_id) WHERE appointment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_pending_completion ON appointments(professional_id, appointment_date)
 WHERE status IN ('em_atendimento','chegou','confirmado');

ALTER TABLE jewelry_inventory ADD COLUMN IF NOT EXISTS launch_started_at TIMESTAMPTZ;
-- Para marcações anteriores sem data conhecida, conceder um ciclo inteiro.
UPDATE jewelry_inventory SET launch_started_at=now() WHERE is_new=1 AND launch_started_at IS NULL;
CREATE OR REPLACE FUNCTION catalog_launch_start() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_new <> 1 THEN NEW.launch_started_at := NULL;
  ELSIF TG_OP='INSERT' OR OLD.is_new <> 1 THEN NEW.launch_started_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS track_catalog_launch ON jewelry_inventory;
CREATE TRIGGER track_catalog_launch BEFORE INSERT OR UPDATE OF is_new ON jewelry_inventory
FOR EACH ROW EXECUTE FUNCTION catalog_launch_start();
