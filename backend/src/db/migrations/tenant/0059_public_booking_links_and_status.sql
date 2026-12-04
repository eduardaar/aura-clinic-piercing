ALTER TABLE appointments ADD COLUMN requires_whatsapp_confirmation BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE public_booking_links (
  id SERIAL PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  CHECK (expires_at > created_at),
  CHECK (appointment_id IS NULL OR used_at IS NOT NULL)
);
CREATE INDEX public_booking_links_appointment ON public_booking_links(appointment_id) WHERE appointment_id IS NOT NULL;

CREATE TABLE public_booking_status_history (
  id SERIAL PRIMARY KEY,
  appointment_id INTEGER NOT NULL,
  previous_status TEXT,
  next_status TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX public_booking_history_appointment ON public_booking_status_history(appointment_id, id);

CREATE FUNCTION record_public_booking_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous TEXT;
BEGIN
  IF NEW.source IS DISTINCT FROM 'public_booking' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    previous := OLD.status;
    IF previous IS NOT DISTINCT FROM NEW.status THEN
      RETURN NEW;
    END IF;
  END IF;
  INSERT INTO public_booking_status_history(appointment_id, previous_status, next_status)
  VALUES (NEW.id, previous, NEW.status);
  RETURN NEW;
END;
$$;

CREATE TRIGGER public_booking_status_changed
AFTER INSERT OR UPDATE OF status ON appointments
FOR EACH ROW EXECUTE FUNCTION record_public_booking_status();
