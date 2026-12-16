import { syncProductInventory } from "./inventory.js";
import { localTimestamp, variantStatus } from "./utils.js";

const maxStock = 2147483647;
const targetKey = (id, variantId) => `${id}:${variantId ?? 0}`;
const itemCost = (row) => Math.round(Number(row.cost_value || 0) * 100);
const stockCost = (row) => Number(row.purchase_cost_cents) || itemCost(row);

export class CompositionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function integer(value, label, maximum = maxStock) {
  const number = Number(value);
  if (typeof value === "boolean" || !Number.isInteger(number) || number < 1 || number > maximum)
    throw new CompositionError(`${label} deve ser um número inteiro positivo de até ${maximum}.`);
  return number;
}

export function lockCompositionStock(db) {
  return db.get("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':jewelry-composition', 0))");
}

async function target(db, id, variantId, { lock = false, allowInactive = false } = {}) {
  const product = await db.get(`SELECT * FROM jewelry_inventory WHERE id=? ${lock ? "FOR UPDATE" : ""}`, [id]);
  if (!product || (!allowInactive && (product.status === "arquivado" || !product.track_stock)))
    throw new CompositionError("Item de estoque indisponível.", 409);

  const variants = await db.all(
    `SELECT * FROM jewelry_variants WHERE jewelry_id=? AND ${allowInactive && variantId ? "id=?" : "is_active=1"}
      ORDER BY id ${lock ? "FOR UPDATE" : ""}`,
    allowInactive && variantId ? [id, variantId] : [id],
  );
  const variant = variantId ? variants.find((row) => row.id === Number(variantId)) : null;
  if ((variantId && !variant) || (!variantId && variants.length && !allowInactive))
    throw new CompositionError(`Selecione a variação exata de ${product.name}.`, 409);
  return { product, variant, row: variant || product, variantId: variant?.id ?? null };
}

function getRecipe(db, productId, variantId) {
  return db.get("SELECT * FROM jewelry_compositions WHERE product_id=? AND variant_id IS NOT DISTINCT FROM ?", [
    productId,
    variantId ?? null,
  ]);
}

function getComponents(db, recipeId) {
  return db.all(
    `SELECT c.id,c.component_id,c.variant_id,c.quantity,c.allocation_weight, i.name,
      COALESCE(NULLIF(v.sku,''),i.sku) AS sku,v.variation_name,i.category,
      COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.variation_id=v.id ORDER BY pi.is_primary DESC, pi.sort_order, pi.id LIMIT 1),i.image_url,i.photo_url) AS image_url
      FROM jewelry_composition_components c JOIN jewelry_inventory i ON i.id=c.component_id
      LEFT JOIN jewelry_variants v ON v.id=c.variant_id WHERE c.composition_id=? ORDER BY c.id`,
    [recipeId],
  );
}

function normalizeComponents(items) {
  if (!Array.isArray(items) || !items.length || items.length > 30)
    throw new CompositionError("Adicione de 1 a 30 componentes à composição.");
  const seen = new Set();
  const normalized = items.map((line) => {
    const component_id = integer(line?.component_id, "Componente");
    const variant_id = line.variant_id ? integer(line.variant_id, "Variação") : null;
    const key = targetKey(component_id, variant_id);
    if (seen.has(key)) throw new CompositionError("Informe cada componente e variação uma única vez.");
    seen.add(key);
    return {
      component_id,
      variant_id,
      quantity: integer(line.quantity, "Quantidade do componente", 1000),
      allocation_weight:
        line.allocation_weight == null || line.allocation_weight === ""
          ? null
          : integer(line.allocation_weight, "Peso de rateio", 1000000),
    };
  });
  if (normalized.some((line) => line.allocation_weight) && normalized.some((line) => !line.allocation_weight))
    throw new CompositionError(
      "Preencha todos os pesos de rateio, ou deixe todos em branco para usar o custo cadastrado.",
    );
  return normalized;
}

export async function saveJewelryControl(db, productId, body) {
  const kind = body?.kind;
  if (!["unit", "component", "composed"].includes(kind)) throw new CompositionError("Selecione o tipo de controle.");
  return db.transaction(async (tx) => {
    await lockCompositionStock(tx);
    const product = await tx.get("SELECT * FROM jewelry_inventory WHERE id=? FOR UPDATE", [productId]);
    if (!product || product.status === "arquivado") throw new CompositionError("Produto não encontrado.", 404);
    if (kind !== "unit" && !product.track_stock) throw new CompositionError("Ative o controle de estoque deste item.");
    if (kind === "component" && !product.can_use_in_service)
      throw new CompositionError("Habilite o uso em procedimentos antes de definir este item como componente.");
    if (kind === "composed") {
      const parentUsed = await tx.get("SELECT id FROM jewelry_composition_components WHERE component_id=? LIMIT 1", [
        productId,
      ]);
      if (parentUsed) throw new CompositionError("Este item já é componente de uma composição.", 409);
      const selected = await target(tx, productId, body.variant_id || null, { lock: true });
      const lines = normalizeComponents(body.components);
      const recipe = await getRecipe(tx, productId, selected.variantId);
      const previous = recipe ? await getComponents(tx, recipe.id) : [];
      const shape = (items) =>
        items
          .map((line) => `${targetKey(line.component_id, line.variant_id)}:${line.quantity}`)
          .sort()
          .join(",");
      if (recipe && Number(selected.row.quantity) > 0 && shape(previous) !== shape(lines))
        throw new CompositionError(
          "Desmonte ou utilize as peças montadas antes de alterar os componentes desta variação.",
          409,
        );
      for (const line of lines) {
        if (line.component_id === Number(productId))
          throw new CompositionError("Uma joia não pode conter a si própria.");
        const part = await target(tx, line.component_id, line.variant_id, { lock: true });
        if (part.product.composition_kind !== "component" || !part.product.can_use_in_service)
          throw new CompositionError(`Marque ${part.product.name} como componente utilizável em procedimentos.`, 409);
      }
      const saved = await tx.get(
        `INSERT INTO jewelry_compositions(product_id,variant_id,favorite) VALUES(?,?,?)
         ON CONFLICT(product_id,(COALESCE(variant_id,0))) DO UPDATE SET favorite=excluded.favorite,updated_at=now() RETURNING id`,
        [productId, selected.variantId, body.favorite === true],
      );
      await tx.run("DELETE FROM jewelry_composition_components WHERE composition_id=?", [saved.id]);
      for (const line of lines)
        await tx.run(
          `INSERT INTO jewelry_composition_components(composition_id,component_id,variant_id,quantity,allocation_weight)
         VALUES(?,?,?,?,?)`,
          [saved.id, line.component_id, line.variant_id, line.quantity, line.allocation_weight],
        );
    } else {
      if (
        kind === "unit" &&
        (await tx.get("SELECT id FROM jewelry_composition_components WHERE component_id=? LIMIT 1", [productId]))
      )
        throw new CompositionError("Retire este componente das composições antes de mudar o controle.", 409);
      if (product.composition_kind === "composed" && Number(product.quantity) > 0)
        throw new CompositionError("Utilize ou desmonte as peças montadas antes de mudar o tipo de controle.", 409);
      await tx.run("DELETE FROM jewelry_compositions WHERE product_id=?", [productId]);
    }
    await tx.run("UPDATE jewelry_inventory SET composition_kind=? WHERE id=?", [kind, productId]);
    return { kind };
  });
}

async function activeLots(db, entry, lock = false) {
  return db.all(
    `SELECT l.*, (l.expiry_date IS NOT NULL AND l.expiry_date<CURRENT_DATE) AS expired
     FROM inventory_item_lots l
     WHERE inventory_item_id=? AND product_variant_id IS NOT DISTINCT FROM ? AND active=true AND remaining_quantity>0
     ORDER BY expiry_date NULLS LAST,id ${lock ? "FOR UPDATE" : ""}`,
    [entry.product.id, entry.variantId],
  );
}

async function usableStock(db, entry, { appointmentId = null, lots } = {}) {
  const reserved = await db.get(
    `SELECT COALESCE(SUM(quantity),0)::int AS quantity FROM inventory_reservations
     WHERE jewelry_id=? AND jewelry_variant_id IS NOT DISTINCT FROM ? AND status='active'
     AND expires_at>CURRENT_TIMESTAMP AND (?::int IS NULL OR appointment_id IS DISTINCT FROM ?::int)`,
    [entry.product.id, entry.variantId, appointmentId, appointmentId],
  );
  const expired = (lots ?? (await activeLots(db, entry)))
    .filter((lot) => lot.expired)
    .reduce((sum, lot) => sum + Number(lot.remaining_quantity), 0);
  return Math.max(0, Number(entry.row.quantity) - expired - Number(reserved.quantity));
}

async function describeRecipe(db, row, includeCost) {
  const components = await getComponents(db, row.id);
  let available = null;
  let total = 0;
  for (const part of components) {
    let quantity = 0;
    let cost = 0;
    try {
      const entry = await target(db, part.component_id, part.variant_id);
      if (entry.product.composition_kind === "component") quantity = await usableStock(db, entry);
      cost = itemCost(entry.row);
    } catch (error) {
      if (!(error instanceof CompositionError)) throw error;
    }
    part.available_quantity = quantity;
    if (includeCost) part.cost_value = cost / 100;
    else delete part.allocation_weight;
    total += cost * part.quantity;
    const possible = Math.floor(quantity / part.quantity);
    available = available === null ? possible : Math.min(available, possible);
  }
  return {
    ...row,
    components,
    available_to_assemble: available ?? 0,
    ...(includeCost ? { cost_value: total / 100 } : {}),
  };
}

export async function listJewelryCompositions(db, { productIds = [], includeCost = false } = {}) {
  const rows = await db.all(
    `SELECT r.*, i.name, i.category, COALESCE(NULLIF(v.sku,''),i.sku) AS sku, v.variation_name,
      COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.variation_id=v.id ORDER BY pi.is_primary DESC, pi.sort_order, pi.id LIMIT 1),i.image_url,i.photo_url) AS image_url, COALESCE(v.quantity,i.quantity) AS physical_quantity
     FROM jewelry_compositions r JOIN jewelry_inventory i ON i.id=r.product_id
     LEFT JOIN jewelry_variants v ON v.id=r.variant_id
     WHERE i.status<>'arquivado' AND i.track_stock AND (r.variant_id IS NULL OR v.is_active=1)
       ${productIds.length ? "AND r.product_id=ANY(?::int[])" : ""}
     ORDER BY r.favorite DESC,i.name,r.id`,
    productIds.length ? [productIds] : [],
  );
  const result = [];
  for (const row of rows) result.push(await describeRecipe(db, row, includeCost));
  return result;
}

export async function attachCompositionAvailability(db, items) {
  const ids = items.filter((item) => item.composition_kind === "composed").map((item) => item.id);
  if (!ids.length) return items;
  const recipes = await listJewelryCompositions(db, { productIds: ids });
  const byTarget = new Map(
    recipes.map((recipe) => [targetKey(recipe.product_id, recipe.variant_id), recipe.available_to_assemble]),
  );
  for (const item of items) {
    if (item.composition_kind !== "composed") continue;
    item.available_to_assemble = byTarget.get(targetKey(item.id, null)) ?? 0;
    for (const variant of item.variants || [])
      variant.available_to_assemble = byTarget.get(targetKey(item.id, variant.id)) ?? 0;
  }
  return items;
}

export function splitCompositionCents(total, weights) {
  const sum = weights.reduce((value, weight) => value + BigInt(weight), 0n);
  const proportions = sum === 0n ? weights.map(() => 1) : weights;
  const denominator = sum || BigInt(weights.length);
  const allocated = proportions.map((weight, index) => {
    const scaled = BigInt(total) * BigInt(weight);
    return { index, value: Number(scaled / denominator), remainder: scaled % denominator };
  });
  let leftover = total - allocated.reduce((value, part) => value + part.value, 0);
  for (const part of [...allocated].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  )) {
    if (!leftover) break;
    part.value++;
    leftover--;
  }
  return allocated.map((part) => part.value);
}

async function updateBalance(db, entry, quantity, incomingCents = null) {
  const previous = Number(entry.row.quantity);
  if (quantity < 0 || quantity > maxStock)
    throw new CompositionError(`Saldo fora do limite para ${entry.product.name}.`, 409);
  const table = entry.variant ? "jewelry_variants" : "jewelry_inventory";
  const status =
    entry.row.status === "arquivado" ? "arquivado" : variantStatus(quantity, entry.row.low_stock_threshold);
  if (incomingCents === null) {
    await db.run(`UPDATE ${table} SET quantity=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`, [
      quantity,
      status,
      entry.row.id,
    ]);
  } else {
    const average = Number(
      (BigInt(previous) * BigInt(stockCost(entry.row)) + BigInt(incomingCents) + BigInt(Math.floor(quantity / 2))) /
        BigInt(quantity),
    );
    if (average > maxStock) throw new CompositionError(`Custo acima do limite para ${entry.product.name}.`);
    await db.run(
      `UPDATE ${table} SET quantity=?,status=?,cost_value=?,purchase_cost_cents=?,
       total_cost_cents=?+allocated_freight_cents+additional_cost_cents,cost_estimated=0,updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      [quantity, status, average / 100, average, average, entry.row.id],
    );
  }
  if (entry.variant) await syncProductInventory(db, entry.product.id);
}

async function logMovement(db, entry, direction, quantity, costCents, lots, operation, refs = {}) {
  return db.get(
    `INSERT INTO stock_movements
      (jewelry_id,variant_id,movement_type,quantity,notes,movement_date,purchase_order_id,purchase_order_item_id,
       sales_order_id,sales_order_item_id,sales_return_item_id,composition_operation_id,composition_cost_cents,composition_lots,
       appointment_id,appointment_professional_id,appointment_client_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT client_id FROM appointments WHERE id=?)) RETURNING id`,
    [
      entry.product.id,
      entry.variantId,
      direction,
      quantity,
      operation.reason,
      localTimestamp(),
      refs.purchaseId ?? null,
      refs.purchaseLineId ?? null,
      refs.saleId ?? null,
      refs.saleLineId ?? null,
      refs.saleReturnLineId ?? null,
      operation.id,
      costCents,
      JSON.stringify(lots),operation.appointment_id ?? null,operation.professional_id ?? null,operation.appointment_id ?? null,
    ],
  );
}

async function withdraw(db, entry, quantity, operation, refs = {}, { allowExpired = false } = {}) {
  const lots = await activeLots(db, entry, true);
  const available = await usableStock(db, entry, {
    appointmentId: operation.appointment_id,
    lots: allowExpired ? [] : lots,
  });
  if (available < quantity)
    throw new CompositionError(
      `Estoque insuficiente de ${entry.product.name}${entry.variant?.sku ? ` (${entry.variant.sku})` : ""}: ${available} disponível(is), ${quantity} solicitado(s).`,
      409,
    );
  let remaining = quantity;
  let costCents = 0;
  const allocations = [];
  for (const lot of lots) {
    if (!remaining) break;
    if (lot.expired && !allowExpired) continue;
    const used = Math.min(remaining, Number(lot.remaining_quantity));
    const cents = itemCost({ cost_value: lot.unit_cost });
    await db.run("UPDATE inventory_item_lots SET remaining_quantity=remaining_quantity-?,updated_at=now() WHERE id=?", [
      used,
      lot.id,
    ]);
    allocations.push({
      id: lot.id,
      quantity: used,
      unit_cost_cents: cents,
      batch_code: lot.batch_code,
      expiry_date: lot.expiry_date,
      purchase_order_id: lot.purchase_order_id,
      purchase_order_item_id: lot.purchase_order_item_id,
      composition_operation_id: lot.composition_operation_id,
    });
    costCents += used * cents;
    remaining -= used;
  }
  const untrackedCost = itemCost(entry.row);
  if (remaining) {
    allocations.push({ id: null, quantity: remaining, unit_cost_cents: untrackedCost });
    costCents += remaining * untrackedCost;
  }
  if (!Number.isSafeInteger(costCents)) throw new CompositionError("Custo da movimentação fora do limite.");
  await updateBalance(db, entry, Number(entry.row.quantity) - quantity);
  await logMovement(db, entry, "Saida", quantity, costCents, allocations, operation, refs);
  return { costCents, allocations };
}

async function deposit(db, entry, quantity, costCents, operation, refs = {}, lotSource = null) {
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    quantity > maxStock ||
    !Number.isSafeInteger(costCents) ||
    costCents < 0
  )
    throw new CompositionError("Quantidade ou custo da movimentação fora do limite.");
  await updateBalance(db, entry, Number(entry.row.quantity) + quantity, costCents);
  const lots = [];
  if (lotSource) {
    const remainder = costCents % quantity;
    const base = Math.floor(costCents / quantity);
    for (const [units, cents] of [
      [quantity - remainder, base],
      [remainder, base + 1],
    ]) {
      if (!units) continue;
      const lot = await db.get(
        `INSERT INTO inventory_item_lots
         (inventory_item_id,product_variant_id,purchase_order_id,purchase_order_item_id,batch_code,expiry_date,
          received_quantity,remaining_quantity,unit_cost,notes,composition_operation_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
        [
          entry.product.id,
          entry.variantId,
          lotSource.purchase_order_id ?? refs.purchaseId ?? null,
          lotSource.purchase_order_item_id ?? refs.purchaseLineId ?? null,
          lotSource.batch_code || "",
          lotSource.expiry_date ?? null,
          units,
          units,
          cents / 100,
          operation.reason,
          operation.id,
        ],
      );
      lots.push({
        id: lot.id,
        quantity: units,
        unit_cost_cents: cents,
        batch_code: lotSource.batch_code,
        purchase_order_id: lotSource.purchase_order_id ?? refs.purchaseId ?? null,
        source_lot_id: lotSource.id ?? null,
      });
    }
  }
  await logMovement(db, entry, "Entrada", quantity, costCents, lots, operation, refs);
  return lots;
}

async function createOperation(db, entry, kind, quantity, reason, recipe, refs) {
  return db.get(
    `INSERT INTO jewelry_composition_operations
     (product_id,variant_id,kind,quantity,reason,recipe,user_id,appointment_id,appointment_line_id,professional_id,request_key)
     VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`,
    [
      entry.product.id,
      entry.variantId,
      kind,
      quantity,
      reason,
      JSON.stringify(recipe),
      refs.userId ?? null,
      refs.appointmentId ?? null,
      refs.appointmentLineId ?? null,
      refs.professionalId ?? null,
      refs.requestKey ?? null,
    ],
  );
}

async function resolveRecipe(db, entry) {
  const recipe = await getRecipe(db, entry.product.id, entry.variantId);
  if (!recipe) throw new CompositionError(`Cadastre a composição de ${entry.product.name} para esta variação.`, 409);
  return getComponents(db, recipe.id);
}

async function currentParts(db, recipe, qty) {
  const result = [];
  for (const part of recipe) {
    const entry = await target(db, part.component_id, part.variant_id, { lock: true });
    if (entry.product.composition_kind !== "component")
      throw new CompositionError(`Componente ${entry.product.name} indisponível.`, 409);
    result.push({
      entry,
      quantity: integer(Number(part.quantity) * qty, "Total de componentes"),
      weight: part.allocation_weight,
    });
  }
  return result;
}

function costsForParts(total, parts) {
  const manual = parts.every((part) => part.weight);
  const weights = manual
    ? parts.map((part) => part.weight)
    : parts.map((part) => BigInt(itemCost(part.entry.row)) * BigInt(part.quantity));
  return splitCompositionCents(total, weights.some(Boolean) ? weights : parts.map((part) => part.quantity));
}

function oldestExpiry(lots) {
  return (
    lots
      .map((lot) => lot.expiry_date)
      .filter(Boolean)
      .sort((a, b) => new Date(a) - new Date(b))[0] ?? null
  );
}

async function disassemblyCosts(db, allocation, parts) {
  const total = allocation.quantity * allocation.unit_cost_cents;
  if (!allocation.composition_operation_id) return costsForParts(total, parts);
  const original = await db.all(
    `SELECT m.jewelry_id,m.variant_id,m.composition_cost_cents FROM stock_movements m
     JOIN jewelry_composition_operations o ON o.id=m.composition_operation_id
     WHERE o.id=? AND o.kind='assemble' AND m.movement_type='Saida'`,
    [allocation.composition_operation_id],
  );
  const weights = new Map(
    original.map((row) => [targetKey(row.jewelry_id, row.variant_id), BigInt(row.composition_cost_cents)]),
  );
  if (parts.every((part) => weights.has(targetKey(part.entry.product.id, part.entry.variantId))))
    return splitCompositionCents(
      total,
      parts.map((part) => weights.get(targetKey(part.entry.product.id, part.entry.variantId))),
    );
  return costsForParts(total, parts);
}

export async function moveJewelryComposition(db, productId, body, userId) {
  const quantity = integer(body?.quantity, "Quantidade");
  const kind = body?.kind;
  if (!["assemble", "disassemble"].includes(kind)) throw new CompositionError("Selecione montagem ou desmontagem.");
  const reason = String(body?.reason ?? "").trim();
  if (!reason || reason.length > 500) throw new CompositionError("Informe o motivo com até 500 caracteres.");
  const requestKey = typeof body?.request_key === "string" ? body.request_key : "";
  if (!/^[0-9a-f-]{36}$/i.test(requestKey)) throw new CompositionError("Chave da movimentação inválida.");
  return db.transaction(async (tx) => {
    await lockCompositionStock(tx);
    const previous = await tx.get("SELECT * FROM jewelry_composition_operations WHERE request_key=?", [requestKey]);
    if (previous) {
      if (
        previous.product_id !== Number(productId) ||
        previous.variant_id !== (Number(body.variant_id) || null) ||
        previous.kind !== kind ||
        previous.quantity !== quantity ||
        previous.reason !== reason
      )
        throw new CompositionError("Esta chave já foi usada em outra movimentação.", 409);
      return previous;
    }
    const entry = await target(tx, productId, body.variant_id || null, { lock: true });
    if (entry.product.composition_kind !== "composed") throw new CompositionError("Selecione uma joia composta.");
    const recipe = await resolveRecipe(tx, entry);
    const parts = await currentParts(tx, recipe, quantity);
    const operation = await createOperation(tx, entry, kind, quantity, reason, recipe, { userId, requestKey });
    if (kind === "assemble") {
      let total = 0;
      const lots = [];
      for (const part of parts) {
        const output = await withdraw(tx, part.entry, part.quantity, operation);
        total += output.costCents;
        lots.push(...output.allocations);
      }
      await deposit(
        tx,
        entry,
        quantity,
        total,
        operation,
        {},
        {
          batch_code: `MONTAGEM-${operation.id}`,
          expiry_date: oldestExpiry(lots),
        },
      );
    } else {
      const input = await withdraw(tx, entry, quantity, operation, {}, { allowExpired: true });
      for (const allocation of input.allocations) {
        const batchParts = await currentParts(tx, recipe, allocation.quantity);
        const cents = await disassemblyCosts(tx, allocation, batchParts);
        for (const [index, part] of batchParts.entries()) {
          await deposit(tx, part.entry, part.quantity, cents[index], operation, {}, allocation.id ? allocation : null);
        }
      }
    }
    return operation;
  });
}

export async function snapshotJewelryPurchase(db, productId, variantId, receiptMode, weights) {
  const product = await db.get("SELECT composition_kind FROM jewelry_inventory WHERE id=?", [productId]);
  if (!product || product.composition_kind === "unit") {
    if (receiptMode === "split") throw new CompositionError("Somente uma joia composta pode entrar como componentes.");
    return null;
  }
  if (product.composition_kind !== "composed" || receiptMode === "whole") return { mode: "whole" };
  const entry = await target(db, productId, variantId);
  const recipe = await resolveRecipe(db, entry);
  if (weights != null) {
    if (typeof weights !== "object" || Array.isArray(weights) || Object.keys(weights).length !== recipe.length)
      throw new CompositionError("Informe o rateio manual de todos os componentes.");
    for (const part of recipe)
      part.allocation_weight = integer(
        weights[targetKey(part.component_id, part.variant_id)],
        "Peso de rateio",
        1000000,
      );
  }
  return { mode: "split", recipe };
}

export async function receiveJewelryPurchase(db, purchase, line, quantity, totalCents, userId) {
  if (!line.composition_snapshot) return false;
  await lockCompositionStock(db);
  const entry = await target(db, line.product_id, line.product_variant_id, { lock: true });
  const recipe = line.composition_snapshot.recipe ?? [];
  const operation = await createOperation(
    db,
    entry,
    "purchase",
    quantity,
    `Entrada da compra #${purchase.id}`,
    recipe,
    { userId },
  );
  const refs = { purchaseId: purchase.id, purchaseLineId: line.id };
  const lot = { batch_code: line.batch_code || "", expiry_date: line.expiry_date };
  if (line.composition_snapshot.mode === "whole") {
    await deposit(
      db,
      entry,
      quantity,
      totalCents,
      operation,
      refs,
      line.batch_code || line.expiry_date || entry.product.track_lots ? lot : null,
    );
  } else {
    const parts = await currentParts(db, recipe, quantity);
    const costs = costsForParts(totalCents, parts);
    for (const [index, part] of parts.entries()) {
      const track = line.batch_code || line.expiry_date || part.entry.product.track_lots;
      await deposit(db, part.entry, part.quantity, costs[index], operation, refs, track ? lot : null);
    }
  }
  return true;
}

async function appointmentEntry(db, line, lock = false) {
  const product = await db.get("SELECT composition_kind FROM jewelry_inventory WHERE id=?", [line.jewelry_id]);
  if (!product || product.composition_kind === "unit") return null;
  let variantId = line.jewelry_variant_id;
  if (!variantId) {
    const variants = await db.all(
      "SELECT id FROM jewelry_variants WHERE jewelry_id=? AND is_active=1 ORDER BY id LIMIT 2",
      [line.jewelry_id],
    );
    if (variants.length === 1) variantId = variants[0].id;
  }
  const entry = await target(db, line.jewelry_id, variantId, { lock });
  if (!entry.product.can_use_in_service)
    throw new CompositionError(`${entry.product.name} não está habilitado para procedimentos.`, 409);
  return entry;
}

export async function validateCompositionAppointmentItems(db, items, appointmentId = null) {
  const handled = new Set();
  const remainingByTarget = new Map();
  async function reserve(entry, qty, partial = false) {
    const key = targetKey(entry.product.id, entry.variantId);
    if (!remainingByTarget.has(key)) remainingByTarget.set(key, await usableStock(db, entry, { appointmentId }));
    const available = remainingByTarget.get(key);
    if (!partial && qty > available)
      throw new CompositionError(`Estoque insuficiente de ${entry.product.name} para este atendimento.`, 409);
    const used = Math.min(qty, available);
    remainingByTarget.set(key, available - used);
    return qty - used;
  }
  for (const line of items) {
    if (!line.jewelry_id) continue;
    const entry = await appointmentEntry(db, line);
    if (!entry) continue;
    const qty = integer(line.quantity || 1, "Quantidade de joias");
    handled.add(line);
    const composed = entry.product.composition_kind === "composed";
    const remaining = await reserve(entry, qty, composed);
    if (!remaining) continue;
    for (const part of await resolveRecipe(db, entry)) {
      const component = await target(db, part.component_id, part.variant_id);
      if (component.product.composition_kind !== "component")
        throw new CompositionError(`Componente ${component.product.name} indisponível.`, 409);
      await reserve(component, part.quantity * remaining);
    }
  }
  return handled;
}

export async function consumeJewelryComposition(db, appointment, line, userId) {
  const entry = await appointmentEntry(db, line, true);
  if (!entry) return false;
  const quantity = integer(line.quantity || 1, "Quantidade de joias");
  const composed = entry.product.composition_kind === "composed";
  const available = await usableStock(db, entry, { appointmentId: appointment.id });
  const ready = composed ? Math.min(quantity, available) : quantity;
  const recipe = ready < quantity ? await resolveRecipe(db, entry) : [];
  const operation = await createOperation(db, entry, "use", quantity, `Uso no atendimento #${appointment.id}`, recipe, {
    userId,
    appointmentId: appointment.id,
    appointmentLineId: line.id,
    professionalId: appointment.professional_id,
  });
  if (ready) await withdraw(db, entry, ready, operation);
  if (ready < quantity) {
    for (const part of await currentParts(db, recipe, quantity - ready))
      await withdraw(db, part.entry, part.quantity, operation);
  }
  return true;
}

async function returnMovement(db, movement, quantity, operation, refs = {}, skip = 0) {
  const entry = await target(db, movement.jewelry_id, movement.variant_id, { lock: true, allowInactive: true });
  let remaining = quantity;
  let cents = 0;
  const lotRows = [];
  for (const original of movement.composition_lots || []) {
    const excluded = Math.min(skip, original.quantity);
    skip -= excluded;
    const qty = Math.min(remaining, original.quantity - excluded);
    if (!qty) continue;
    remaining -= qty;
    cents += qty * original.unit_cost_cents;
    if (!original.id) continue;
    await db.run("UPDATE inventory_item_lots SET remaining_quantity=remaining_quantity+?,updated_at=now() WHERE id=?", [
      qty,
      original.id,
    ]);
    lotRows.push({ ...original, quantity: qty });
  }
  if (remaining) throw new CompositionError("A movimentação de origem não cobre o estorno.", 409);
  await updateBalance(db, entry, Number(entry.row.quantity) + quantity, cents);
  await logMovement(db, entry, "Entrada", quantity, cents, lotRows, operation, refs);
}

export async function reverseJewelryCompositionUse(db, appointmentId, userId = null) {
  const rows = await db.all(
    `SELECT * FROM jewelry_composition_operations WHERE appointment_id=? AND kind='use' AND reversed_at IS NULL
     ORDER BY id FOR UPDATE`,
    [appointmentId],
  );
  const handled = new Set();
  for (const row of rows) {
    const entry = await target(db, row.product_id, row.variant_id, { lock: true, allowInactive: true });
    const reversal = await createOperation(
      db,
      entry,
      "return",
      row.quantity,
      `Estorno do atendimento #${appointmentId}`,
      row.recipe,
      {
        userId,
        appointmentId,
        appointmentLineId: row.appointment_line_id,
        professionalId: row.professional_id,
      },
    );
    const movements = await db.all("SELECT * FROM stock_movements WHERE composition_operation_id=? ORDER BY id", [
      row.id,
    ]);
    for (const movement of movements) await returnMovement(db, movement, movement.quantity, reversal);
    await db.run("UPDATE jewelry_composition_operations SET reversed_at=now() WHERE id=?", [row.id]);
    handled.add(row.appointment_line_id ?? null);
  }
  return handled;
}

export async function deductJewelryCompositionSale(db, inventory, item, orderId) {
  if (inventory.composition_kind === "unit") return null;
  await lockCompositionStock(db);
  const exists =
    item.id &&
    (await db.get(
      "SELECT id FROM stock_movements WHERE sales_order_id=? AND sales_order_item_id=? AND movement_type='Saida'",
      [orderId, item.id],
    ));
  if (exists) return false;
  let variantId = item.product_variant_id;
  if (!variantId) {
    const variant = await db.get(
      "SELECT id FROM jewelry_variants WHERE jewelry_id=? AND is_active=1 AND quantity>0 ORDER BY id LIMIT 1",
      [item.product_id],
    );
    variantId = variant?.id;
  }
  const entry = await target(db, item.product_id, variantId, { lock: true });
  if (!entry.product.can_sell) throw new CompositionError("Este item não está habilitado para venda.", 409);
  const order = await db.get("SELECT created_by_user_id,appointment_id FROM sales_orders WHERE id=?", [orderId]);
  const quantity = integer(item.quantity || 1, "Quantidade da venda");
  const operation = await createOperation(db, entry, "sale", quantity, `Baixa da venda #${orderId}`, [], {
    userId: order?.created_by_user_id,
    appointmentId: order?.appointment_id,
  });
  await withdraw(db, entry, quantity, operation, { saleId: orderId, saleLineId: item.id });
  return true;
}

export async function reverseJewelryCompositionSale(db, orderId, line, returnId, returnLineId, userId) {
  const original = await db.get(
    `SELECT m.* FROM stock_movements m JOIN jewelry_composition_operations o ON o.id=m.composition_operation_id
     WHERE m.sales_order_id=? AND m.sales_order_item_id=? AND o.kind='sale'`,
    [orderId, line.id],
  );
  if (!original) return false;
  await lockCompositionStock(db);
  const entry = await target(db, original.jewelry_id, original.variant_id, { lock: true, allowInactive: true });
  const previous = await db.get(
    `SELECT COALESCE(SUM(ri.quantity),0)::int AS quantity FROM sales_return_items ri
     WHERE ri.sales_order_item_id=? AND ri.id<>?`,
    [line.id, returnLineId],
  );
  const operation = await createOperation(db, entry, "sale_return", line.quantity, `Devolução #${returnId}`, [], {
    userId,
  });
  await returnMovement(db, original, line.quantity, operation, { saleReturnLineId: returnLineId }, previous.quantity);
  return true;
}

export async function compositionHistory(db, productId, includeCost) {
  return db.all(
    `SELECT o.id,o.kind,o.quantity,o.reason,o.created_at,o.appointment_id,o.reversed_at,
      COALESCE(NULLIF(p.name,''),u.name) AS responsible,m.id AS movement_id,m.movement_type,m.quantity AS movement_quantity,
      i.name AS item_name,v.sku,
      ${includeCost ? "m.composition_cost_cents::numeric/100 AS cost_value," : ""}
      po.id AS purchase_id,s.name AS supplier,
      ARRAY(SELECT DISTINCT lot->>'batch_code' FROM jsonb_array_elements(COALESCE(m.composition_lots,'[]')) lot
        WHERE COALESCE(lot->>'batch_code','')<>'') AS batches
     FROM jewelry_composition_operations o JOIN stock_movements m ON m.composition_operation_id=o.id
     JOIN jewelry_inventory i ON i.id=m.jewelry_id LEFT JOIN jewelry_variants v ON v.id=m.variant_id
     LEFT JOIN users u ON u.id=o.user_id LEFT JOIN professionals p ON p.id=o.professional_id
     LEFT JOIN purchase_orders po ON po.id=m.purchase_order_id LEFT JOIN suppliers s ON s.id=po.supplier_id
     WHERE o.product_id=? OR m.jewelry_id=? ORDER BY o.id DESC,m.id LIMIT 300`,
    [productId, productId],
  );
}

export async function adjustJewelryComponent(db, productId, variantId, quantity, outbound, body, userId) {
  const entry = await target(db, productId, variantId, { lock: true });
  const movementName = String(body.movement_type || "Ajuste")
    .trim()
    .slice(0, 80);
  const reason = String(body.notes || "").trim();
  if (!reason || reason.length > 500)
    throw new CompositionError("Informe o motivo da movimentação com até 500 caracteres.");
  const operation = await createOperation(db, entry, "adjust", quantity, `${movementName}: ${reason}`, [], { userId });
  if (outbound) await withdraw(db, entry, quantity, operation, {}, { allowExpired: true });
  else await deposit(db, entry, quantity, stockCost(entry.row) * quantity, operation);
}

export async function registerJewelryCompositionLot(db, productId, body, quantity, increaseStock, userId, mayEditCost) {
  let variantId = body.product_variant_id;
  if (!variantId) {
    const variants = await db.all(
      "SELECT id FROM jewelry_variants WHERE jewelry_id=? AND is_active=1 ORDER BY id LIMIT 2",
      [productId],
    );
    if (variants.length === 1) variantId = variants[0].id;
  }
  const entry = await target(db, productId, variantId, { lock: true });
  const batch = typeof body.batch_code === "string" ? body.batch_code.trim() : "";
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  const expiry = body.expiry_date || null;
  if (
    batch.length > 120 ||
    notes.length > 500 ||
    (expiry &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) ||
        !Number.isFinite(Date.parse(expiry)) ||
        new Date(expiry).toISOString().slice(0, 10) !== expiry))
  )
    throw new CompositionError("Informe um código de lote, observação e validade válidos.");
  let cost = stockCost(entry.row);
  if (body.unit_cost !== undefined && body.unit_cost !== "") {
    if (!mayEditCost) throw new CompositionError("Sem permissão para alterar o custo do lote.", 403);
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(String(body.unit_cost)))
      throw new CompositionError("Informe um custo de lote válido.");
    cost = Math.round(Number(String(body.unit_cost).replace(",", ".")) * 100);
    if (cost > maxStock) throw new CompositionError("Custo acima do limite do estoque.");
  }
  if (increaseStock) {
    const operation = await createOperation(
      db,
      entry,
      "adjust",
      quantity,
      notes || `Entrada do lote ${batch}`.trim(),
      [],
      { userId },
    );
    const lots = await deposit(
      db,
      entry,
      quantity,
      cost * quantity,
      operation,
      {},
      { batch_code: batch, expiry_date: expiry },
    );
    return lots[0].id;
  }
  const existing = await activeLots(db, entry, true);
  const remaining = Number(entry.row.quantity) - existing.reduce((sum, lot) => sum + Number(lot.remaining_quantity), 0);
  if (quantity > remaining)
    throw new CompositionError(`Saldo sem lote insuficiente para esta variação: ${Math.max(0, remaining)}.`, 409);
  const lot = await db.get(
    `INSERT INTO inventory_item_lots(inventory_item_id,product_variant_id,batch_code,expiry_date,received_quantity,remaining_quantity,unit_cost,notes)
     VALUES(?,?,?,?,?,?,?,?) RETURNING id`,
    [productId, entry.variantId, batch, expiry, quantity, quantity, cost / 100, notes],
  );
  return lot.id;
}
