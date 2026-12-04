ALTER TABLE jewelry_inventory ADD COLUMN composition_kind TEXT NOT NULL DEFAULT 'unit'
  CHECK (composition_kind IN ('unit', 'component', 'composed'));

CREATE TABLE jewelry_compositions (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES jewelry_inventory(id) ON DELETE RESTRICT,
  variant_id INTEGER REFERENCES jewelry_variants(id) ON DELETE RESTRICT,
  favorite BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX jewelry_compositions_target ON jewelry_compositions(product_id, COALESCE(variant_id,0));

CREATE TABLE jewelry_composition_components (
  id SERIAL PRIMARY KEY,
  composition_id INTEGER NOT NULL REFERENCES jewelry_compositions(id) ON DELETE CASCADE,
  component_id INTEGER NOT NULL REFERENCES jewelry_inventory(id) ON DELETE RESTRICT,
  variant_id INTEGER REFERENCES jewelry_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  allocation_weight INTEGER CHECK (allocation_weight > 0)
);
CREATE UNIQUE INDEX jewelry_composition_components_target
  ON jewelry_composition_components(composition_id, component_id, COALESCE(variant_id,0));
CREATE INDEX jewelry_composition_components_item ON jewelry_composition_components (component_id);

CREATE TABLE jewelry_composition_operations (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES jewelry_inventory(id) ON DELETE RESTRICT,
  variant_id INTEGER REFERENCES jewelry_variants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('purchase', 'assemble', 'disassemble', 'use', 'return', 'sale', 'sale_return', 'adjust')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  reason TEXT NOT NULL,
  recipe JSONB NOT NULL DEFAULT '[]',
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  appointment_line_id INTEGER,
  professional_id INTEGER REFERENCES professionals(id) ON DELETE SET NULL,
  request_key TEXT UNIQUE,
  reversed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX jewelry_composition_operations_appointment ON jewelry_composition_operations(appointment_id)
  WHERE appointment_id IS NOT NULL;

ALTER TABLE stock_movements
  ADD COLUMN composition_operation_id INTEGER REFERENCES jewelry_composition_operations(id) ON DELETE RESTRICT,
  ADD COLUMN composition_cost_cents BIGINT CHECK (composition_cost_cents >= 0),
  ADD COLUMN composition_lots JSONB;
CREATE INDEX stock_movements_composition ON stock_movements(composition_operation_id)
  WHERE composition_operation_id IS NOT NULL;

ALTER TABLE inventory_item_lots
  ADD COLUMN composition_operation_id INTEGER REFERENCES jewelry_composition_operations(id) ON DELETE RESTRICT;
ALTER TABLE purchase_order_items ADD COLUMN composition_snapshot JSONB;
