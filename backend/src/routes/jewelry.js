import { buildJewelrySearch } from "../services/jewelrySearch.js";
// Rotas de estoque de joalherias: produtos, variacoes e movimentacoes.
import { Router } from "express";
import multer from "multer";
import bwipjs from "bwip-js";
import QRCode from "qrcode";
import { withFeature } from "../middleware/withDb.js";
import { authorizePermission } from "../middleware/requirePermission.js";
import { requireFeature } from "../services/subscriptions.js";
import { P } from "../config/permissions.js";
import { boolNumber, elegantProductName, variantStatus, variantFromLegacy } from "../services/utils.js";
import {
  attachVariants,
  generateSku,
  isUniqueViolation,
  jewelrySkuExists,
  replaceJewelryVariants,
  assertNonNegativeStockQuantity,
  syncProductImages,
  cleanImageUrl,
  syncProductInventory,
  redactInventoryCosts,
  SkuConflictError,
  InvalidStockQuantityError
} from "../services/inventory.js";
import { validateBody } from "../middleware/validate.js";
import { jewelryCreateSchema, jewelryUpdateSchema } from "../schemas/index.js";
import { calculatePricing, getPricingSettings } from "../services/pricing.js";
import { visualSearch } from "../services/visualSearch.js";
import { inventoryIntelligence, refreshInventorySuggestions } from "../services/inventoryIntelligence.js";
import { parsePaging, fetchPage, pageResponse } from "../services/pagination.js";
import { invalidateUsageCache, requireWithinLimit } from "../services/planLimits.js";
import { JEWELRY_CATEGORIES } from "../config/index.js";
import { hasPermission } from "../services/permissionService.js";
import { recordAudit } from "../services/audit.js";
import {
  adjustJewelryComponent, attachCompositionAvailability, CompositionError, compositionHistory, listJewelryCompositions,
  lockCompositionStock, moveJewelryComposition, registerJewelryCompositionLot, saveJewelryControl,
} from "../services/jewelryComposition.js";
import { procedureKits } from "../services/consumableUsage.js";

const router = Router();

router.get(
  "/api/inventory/kits",
  withFeature("basic_inventory", async (req, res, db) => {
    if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
    res.json(await procedureKits(db, hasPermission(req.user, P.INVENTORY_VIEW_COST)));
  }),
);

function compositionFailure(res, error) {
  if (error instanceof CompositionError) return res.status(error.status).json({ error: error.message });
  throw error;
}

function visibleMovementCosts(req, rows) {
  if (hasPermission(req.user, P.INVENTORY_VIEW_COST)) return rows;
  return rows.map(({ composition_cost_cents, composition_lots, ...movement }) => movement);
}

router.get("/api/inventory/compositions", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const productId = Number(req.query.product_id);
  if (req.query.product_id != null && (!Number.isInteger(productId) || productId < 1 || productId > 2147483647))
    return res.status(400).json({ error: "Produto inválido." });
  res.json(await listJewelryCompositions(db, {
    productIds: productId ? [productId] : [],
    includeCost: hasPermission(req.user, P.INVENTORY_VIEW_COST),
  }));
}));

router.put("/api/jewelry/:id/composition", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_EDIT)) return;
  if (req.body.components?.some?.((line) => line.allocation_weight != null && line.allocation_weight !== "") &&
      !authorizePermission(req, res, P.INVENTORY_VIEW_COST)) return;
  try {
    const result = await db.transaction(async (tx) => {
      const result = await saveJewelryControl(tx, req.params.id, req.body);
      await recordAudit(tx, {
        req, module: "inventory", action: "composition_update", entityType: "inventory_item",
        entityId: req.params.id, metadata: { kind: result.kind, variant_id: req.body.variant_id || null },
      });
      return result;
    });
    res.json(result);
  } catch (error) {
    return compositionFailure(res, error);
  }
}));

router.post("/api/jewelry/:id/composition/movements", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  try {
    const operation = await moveJewelryComposition(db, req.params.id, req.body, req.user?.id);
    res.status(201).json({ id: operation.id });
  } catch (error) {
    return compositionFailure(res, error);
  }
}));

router.get("/api/jewelry/:id/composition/history", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  res.json(await compositionHistory(db, req.params.id, hasPermission(req.user, P.INVENTORY_VIEW_COST)));
}));

class InsufficientStockError extends Error {
  constructor(available) {
    super(`Estoque insuficiente. Saldo disponivel: ${available}.`);
    this.statusCode = 409;
  }
}

function movementQuantity(value) {
  const quantity = Number(value);
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new InvalidStockQuantityError("A quantidade da movimentacao deve ser um numero inteiro positivo.");
  }
  return quantity;
}

function isOutgoingMovement(value) {
  const normalized = String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return ["saida", "venda", "perda"].includes(normalized);
}

function validateStockPayload(body) {
  if (body.quantity !== undefined) assertNonNegativeStockQuantity(body.quantity);
  if (Array.isArray(body.variants)) {
    body.variants.forEach((variant) => { assertNonNegativeStockQuantity(variant?.quantity); });
  }
}

function rejectInvalidStockPayload(req, res) {
  try {
    validateStockPayload(req.body);
    return false;
  } catch (error) {
    if (error instanceof InvalidStockQuantityError) {
      res.status(error.statusCode).json({ error: error.message });
      return true;
    }
    throw error;
  }
}

async function resolveActiveCategory(db, body) {
  const categoryId = Number(body.category_id || 0);
  let category = categoryId
    ? await db.get("SELECT id, name FROM inventory_options WHERE id=? AND type='category' AND is_active=1", [categoryId])
    : null;
  if (!category && categoryId)
    category = await db.get(
      "SELECT o.id,o.name FROM inventory_category_consolidations c JOIN inventory_options o ON o.id=c.target_category_id AND o.is_active=1 WHERE c.source_category_id=? ORDER BY c.id DESC LIMIT 1",
      [categoryId],
    );
  const originalName = String(body.category || "").trim();
  const categoryName =
    { Argola: "Argolas", Topos: "Topo", "Material de consumo": "Materiais de consumo" }[originalName] || originalName;
  if (!category && categoryName) {
    category = await db.get("SELECT id, name FROM inventory_options WHERE type='category' AND name=? AND is_active=1", [categoryName]);
    if (!category)
      category = await db.get(
        "SELECT o.id,o.name FROM inventory_category_consolidations c JOIN inventory_options o ON o.id=c.target_category_id AND o.is_active=1 WHERE c.source_name=? ORDER BY c.id DESC LIMIT 1", [categoryName],
      );
    if (!category && JEWELRY_CATEGORIES.includes(categoryName)) {
      await db.run("INSERT INTO inventory_options(type,name,is_active) VALUES('category',?,1) ON CONFLICT(type,name) DO NOTHING", [categoryName]);
      category = await db.get("SELECT id, name FROM inventory_options WHERE type='category' AND name=? AND is_active=1", [categoryName]);
    }
  }
  return category;
}

async function supportsCategoryReference(db) {
  const result = await db.get(`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'jewelry_inventory'
         AND column_name = 'category_id'
    ) AS supported
  `);
  return Boolean(result?.supported);
}

// Whitelist de ordenação: a query escolhe a CHAVE, o servidor define a coluna.
const JEWELRY_SORTABLE = {
  name: "j.name",
  category: "j.category",
  quantity: "j.quantity",
  price: "j.sale_value",
  status: "j.status"
};
const visualUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => callback(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype))
});

router.get("/api/inventory/intelligence", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const days = Math.min(Math.max(Number(req.query.days || 90), 30), 365);
  const items = await inventoryIntelligence(db, days);
  res.json({
    period_days: days,
    generated_at: new Date().toISOString(),
    items,
    summary: {
      predicted_stockouts: items.filter((item) => item.days_to_stockout !== null && item.days_to_stockout <= 30).length,
      suggested_units: items.reduce((sum, item) => sum + item.suggested_purchase, 0),
      class_a: items.filter((item) => item.abc_class === "A").length
    }
  });
}));

// Painel compacto de qualidade do cadastro e riscos imediatos. Ele não tenta
// corrigir nada sozinho: cada pendência é uma decisão da clínica.
router.get("/api/inventory/health", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const [items, lots, recipes] = await Promise.all([
    db.all(`SELECT id,name,sku,quantity,low_stock_threshold,category,photo_url,sale_value,can_sell,can_use_in_service,can_publish,track_stock
      FROM jewelry_inventory WHERE status!='arquivado' ORDER BY name`),
    db.all(`SELECT l.*,i.name AS item_name FROM inventory_item_lots l JOIN jewelry_inventory i ON i.id=l.inventory_item_id
      WHERE l.active=true AND l.remaining_quantity>0 ORDER BY l.expiry_date NULLS LAST,l.id`),
    db.all(`SELECT r.service_id,s.name AS service_name,COUNT(*)::int AS ingredient_count
      FROM service_inventory_recipes r JOIN services s ON s.id=r.service_id GROUP BY r.service_id,s.name`)
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const inThirtyDays = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const missing = items.filter((item) => !String(item.sku || "").trim() || !String(item.category || "").trim());
  const lowStock = items.filter((item) => item.track_stock && Number(item.quantity) <= Number(item.low_stock_threshold || 0));
  res.json({
    generated_at: new Date().toISOString(),
    summary: { items: items.length, sellable: items.filter((item) => item.can_sell).length,
      procedure_items: items.filter((item) => item.can_use_in_service).length, low_stock: lowStock.length,
      incomplete_items: missing.length, expired_lots: lots.filter((lot) => lot.expiry_date && lot.expiry_date < today).length,
      expiring_lots: lots.filter((lot) => lot.expiry_date && lot.expiry_date >= today && lot.expiry_date <= inThirtyDays).length,
      services_with_recipe: recipes.length },
    low_stock: lowStock, incomplete_items: missing,
    expired_lots: lots.filter((lot) => lot.expiry_date && lot.expiry_date < today),
    expiring_lots: lots.filter((lot) => lot.expiry_date && lot.expiry_date >= today && lot.expiry_date <= inThirtyDays),
    service_recipes: recipes
  });
}));
router.get("/api/inventory/lots", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const rows = await db.all(`SELECT l.*,i.name AS item_name,i.sku,i.stock_unit,v.variation_name
    FROM inventory_item_lots l JOIN jewelry_inventory i ON i.id=l.inventory_item_id
    LEFT JOIN jewelry_variants v ON v.id=l.product_variant_id
    WHERE l.active=true ORDER BY l.expiry_date NULLS LAST,l.id DESC`);
  res.json(hasPermission(req.user, P.INVENTORY_VIEW_COST) ? rows : rows.map(({ unit_cost, ...lot }) => lot));
}));

router.get("/api/inventory/movements", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  res.json(visibleMovementCosts(req, await db.all(`SELECT m.*,i.name AS item_name,i.sku,v.variation_name
    FROM stock_movements m JOIN jewelry_inventory i ON i.id=m.jewelry_id
    LEFT JOIN jewelry_variants v ON v.id=m.variant_id
    ORDER BY m.movement_date DESC,m.id DESC LIMIT 500`)));
}));

// A soma dos lotes de um item NUNCA pode passar do saldo dele. A unificação do
// estoque trouxe a rota sem essa guarda (e sem `increase_stock`), o que deixava
// cadastrar lote a mais e a conciliação passava a mentir. A trava volta aqui,
// com o item travado na transação, como era em /api/consumables.
router.post("/api/jewelry/:id/lots", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  try {
    const quantity = movementQuantity(req.body?.quantity);
    const increaseStock = req.body?.increase_stock === true || req.body?.increase_stock === "true";
    let lotId = null;
    const conflito = await db.transaction(async (tx) => {
      await lockCompositionStock(tx);
      const item = await tx.get("SELECT * FROM jewelry_inventory WHERE id=? AND status!='arquivado' FOR UPDATE", [req.params.id]);
      if (!item || !item.track_lots) return "O item não está configurado para controlar lotes.";
      if (item.composition_kind !== "unit") {
        lotId = await registerJewelryCompositionLot(tx, item.id, req.body, quantity, increaseStock, req.user?.id,
          hasPermission(req.user, P.INVENTORY_VIEW_COST));
        await recordAudit(tx, { req, module: "inventory", action: "lot_register", entityType: "inventory_lot", entityId: lotId,
          metadata: { product_id: item.id, quantity, increase_stock: increaseStock } });
        return null;
      }
      if (!increaseStock) {
        const comLote = await tx.get(
          "SELECT COALESCE(SUM(remaining_quantity), 0) AS quantity FROM inventory_item_lots WHERE inventory_item_id=?",
          [item.id]
        );
        const semLote = Number(item.quantity || 0) - Number(comLote?.quantity || 0);
        if (quantity > semLote) {
          throw new Error(`O lote informado supera o saldo ainda sem lote (${Math.max(0, semLote)}). Marque entrada de estoque para somar ao saldo.`);
        }
      }
      const result = await tx.run(`INSERT INTO inventory_item_lots
        (inventory_item_id,product_variant_id,batch_code,expiry_date,received_quantity,remaining_quantity,unit_cost,notes)
        VALUES (?,?,?,?,?,?,?,?) RETURNING id`, [item.id, req.body?.product_variant_id || null, String(req.body?.batch_code || "").trim(),
        req.body?.expiry_date || null, quantity, quantity, Number(req.body?.unit_cost || item.cost_value || 0), String(req.body?.notes || "").trim()]);
      lotId = result.returnedId;
      if (increaseStock) {
        await tx.run("UPDATE jewelry_inventory SET quantity=quantity+?, updated_at=CURRENT_TIMESTAMP WHERE id=?", [quantity, item.id]);
        await tx.run(
          "INSERT INTO stock_movements (jewelry_id, variant_id, movement_type, quantity, notes, movement_date) VALUES (?, ?, 'Entrada', ?, ?, ?)",
          [item.id, req.body?.product_variant_id || null, quantity, `Entrada do lote ${String(req.body?.batch_code || "").trim()}`.trim(), new Date().toISOString().slice(0, 10)]
        );
      }
      return null;
    });
    if (conflito) return res.status(409).json({ error: conflito });
    const lot = await db.get("SELECT * FROM inventory_item_lots WHERE id=?", [lotId]);
    if (!hasPermission(req.user, P.INVENTORY_VIEW_COST)) delete lot.unit_cost;
    res.status(201).json(lot);
  } catch (error) {
    if (error instanceof CompositionError) return compositionFailure(res, error);
    res.status(400).json({ error: error.message || "Não foi possível registrar o lote." });
  }
}));

router.post("/api/inventory/suggestions/refresh", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  await refreshInventorySuggestions(db, req.user?.id);
  res.json(await db.all(`
    SELECT s.*, j.name AS jewelry_name, j.sku, j.quantity
    FROM inventory_suggestions s JOIN jewelry_inventory j ON j.id=s.jewelry_id
    WHERE s.status='pending' ORDER BY s.confidence DESC, s.id DESC
  `));
}));

router.get("/api/inventory/suggestions", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const status = ["pending", "accepted", "rejected"].includes(req.query.status) ? req.query.status : "pending";
  res.json(await db.all(`
    SELECT s.*, j.name AS jewelry_name, j.sku, j.quantity
    FROM inventory_suggestions s JOIN jewelry_inventory j ON j.id=s.jewelry_id
    WHERE s.status=? ORDER BY s.confidence DESC, s.id DESC
  `, [status]));
}));

router.patch("/api/inventory/suggestions/:id", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  const status = String(req.body?.status || "");
  if (!["accepted", "rejected"].includes(status)) return res.status(400).json({ error: "Decisão inválida." });
  const suggestion = await db.get("SELECT * FROM inventory_suggestions WHERE id=? AND status='pending'", [req.params.id]);
  if (!suggestion) return res.status(404).json({ error: "Sugestão pendente não encontrada." });
  const metadataFields = new Set(["material", "color", "stone"]);
  if (status === "accepted" && metadataFields.has(suggestion.suggestion_type)) {
    await db.run(`UPDATE jewelry_inventory SET ${suggestion.suggestion_type}=? WHERE id=?`, [suggestion.suggested_value, suggestion.jewelry_id]);
  }
  await db.run("UPDATE inventory_suggestions SET status=?, reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?", [status, req.user?.id || null, suggestion.id]);
  await db.run(
    "INSERT INTO inventory_audit_log (jewelry_id, action, before_data, after_data, user_id) VALUES (?, ?, ?, ?, ?)",
    [suggestion.jewelry_id, `suggestion_${status}`, JSON.stringify(suggestion), JSON.stringify({ status }), req.user?.id || null]
  );
  res.json(await db.get("SELECT * FROM inventory_suggestions WHERE id=?", [suggestion.id]));
}));

router.get("/api/inventory/counts", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  res.json(await db.all(`
    SELECT c.*, COUNT(i.id) AS item_count,
      COALESCE(SUM(CASE WHEN i.counted_quantity IS NOT NULL AND i.difference != 0 THEN 1 ELSE 0 END), 0) AS divergent_count
    FROM inventory_counts c LEFT JOIN inventory_count_items i ON i.count_id=c.id
    GROUP BY c.id ORDER BY c.created_at DESC, c.id DESC LIMIT 100
  `));
}));

router.post("/api/inventory/counts", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  await db.run("BEGIN");
  try {
    const created = await db.run("INSERT INTO inventory_counts (notes, created_by) VALUES (?, ?) RETURNING id", [String(req.body?.notes || ""), req.user?.id || null]);
    await db.run(`
      INSERT INTO inventory_count_items (count_id, jewelry_id, variant_id, expected_quantity)
      SELECT ?, j.id, v.id, v.quantity
      FROM jewelry_inventory j JOIN jewelry_variants v ON v.jewelry_id=j.id AND v.is_active=1
      WHERE j.status != 'arquivado'
    `, [created.returnedId]);
    await db.run(`
      INSERT INTO inventory_count_items (count_id, jewelry_id, variant_id, expected_quantity)
      SELECT ?, j.id, NULL, j.quantity FROM jewelry_inventory j
      WHERE j.status != 'arquivado'
        AND NOT EXISTS (SELECT 1 FROM jewelry_variants v WHERE v.jewelry_id=j.id AND v.is_active=1)
    `, [created.returnedId]);
    await db.run("COMMIT");
    res.status(201).json(await db.get("SELECT * FROM inventory_counts WHERE id=?", [created.returnedId]));
  } catch (error) {
    await db.run("ROLLBACK").catch(() => {});
    throw error;
  }
}));

router.get("/api/inventory/counts/:id", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const count = await db.get("SELECT * FROM inventory_counts WHERE id=?", [req.params.id]);
  if (!count) return res.status(404).json({ error: "Inventário não encontrado." });
  count.items = await db.all(`
    SELECT i.*, j.name, COALESCE(v.sku, j.sku) AS sku, j.category, v.variation_name
    FROM inventory_count_items i JOIN jewelry_inventory j ON j.id=i.jewelry_id
    LEFT JOIN jewelry_variants v ON v.id=i.variant_id
    WHERE i.count_id=? ORDER BY j.category, j.name
  `, [count.id]);
  res.json(count);
}));

router.patch("/api/inventory/counts/:id/items", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  const count = await db.get("SELECT * FROM inventory_counts WHERE id=? AND status='draft'", [req.params.id]);
  if (!count) return res.status(404).json({ error: "Inventário em aberto não encontrado." });
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  await db.run("BEGIN");
  try {
    for (const item of items) {
      if (item.counted_quantity === null || item.counted_quantity === undefined || item.counted_quantity === "") continue;
      const quantity = Math.max(0, Number(item.counted_quantity || 0));
      await db.run(
        "UPDATE inventory_count_items SET counted_quantity=?, difference=?-expected_quantity WHERE id=? AND count_id=?",
        [quantity, quantity, item.id, count.id]
      );
    }
    await db.run("COMMIT");
    res.json({ ok: true });
  } catch (error) {
    await db.run("ROLLBACK").catch(() => {});
    throw error;
  }
}));

router.post("/api/inventory/counts/:id/complete", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  const count = await db.get("SELECT * FROM inventory_counts WHERE id=? AND status='draft'", [req.params.id]);
  if (!count) return res.status(404).json({ error: "Inventário em aberto não encontrado." });
  const missing = await db.get("SELECT COUNT(*) AS count FROM inventory_count_items WHERE count_id=? AND counted_quantity IS NULL", [count.id]);
  if (Number(missing.count) > 0) return res.status(400).json({ error: "Informe a contagem de todos os produtos antes de concluir." });
  const items = await db.all("SELECT * FROM inventory_count_items WHERE count_id=? AND difference != 0", [count.id]);
  await db.run("BEGIN");
  try {
    await lockCompositionStock(db);
    const currentCount = await db.get("SELECT status FROM inventory_counts WHERE id=? FOR UPDATE", [count.id]);
    if (currentCount.status !== "draft") throw new CompositionError("Este inventário já foi concluído.", 409);
    for (const item of items) {
      const product = await db.get("SELECT * FROM jewelry_inventory WHERE id=? FOR UPDATE", [item.jewelry_id]);
      if (product.composition_kind !== "unit") {
        const stock = item.variant_id ? await db.get("SELECT quantity FROM jewelry_variants WHERE id=? FOR UPDATE", [item.variant_id]) : product;
        if (Number(stock.quantity) !== Number(item.expected_quantity))
          throw new CompositionError(`O saldo de ${product.name} mudou durante a contagem. Abra uma contagem atualizada.`, 409);
        await adjustJewelryComponent(db, item.jewelry_id, item.variant_id, Math.abs(Number(item.difference)), Number(item.difference) < 0, {
          movement_type: "Inventário", notes: `Contagem #${count.id}: ${item.expected_quantity} → ${item.counted_quantity}`,
        }, req.user?.id);
        continue;
      }
      if (item.variant_id) {
        const variant = await db.get("SELECT * FROM jewelry_variants WHERE id=? FOR UPDATE", [item.variant_id]);
        await db.run("UPDATE jewelry_variants SET quantity=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?", [
          item.counted_quantity,
          variantStatus(item.counted_quantity, variant?.low_stock_threshold || 5),
          item.variant_id
        ]);
        await syncProductInventory(db, item.jewelry_id);
      } else {
        await db.run("UPDATE jewelry_inventory SET quantity=?, status=CASE WHEN status='arquivado' THEN status ELSE ? END, updated_at=CURRENT_TIMESTAMP WHERE id=?", [
          item.counted_quantity,
          Number(item.counted_quantity) <= 0 ? "esgotado" : Number(item.counted_quantity) <= Number(product.critical_stock_threshold || 3) ? "crítico" : "disponível",
          item.jewelry_id
        ]);
      }
      await db.run(
        "INSERT INTO stock_movements (jewelry_id, variant_id, movement_type, quantity, notes) VALUES (?, ?, 'Inventário', ?, ?)",
        [item.jewelry_id, item.variant_id || null, Math.abs(Number(item.difference)), `Inventário #${count.id}: ${item.expected_quantity} → ${item.counted_quantity}`]
      );
      await db.run(
        "INSERT INTO inventory_audit_log (jewelry_id, action, before_data, after_data, user_id) VALUES (?, 'inventory_count', ?, ?, ?)",
        [item.jewelry_id, JSON.stringify({ quantity: product.quantity }), JSON.stringify({ quantity: item.counted_quantity, count_id: count.id }), req.user?.id || null]
      );
    }
    await db.run("UPDATE inventory_counts SET status='completed', completed_by=?, completed_at=CURRENT_TIMESTAMP WHERE id=?", [req.user?.id || null, count.id]);
    await db.run("COMMIT");
    res.json({ ok: true, adjusted_items: items.length });
  } catch (error) {
    await db.run("ROLLBACK").catch(() => {});
    if (error instanceof CompositionError) return compositionFailure(res, error);
    throw error;
  }
}));

router.get("/api/inventory/labels", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const ids = String(req.query.ids || "").split(",").map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, 100);
  if (!ids.length) return res.status(400).json({ error: "Selecione ao menos um produto." });
  const placeholders = ids.map(() => "?").join(",");
  const products = await db.all(`SELECT id, name, sku, category, sale_value FROM jewelry_inventory WHERE id IN (${placeholders})`, ids);
  const labels = await Promise.all(products.map(async (product) => {
    const code = product.sku || `AURA-${product.id}`;
    const barcode = await bwipjs.toBuffer({ bcid: "code128", text: code, scale: 2, height: 10, includetext: true, textxalign: "center" });
    const qr = await QRCode.toDataURL(JSON.stringify({ type: "aura_product", id: product.id, sku: code }), { width: 180, margin: 1 });
    return {
      ...product,
      code,
      barcode_data_url: `data:image/png;base64,${barcode.toString("base64")}`,
      qr_data_url: qr
    };
  }));
  res.json({ labels });
}));

router.post("/api/jewelry/visual-search", visualUpload.single("image"), withFeature("visual_search", async (req, res, db) => {
  if (!(await requireFeature(req, res, "basic_inventory"))) return;
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  if (!req.file?.buffer) return res.status(400).json({ error: "Envie uma imagem JPEG, PNG ou WebP de até 5 MB." });
  try {
    const results = await visualSearch(db, req.file.buffer, req.body || {});
    res.json({ phase: "perceptual_hash", stored_query_image: false, results: await attachVariants(db, results) });
  } catch {
    res.status(400).json({ error: "Imagem inválida ou corrompida." });
  }
}));

function skuConflict(res, message = "SKU já cadastrado.") {
  return res.status(409).json({ success: false, message });
}

function logSkuError(error, context) {
  console.error(`[jewelry-sku] ${context}`, error);
}

function jewelryPayload(body, sku, pricing) {
  return [
    elegantProductName(body.name),
    body.description || "",
    cleanImageUrl(body.photo_url) || null,
    JSON.stringify(normalizeImageUrls(body.gallery_urls)),
    body.category,
    body.category_id,
    body.subcategory || "",
    body.variant_group || "",
    body.variation_label || "",
    body.material || "",
    body.color || "",
    body.stone,
    body.size,
    body.top_size_mm === "" || body.top_size_mm == null ? null : Number(body.top_size_mm),
    body.thickness,
    body.stem_length,
    body.thread_type,
    body.piercing_type || "",
    Number(body.weight_grams || 0),
    Number(body.package_length_cm || 0),
    Number(body.package_width_cm || 0),
    Number(body.package_height_cm || 0),
    body.package_type || "",
    boolNumber(body.virtual_store_active ?? 0),
    Number(body.preparation_days || 1),
    body.shipping_info || "",
    body.seo_title || "",
    body.seo_description || "",
    body.freight_notes || "",
    Number(body.quantity || 0),
    pricing.cost_value,
    pricing.sale_value,
    pricing.purchase_cost_cents,
    pricing.allocated_freight_cents,
    pricing.additional_cost_cents,
    pricing.total_cost_cents,
    pricing.price_multiplier,
    pricing.price_rounding_mode,
    pricing.suggested_price_cents,
    pricing.sale_price_cents,
    pricing.price_manually_overridden,
    pricing.cost_estimated,
    body.supplier,
    body.physical_location || "",
    sku,
    boolNumber(body.is_catalog_active ?? 0),
    boolNumber(body.is_featured ?? 0),
    boolNumber(body.is_new ?? 0),
    boolNumber(body.is_most_wanted ?? 0),
    boolNumber(body.is_promotion ?? 0),
    boolNumber(body.is_last_units ?? 0),
    body.notes,
    body.status || "disponível",
    Number(body.low_stock_threshold ?? 5),
    Number(body.critical_stock_threshold ?? 3),
    cleanImageUrl(body.image_url) || null,
    boolNumber(body.is_published ?? 0),
    String(body.stock_unit || "unidade"),
    String(body.purchase_unit || body.stock_unit || "unidade"),
    String(body.consumption_unit || body.stock_unit || "unidade"),
    Math.max(1, Number(body.purchase_to_stock_factor || 1)),
    Boolean(body.can_sell ?? true),
    Boolean(body.can_use_in_service ?? true),
    Boolean(body.track_stock ?? true),
    Boolean(body.track_lots ?? false),
    Boolean(body.can_publish ?? true),
    foreignKeyValue(body.supplier_id)
  ];
}

// Colunas de chave estrangeira aceitam NULL, mas não aceitam 0: valor vazio,
// zero ou não numérico precisa virar NULL, senão o Postgres rejeita a escrita
// com violação de FK (23503) e a edição quebra com erro interno.
function foreignKeyValue(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function updateValue(field, body) {
  if (field === "supplier_id") return foreignKeyValue(body[field]);
  if (["quantity", "top_size_mm", "cost_value", "sale_value", "purchase_cost_cents", "allocated_freight_cents", "additional_cost_cents", "total_cost_cents", "price_multiplier", "suggested_price_cents", "sale_price_cents", "price_manually_overridden", "cost_estimated", "low_stock_threshold", "critical_stock_threshold", "weight_grams", "package_length_cm", "package_width_cm", "package_height_cm", "preparation_days", "is_catalog_active", "is_featured", "is_new", "is_most_wanted", "is_promotion", "is_last_units", "virtual_store_active", "is_published", "purchase_to_stock_factor"].includes(field)) {
    return Number(body[field] || 0);
  }
  if (field === "gallery_urls") {
    return JSON.stringify(normalizeImageUrls(body.gallery_urls));
  }
  if (field === "image_url" || field === "photo_url") return cleanImageUrl(body[field]) || null;
  return field === "name" ? elegantProductName(body[field]) : body[field];
}

function normalizeImageUrls(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? (() => { try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : [value]; } catch { return value.split(/\n|,/); } })()
      : [];
  return [...new Set(list.map((item) => cleanImageUrl(typeof item === "string" ? item : item?.image_url || item?.url)).filter(Boolean))];
}

router.get("/api/jewelry", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const clauses = [];
  const params = [];
  const search = buildJewelrySearch(req.query);
  if (search) {
    clauses.push(search.sql);
    params.push(...search.params);
  }
  for (const field of ["category", "subcategory", "status", "physical_location", "composition_kind"]) {
    if (req.query[field]) {
      clauses.push(`j.${field} = ?`);
      params.push(req.query[field]);
    }
  }
  for (const field of ["can_sell", "can_use_in_service", "track_stock", "track_lots", "can_publish"]) {
    if (req.query[field] !== undefined && req.query[field] !== "") {
      clauses.push(`j.${field} = ?`);
      params.push(["1", "true"].includes(String(req.query[field]).toLowerCase()));
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const paging = parsePaging(req.query, {
    sortable: JEWELRY_SORTABLE,
    tieBreak: "j.id",
    defaultOrderBy: "ORDER BY j.category, j.name"
  });
  const { rows, total } = await fetchPage(db, {
    select: "j.*",
    from: "jewelry_inventory j",
    where,
    params,
    orderBy: paging.orderBy,
    paging
  });
  // attachVariants agora roda só sobre a página, não sobre o estoque inteiro.
  const items = await attachVariants(db, rows);
  await attachCompositionAvailability(db, items);
  const visibleItems = hasPermission(req.user, P.INVENTORY_VIEW_COST) ? items : redactInventoryCosts(items);
  res.json(pageResponse(visibleItems, total, paging));
}));

router.post("/api/jewelry", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_CREATE)) return;
  if (!validateBody(jewelryCreateSchema, req, res)) return;
    if (req.body.item_classification !== undefined && !["resale", "material"].includes(req.body.item_classification))
      return res.status(400).json({ error: "Finalidade principal inválida." });
    const category = await resolveActiveCategory(db, req.body);
  if (!category) return res.status(400).json({ error: "Selecione uma categoria principal válida." });
  const hasCategoryReference = await supportsCategoryReference(db);
  if (hasCategoryReference) req.body.category_id = category.id;
  else delete req.body.category_id;
  req.body.category = category.name;
  if (rejectInvalidStockPayload(req, res)) return;
  // Cota do plano, antes do BEGIN: devolver 409 no meio da transação obrigaria a
  // desfazer SKU e variações já gravados. A cota conta PRODUTOS
  // (jewelry_inventory), não variações — cadastrar uma cor a mais numa joia que
  // já existe passa pelo PATCH e não consome nada.
  if (!(await requireWithinLimit(req, res, "jewelry_items", db))) return;

  const requestedSku = String(req.body.sku || "").trim();
  const manualSku = requestedSku;
  if (manualSku && (await jewelrySkuExists(db, manualSku))) {
    return skuConflict(res, "Já existe uma joia com este SKU.");
  }

  await db.run("BEGIN");
  try {
    const sku = manualSku || (requestedSku && !(await jewelrySkuExists(db, requestedSku)) ? requestedSku : await generateSku(db, req.body));
    const pricingSettings = await getPricingSettings(db);
    const pricing = calculatePricing(req.body, pricingSettings);
    const result = await db.run(
      `INSERT INTO jewelry_inventory
      (name, description, photo_url, gallery_urls, category${hasCategoryReference ? ", category_id" : ""}, subcategory, variant_group, variation_label, material, color, stone, size, top_size_mm, thickness, stem_length, thread_type, piercing_type, weight_grams, package_length_cm, package_width_cm, package_height_cm, package_type, virtual_store_active, preparation_days, shipping_info, seo_title, seo_description, freight_notes, quantity, cost_value, sale_value, purchase_cost_cents, allocated_freight_cents, additional_cost_cents, total_cost_cents, price_multiplier, price_rounding_mode, suggested_price_cents, sale_price_cents, price_manually_overridden, cost_estimated, supplier, physical_location, sku, is_catalog_active, is_featured, is_new, is_most_wanted, is_promotion, is_last_units, notes, status, low_stock_threshold, critical_stock_threshold, image_url, is_published, stock_unit, purchase_unit, consumption_unit, purchase_to_stock_factor, can_sell, can_use_in_service, track_stock, track_lots, can_publish, supplier_id)
      VALUES (${Array(hasCategoryReference ? 67 : 66).fill("?").join(", ")}) RETURNING id`,
      hasCategoryReference
        ? jewelryPayload(req.body, sku, pricing)
        : jewelryPayload(req.body, sku, pricing).filter((_value, index) => index !== 5)
    );
    await replaceJewelryVariants(db, result.returnedId, req.body.variants || [variantFromLegacy({ ...req.body, sku: "" })]);
    await syncProductImages(db, result.returnedId, req.body.images || req.body.gallery_urls || [req.body.image_url || req.body.photo_url].filter(Boolean),
      );
      await db.run("UPDATE jewelry_inventory SET item_classification=? WHERE id=?", [
        req.body.item_classification || (req.body.can_sell === false ? "material" : "resale"),
        result.returnedId,
      ]);
    const product = (await attachVariants(db, [await db.get("SELECT * FROM jewelry_inventory WHERE id = ?", [result.returnedId])]))[0];
    await recordAudit(db, {
      req,
      module: "inventory",
      action: "create",
      entityType: "inventory_item",
      entityId: product.id,
      reason: "Cadastro de item de estoque",
      after: product
    });
    await db.run("COMMIT");
    return res.status(201).json(product);
  } catch (error) {
    await db.run("ROLLBACK").catch(() => {});
    if (error instanceof CompositionError) return compositionFailure(res, error);
    if (error instanceof InvalidStockQuantityError) return res.status(error.statusCode).json({ error: error.message });
    if (error instanceof SkuConflictError || isUniqueViolation(error)) {
      logSkuError(error, "POST /api/jewelry");
      return skuConflict(res);
    }
    throw error;
  }
}));

router.patch("/api/jewelry/:id/status", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_EDIT)) return;
  if (typeof req.body.is_active !== "boolean") return res.status(400).json({ error: "Informe se o produto deve ficar ativo." });
  let product;
  await db.transaction(async (tx) => {
    const before = await tx.get("SELECT * FROM jewelry_inventory WHERE id=? FOR UPDATE", [req.params.id]);
    if (!before) return;
    const quantity = Number(before.quantity || 0);
    const activeStatus = quantity <= 0 ? "esgotado" : quantity <= Number(before.low_stock_threshold ?? 5) ? "baixo estoque" : "disponível";
    // Alterar disponibilidade não altera preços, saldos ou publicação no catálogo.
    const status = req.body.is_active ? activeStatus : "arquivado";
    await tx.run("UPDATE jewelry_inventory SET status=? WHERE id=?", [status, before.id]);
    product = (await attachVariants(tx, [{ ...before, status }]))[0];
    await recordAudit(tx, { req, module: "inventory", action: req.body.is_active ? "activate" : "deactivate", entityType: "inventory_item", entityId: before.id, before, after: product });
  });
  if (!product) return res.status(404).json({ error: "Item de estoque não encontrado." });
  res.json(hasPermission(req.user, P.INVENTORY_VIEW_COST) ? product : redactInventoryCosts([product])[0]);
}));

router.patch("/api/jewelry/:id", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_EDIT)) return;
    if (req.body.item_classification !== undefined && !["resale", "material"].includes(req.body.item_classification)) return res.status(400).json({ error: "Finalidade principal inválida." });
  if (!validateBody(jewelryUpdateSchema, req, res)) return;
  if (req.body.category !== undefined || req.body.category_id !== undefined) {
    const category = await resolveActiveCategory(db, req.body);
    if (!category) return res.status(400).json({ error: "Selecione uma categoria principal válida." });
    if (await supportsCategoryReference(db)) req.body.category_id = category.id;
    else delete req.body.category_id;
    req.body.category = category.name;
  }
  if (rejectInvalidStockPayload(req, res)) return;

  const jewelry = await db.get("SELECT * FROM jewelry_inventory WHERE id = ?", [req.params.id]);
  if (!jewelry) return res.status(404).json({ error: "Joia não encontrada." });

  let nextSku = req.body.sku !== undefined ? String(req.body.sku || "").trim() : "";
  if (nextSku && (await jewelrySkuExists(db, nextSku, jewelry.id))) {
    if (req.body.sku_manually_edited === true) return skuConflict(res, "Já existe uma joia com este SKU.");
    nextSku = await generateSku(db, req.body);
    req.body.sku = nextSku;
  }

  // PATCH de publicação, selo ou texto não contém uma nova precificação.
  // Calcular com o payload vazio zerava custo/preço no registro principal.
  const pricingFields = ["cost_value", "purchase_cost", "purchase_cost_cents", "allocated_freight", "freight_value", "allocated_freight_cents", "additional_cost", "additional_cost_cents", "price_multiplier", "price_rounding_mode", "sale_value", "sale_price_cents", "price_manually_overridden", "estimate_cost_from_sale"];
  if (pricingFields.some((field) => req.body[field] !== undefined)) {
    const pricingSettings = await getPricingSettings(db);
    Object.assign(req.body, calculatePricing(req.body, pricingSettings));
  }

  const fields = ["name", "description", "photo_url", "image_url", "gallery_urls", "category", "category_id", "subcategory", "variant_group", "variation_label", "material", "color", "stone", "size", "top_size_mm", "thickness", "stem_length", "thread_type", "piercing_type", "weight_grams", "package_length_cm", "package_width_cm", "package_height_cm", "package_type", "virtual_store_active", "preparation_days", "shipping_info", "seo_title", "seo_description", "freight_notes", "quantity", "cost_value", "sale_value", "purchase_cost_cents", "allocated_freight_cents", "additional_cost_cents", "total_cost_cents", "price_multiplier", "price_rounding_mode", "suggested_price_cents", "sale_price_cents", "price_manually_overridden", "cost_estimated", "supplier", "supplier_id", "physical_location", "sku", "is_catalog_active", "is_featured", "is_new", "is_most_wanted", "is_promotion", "is_last_units", "is_published", "notes", "status", "low_stock_threshold", "critical_stock_threshold", "stock_unit", "purchase_unit", "consumption_unit", "purchase_to_stock_factor", "can_sell", "can_use_in_service", "track_stock", "track_lots", "can_publish"];
  const updates = fields.filter((field) => req.body[field] !== undefined);

  await db.run("BEGIN");
  try {
    await lockCompositionStock(db);
    const current = await db.get("SELECT * FROM jewelry_inventory WHERE id=? FOR UPDATE", [jewelry.id]);
    if (!current) throw new CompositionError("Joia não encontrada.", 404);
    if (current.composition_kind !== "unit") {
      const variants = await db.all("SELECT id,quantity,is_active FROM jewelry_variants WHERE jewelry_id=?", [jewelry.id]);
      const posted = Array.isArray(req.body.variants) ? req.body.variants : [];
      const changesStock = (req.body.quantity !== undefined && Number(req.body.quantity) !== Number(current.quantity)) ||
        posted.some((variant) => Number(variant.quantity || 0) !== Number(variants.find((row) => row.id === Number(variant.id))?.quantity || 0)) ||
        (Array.isArray(req.body.variants) && variants.some((row) => Number(row.quantity) > 0 &&
          row.is_active && !posted.some((variant) => Number(variant.id) === row.id && variant.is_active !== false && variant.is_active !== 0)));
      if (changesStock) throw new CompositionError("Faça ajustes no saldo pela movimentação de estoque.", 409);
      if (current.composition_kind === "composed" && !variants.length && posted.length &&
          await db.get("SELECT id FROM jewelry_compositions WHERE product_id=? AND variant_id IS NULL", [jewelry.id]))
        throw new CompositionError("Retire a composição da unidade antes de cadastrar variações.", 409);
      if (req.body.track_stock === false || (current.composition_kind === "component" && req.body.can_use_in_service === false))
        throw new CompositionError("O tipo de controle requer estoque ativo e o componente deve poder ser usado em procedimentos.", 409);
    }
    if (updates.length) {
      await db.run(
        `UPDATE jewelry_inventory SET ${updates.map((field) => `${field} = ?`).join(", ")} WHERE id = ?`,
        [...updates.map((field) => updateValue(field, req.body)), req.params.id]
      );
    }
    if (Array.isArray(req.body.variants)) await replaceJewelryVariants(db, jewelry.id, req.body.variants);
    if (req.body.images !== undefined || req.body.gallery_urls !== undefined || req.body.image_url !== undefined || req.body.photo_url !== undefined) {
      await syncProductImages(db, jewelry.id, req.body.images || req.body.gallery_urls || [req.body.image_url || req.body.photo_url].filter(Boolean));
    }
      if (req.body.item_classification !== undefined)
        await db.run("UPDATE jewelry_inventory SET item_classification=? WHERE id=?", [
          req.body.item_classification,
          req.params.id,
        ]);
      const product = (await attachVariants(db, [await db.get("SELECT * FROM jewelry_inventory WHERE id = ?", [req.params.id])]))[0];
    await recordAudit(db, {
      req,
      module: "inventory",
      action: "update",
      entityType: "inventory_item",
      entityId: product.id,
      reason: String(req.body.reason || "Atualização de item de estoque"),
      before: jewelry,
      after: product
    });
    await db.run("COMMIT");
    return res.json(product);
  } catch (error) {
    await db.run("ROLLBACK").catch(() => {});
    if (error instanceof CompositionError) return compositionFailure(res, error);
    if (error instanceof InvalidStockQuantityError) return res.status(error.statusCode).json({ error: error.message });
    if (error instanceof SkuConflictError || isUniqueViolation(error)) {
      logSkuError(error, `PATCH /api/jewelry/${req.params.id}`);
      return skuConflict(res);
    }
    throw error;
  }
}));

router.post("/api/jewelry/:id/variants/:variantId/movements", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  try {
    const quantity = movementQuantity(req.body.quantity);
    const movementType = req.body.movement_type || "Ajuste";
    await db.transaction(async (tx) => {
      await lockCompositionStock(tx);
      const inventoryItem = await tx.get("SELECT track_stock,composition_kind FROM jewelry_inventory WHERE id = ? FOR UPDATE", [req.params.id]);
      if (!inventoryItem?.track_stock) {
        const error = new Error("Este item não está configurado para controlar estoque.");
        error.statusCode = inventoryItem ? 409 : 404;
        throw error;
      }
      const variant = await tx.get(
        "SELECT * FROM jewelry_variants WHERE id = ? AND jewelry_id = ? FOR UPDATE",
        [req.params.variantId, req.params.id]
      );
      if (!variant) {
        const error = new Error("Variacao nao encontrada.");
        error.statusCode = 404;
        throw error;
      }
      const outgoing = isOutgoingMovement(movementType);
      if (inventoryItem.composition_kind !== "unit") {
        return adjustJewelryComponent(tx, req.params.id, variant.id, quantity, outgoing, req.body, req.user?.id);
      }
      const currentQuantity = Number(variant.quantity || 0);
      if (outgoing && quantity > currentQuantity) throw new InsufficientStockError(currentQuantity);
      const nextQuantity = currentQuantity + (outgoing ? -quantity : quantity);
      await tx.run(
        "INSERT INTO stock_movements (jewelry_id, variant_id, movement_type, quantity, notes, movement_date) VALUES (?, ?, ?, ?, ?, ?)",
        [req.params.id, variant.id, movementType, quantity, req.body.notes || "", req.body.movement_date || new Date().toISOString().slice(0, 10)]
      );
      await tx.run(
        "UPDATE jewelry_variants SET quantity = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [nextQuantity, variantStatus(nextQuantity, variant.low_stock_threshold), variant.id]
      );
      await syncProductInventory(tx, req.params.id);
      await recordAudit(tx, {
        req,
        module: "inventory",
        action: "stock_movement",
        entityType: "inventory_variant",
        entityId: variant.id,
        reason: String(req.body.notes || movementType),
        before: { quantity: currentQuantity },
        after: { quantity: nextQuantity },
        metadata: { inventory_item_id: req.params.id, movement_type: movementType, quantity }
      });
    });
    res.json({ ok: true, product: (await attachVariants(db, [await db.get("SELECT * FROM jewelry_inventory WHERE id = ?", [req.params.id])]))[0] });
  } catch (error) {
    if (error instanceof CompositionError) return compositionFailure(res, error);
    if (error instanceof InvalidStockQuantityError || error instanceof InsufficientStockError || [404, 409].includes(error.statusCode)) {
      return res.status(error.statusCode || 400).json({ error: error.message });
    }
    throw error;
  }
}));

router.get("/api/jewelry/:id/movements", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_VIEW)) return;
  const movements = await db.all(
    "SELECT * FROM stock_movements WHERE jewelry_id = ? ORDER BY movement_date DESC, id DESC LIMIT 20",
    [req.params.id]
  );
  res.json(visibleMovementCosts(req, movements));
}));

router.post("/api/jewelry/:id/movements", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_ADJUST)) return;
  try {
    const quantity = movementQuantity(req.body.quantity);
    const movementType = req.body.movement_type || "Ajuste";
    await db.transaction(async (tx) => {
      await lockCompositionStock(tx);
      const jewelry = await tx.get("SELECT * FROM jewelry_inventory WHERE id = ? FOR UPDATE", [req.params.id]);
      if (!jewelry) {
        const error = new Error("Item de estoque não encontrado.");
        error.statusCode = 404;
        throw error;
      }
      if (!jewelry.track_stock) {
        const error = new Error("Este item não está configurado para controlar estoque.");
        error.statusCode = 409;
        throw error;
      }
      const variants = await tx.all("SELECT * FROM jewelry_variants WHERE jewelry_id = ? AND is_active = 1 ORDER BY id FOR UPDATE", [req.params.id]);
      if (variants.length > 1) {
        const error = new Error("Selecione a variacao que sera movimentada.");
        error.statusCode = 409;
        throw error;
      }
      const stockTarget = variants[0] || jewelry;
      const outgoing = isOutgoingMovement(movementType);
      if (jewelry.composition_kind !== "unit") {
        return adjustJewelryComponent(tx, req.params.id, variants[0]?.id || null, quantity, outgoing, req.body, req.user?.id);
      }
      const currentQuantity = Number(stockTarget.quantity || 0);
      if (outgoing && quantity > currentQuantity) throw new InsufficientStockError(currentQuantity);
      const nextQuantity = currentQuantity + (outgoing ? -quantity : quantity);
      const criticalThreshold = Number(jewelry.critical_stock_threshold ?? 3);
      const lowThreshold = Number(jewelry.low_stock_threshold ?? 5);
      const status = nextQuantity <= 0 ? "esgotado" : nextQuantity <= criticalThreshold ? "crítico" : nextQuantity <= lowThreshold ? "baixo estoque" : "disponível";
      // Saída num item com lote precisa baixar o lote que vence primeiro. Sem
      // isto a soma dos lotes fica maior que o saldo do item e a conciliação
      // passa a mentir — era o que /api/consumables fazia antes da unificação.
      if (outgoing && jewelry.track_lots) {
        let porBaixar = quantity;
        const lotes = await tx.all(`SELECT id, remaining_quantity FROM inventory_item_lots
           WHERE inventory_item_id=? AND active=true AND remaining_quantity > 0
           ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date NULLS LAST, id
           FOR UPDATE`, [jewelry.id]);
        for (const lote of lotes) {
          if (porBaixar <= 0) break;
          const baixa = Math.min(porBaixar, Number(lote.remaining_quantity || 0));
          if (baixa <= 0) continue;
          await tx.run("UPDATE inventory_item_lots SET remaining_quantity=remaining_quantity-?, updated_at=CURRENT_TIMESTAMP WHERE id=?", [baixa, lote.id]);
          porBaixar -= baixa;
        }
      }
      await tx.run("INSERT INTO stock_movements (jewelry_id, variant_id, movement_type, quantity, notes, movement_date) VALUES (?, ?, ?, ?, ?, ?)", [
        jewelry.id,
        variants[0]?.id || null,
        movementType,
        quantity,
        req.body.notes || "",
        req.body.movement_date || new Date().toISOString().slice(0, 10)
      ]);
      if (variants[0]) {
        await tx.run("UPDATE jewelry_variants SET quantity = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [nextQuantity, variantStatus(nextQuantity, variants[0].low_stock_threshold), variants[0].id]);
        await syncProductInventory(tx, jewelry.id);
      } else {
        await tx.run("UPDATE jewelry_inventory SET quantity = ?, status = CASE WHEN status='arquivado' THEN status ELSE ? END, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [nextQuantity, status, req.params.id]);
      }
      await recordAudit(tx, {
        req,
        module: "inventory",
        action: "stock_movement",
        entityType: variants[0] ? "inventory_variant" : "inventory_item",
        entityId: variants[0]?.id || jewelry.id,
        reason: String(req.body.notes || movementType),
        before: { quantity: currentQuantity },
        after: { quantity: nextQuantity },
        metadata: { inventory_item_id: jewelry.id, movement_type: movementType, quantity }
      });
    });
    res.json({
      ok: true,
      jewelry: await db.get("SELECT * FROM jewelry_inventory WHERE id = ?", [req.params.id]),
      movements: visibleMovementCosts(req, await db.all(
        "SELECT * FROM stock_movements WHERE jewelry_id = ? ORDER BY movement_date DESC, id DESC LIMIT 20", [req.params.id],
      ))
    });
  } catch (error) {
    if (error instanceof CompositionError) return compositionFailure(res, error);
    if (error instanceof InvalidStockQuantityError || error instanceof InsufficientStockError || [404, 409].includes(error.statusCode)) {
      return res.status(error.statusCode || 400).json({ error: error.message });
    }
    throw error;
  }
}));

router.delete("/api/jewelry/:id", withFeature("basic_inventory", async (req, res, db) => {
  if (!authorizePermission(req, res, P.INVENTORY_DELETE)) return;
  const jewelry = await db.get("SELECT * FROM jewelry_inventory WHERE id = ?", [req.params.id]);
  if (!jewelry) return res.status(404).json({ error: "Item de estoque não encontrado." });
  try {
    await db.transaction(async (tx) => {
      await tx.get("SELECT id FROM jewelry_inventory WHERE id=? FOR UPDATE", [req.params.id]);
      const linked = await tx.get(`
    SELECT
      (SELECT COUNT(*) FROM appointments WHERE jewelry_id = ?) +
      (SELECT COUNT(*) FROM stock_movements WHERE jewelry_id = ?) +
      (SELECT COUNT(*) FROM sales_order_items WHERE product_id = ?) +
      (SELECT COUNT(*) FROM appointment_items WHERE jewelry_id = ?) +
      (SELECT COUNT(*) FROM service_execution_items WHERE product_id = ?) +
      (SELECT COUNT(*) FROM commission_entries WHERE product_id = ?) +
      (SELECT COUNT(*) FROM procedure_chemical_indicators WHERE jewelry_id = ?) +
      (SELECT COUNT(*) FROM appointment_consumptions WHERE inventory_item_id = ?) AS count
  `, Array(8).fill(req.params.id));
      if (Number(linked?.count || 0)) {
        return res.status(409).json({ error: "Este produto possui histórico de atendimentos, vendas ou estoque e não pode ser excluído permanentemente. Use Desativar para preservar os registros." });
      }
      // A auditoria mantém seus snapshots mesmo após excluir um cadastro sem uso.
      await tx.run("UPDATE inventory_audit_log SET jewelry_id=NULL WHERE jewelry_id=?", [req.params.id]);
      await tx.run("DELETE FROM jewelry_inventory WHERE id = ?", [req.params.id]);
      await recordAudit(tx, {
    req,
    module: "inventory",
    action: "delete",
    entityType: "inventory_item",
    entityId: jewelry.id,
    reason: String(req.body?.reason || "Exclusão de item sem histórico vinculado"),
    before: jewelry,
    severity: "critical"
  });
    });
  } catch (error) {
    if (error.code === "23503") return res.status(409).json({ error: "Este produto possui vínculos de estoque e não pode ser excluído permanentemente. Use Desativar ou remova os vínculos de configuração." });
    throw error;
  }
  if (res.headersSent) return;
  // Arquivar mantém a linha (e a contagem); excluir de verdade não.
  invalidateUsageCache(req.tenant?.id);
  res.json({ ok: true, deleted: true });
}));

export default router;
