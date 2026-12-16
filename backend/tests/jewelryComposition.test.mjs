import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createTenant, loginTenant, requestWithClinicalFixture as req } from "./helpers.mjs";
import { withTenantSchema } from "../src/db/tenantSession.js";
import { deprovisionTenant } from "../src/services/tenants.js";
import { splitCompositionCents } from "../src/services/jewelryComposition.js";
import { localDate } from "../src/services/utils.js";

test("rateio de joias distribui os centavos sem perder custo", () => {
  assert.deepEqual(splitCompositionCents(3001, [12, 18]), [1200, 1801]);
  assert.deepEqual(splitCompositionCents(10, [0, 0, 0]), [4, 3, 3]);
});

test("composições reaproveitam compras, estoque, atendimentos, vendas e histórico existentes", async () => {
  const clinic = await createTenant("qa-componentes");
  const other = await createTenant("qa-componentes-ilha");
  try {
    const { token } = await loginTenant(clinic.slug, clinic.adminEmail, clinic.adminPassword);
    const api = (path, options) => req(path, { token, tenant: clinic.slug, ...options });
    async function send(path, method, body, expected = 200) {
      const result = await api(path, { method, body });
      assert.equal(result.status, expected, `${method} ${path}: ${JSON.stringify(result.json)}`);
      return result.json;
    }
    const create = (path, body) => send(path, "POST", body, 201);
    const read = (path) => send(path, "GET");
    const product = (name, stock, cost, sku) =>
      create("/jewelry", {
        name,
        category: "Labret",
        material: "Titânio",
        color: "Prata",
        sale_value: 80,
        can_sell: true,
        track_stock: true,
        can_use_in_service: true,
        sku,
        variants: [
          {
            sku: `${sku}-01`,
            variation_name: "1,2 mm",
            material: "Titânio",
            quantity: stock,
            cost_value: cost,
            sale_value: 80,
          },
        ],
      });
    const stem = await product("Haste Labret QA", 0, 12, "QAC-HASTE");
    const top = await product("Topo Ponto de Luz QA", 0, 9, "QAC-TOPO");
    const horseshoe = await product("Haste Ferradura QA", 5, 12, "QAC-CURVA");
    const labret = await product("Labret com Ponto de Luz QA", 0, 0, "QAC-LABRET");
    const finished = await product("Ferradura com Dois Pontos QA", 0, 0, "QAC-FERRADURA");
    const exact = (row) => row.variants[0].id;
    const part = (row, quantity) => ({ component_id: row.id, variant_id: exact(row), quantity });
    const config = (row, components, favorite = false, expected = 200) =>
      send(
        `/jewelry/${row.id}/composition`,
        "PUT",
        { kind: "composed", variant_id: exact(row), favorite, components },
        expected,
      );
    const balance = (row) =>
      withTenantSchema(clinic.tenant.id, (db) =>
        db.get("SELECT quantity FROM jewelry_variants WHERE id=?", [exact(row)]),
      ).then((item) => item.quantity);
    for (const row of [stem, top, horseshoe])
      await send(`/jewelry/${row.id}/composition`, "PUT", { kind: "component" });
    await config(labret, [part(stem, 1), part(labret, 1)], false, 400);
    await config(labret, [part(stem, 1), part(top, 1), part(top, 2)], false, 400);
    await config(labret, [{ ...part(stem, 1), variant_id: exact(top) }, part(top, 1)], false, 409);
    await config(labret, [part(stem, 1), part(top, 1)]);
    await config(finished, [part(horseshoe, 1), part(top, 2)], true);
    assert.equal((await read("/inventory/compositions"))[0].favorite, true);
    assert.equal((await req("/inventory/compositions", { token, tenant: other.slug })).status, 403);

    const supplier = await create("/finance/suppliers", {
      name: "Fornecedor QA Composição",
      person_type: "PJ",
      document: "11222333000181",
    });
    const purchaseBody = {
      supplier_id: supplier.id,
      purchase_date: localDate(),
      first_due_date: localDate(),
      status: "draft",
      idempotency_key: randomUUID(),
      installment_count: 1,
      items: [
        {
          product_id: labret.id,
          product_variant_id: exact(labret),
          unit_cost: 21,
          quantity: 10,
          batch_code: "FORNECEDOR-QA-1",
          expiry_date: "2070-01-01",
        },
      ],
    };
    const purchase = await create("/purchases", purchaseBody);
    assert.equal(purchase.payables.length, 0);
    assert.equal(await balance(top), 0);
    const confirmed = await send(`/purchases/${purchase.id}/confirm`, "POST", {});
    assert.equal(confirmed.payables.length, 1);
    assert.equal(confirmed.total_value, 210);
    const retry = await send(`/purchases/${purchase.id}/confirm`, "POST", {});
    assert.equal(retry.idempotent, true);
    assert.equal(retry.payables.length, 1);
    assert.equal(await balance(top), 10);
    assert.equal(await balance(stem), 10);
    assert.equal(await balance(labret), 0);
    const lotState = await withTenantSchema(clinic.tenant.id, (db) =>
      db.all(
        "SELECT inventory_item_id,product_variant_id,remaining_quantity,unit_cost,batch_code FROM inventory_item_lots WHERE purchase_order_id=? ORDER BY inventory_item_id",
        [purchase.id],
      ),
    );
    assert.deepEqual(
      lotState.map((lot) => [lot.inventory_item_id, lot.product_variant_id, lot.remaining_quantity, lot.unit_cost]),
      [
        [stem.id, exact(stem), 10, 12],
        [top.id, exact(top), 10, 9],
      ],
    );
    assert.ok(lotState.every((lot) => lot.batch_code === "FORNECEDOR-QA-1"));
    const comp = (await read("/inventory/compositions")).find((row) => row.product_id === finished.id);
    assert.equal(comp.cost_value, 30);
    assert.equal(comp.available_to_assemble, 5);
    const options = await read("/options");
    assert.equal(options.jewelry.find((row) => row.id === finished.id).variants[0].available_to_assemble, 5);
    const searchable = await read("/jewelry?search=QAC-TOPO");
    assert.ok((searchable.items || searchable).some((row) => row.id === top.id));

    const operations = `/jewelry/${finished.id}/composition/movements`;
    const assembly = {
      kind: "assemble",
      variant_id: exact(finished),
      quantity: 2,
      reason: "Montagem de bancada",
      request_key: randomUUID(),
    };
    const assembled = await create(operations, assembly);
    assert.equal((await create(operations, assembly)).id, assembled.id);
    await send(operations, "POST", { ...assembly, quantity: 1 }, 409);
    await send(operations, "POST", { ...assembly, quantity: 999, request_key: randomUUID() }, 409);
    assert.equal(await balance(finished), 2);
    assert.equal(await balance(horseshoe), 3);
    assert.equal(await balance(top), 6);
    await config(finished, [part(horseshoe, 1), part(top, 3)], true, 409);
    await create(operations, {
      ...assembly,
      kind: "disassemble",
      quantity: 2,
      reason: "Retornar às peças",
      request_key: randomUUID(),
    });
    assert.equal(await balance(finished), 0);
    assert.equal(await balance(horseshoe), 5);
    assert.equal(await balance(top), 10);

    const professional = await create("/professionals", { name: "Piercer QA" });
    const client = await create("/clients", { full_name: "Pessoa Cliente QA", whatsapp: "11999874121" });
    const appointmentBody = {
      client_id: client.id,
      full_name: "Pessoa Cliente QA",
      whatsapp: "11999874121",
      professional_id: professional.id,
      appointment_date: localDate(new Date(Date.now() + 4 * 86400000)),
      appointment_time: "10:00",
      procedure: "Perfuração QA",
      piercing_region: "Lóbulo",
      status: "confirmado",
      appointment_items: [
        {
          jewelry_id: finished.id,
          jewelry_variant_id: exact(finished),
          quantity: 1,
          procedure_price: 0,
          jewelry_unit_price: 0,
          region: "Lóbulo",
        },
        {
          jewelry_id: top.id,
          jewelry_variant_id: exact(top),
          quantity: 1,
          procedure_price: 0,
          jewelry_unit_price: 0,
          region: "Lóbulo",
        },
      ],
    };
    await send(
      "/appointments",
      "POST",
      {
        ...appointmentBody,
        appointment_items: [
          { ...appointmentBody.appointment_items[0], quantity: 5 },
          appointmentBody.appointment_items[1],
        ],
      },
      409,
    );
    const appointment = await create("/appointments", appointmentBody);
    await send(`/appointments/${appointment.id}/complete`, "POST", { payments: [] });
    assert.equal(await balance(top), 7);
    assert.equal(await balance(horseshoe), 4);
    assert.equal(await balance(stem), 10, "o uso do topo preserva a haste do labret");
    const used = await withTenantSchema(clinic.tenant.id, (db) =>
      db.all(
        `SELECT o.professional_id,o.kind,m.composition_cost_cents,m.quantity FROM jewelry_composition_operations o
       JOIN stock_movements m ON m.composition_operation_id=o.id WHERE o.appointment_id=? ORDER BY m.id`,
        [appointment.id],
      ),
    );
    assert.ok(used.every((movement) => movement.professional_id === professional.id));
    assert.equal(
      used.reduce((sum, movement) => sum + Number(movement.composition_cost_cents), 0),
      3900,
    );
    assert.equal((await read("/finance")).profit.composition_cost, 39);
    await send(`/appointments/${appointment.id}`, "PATCH", { status: "confirmado", reason: "Reabertura QA" });
    assert.equal(await balance(top), 10);
    assert.equal(await balance(horseshoe), 5);

    await create(`/jewelry/${finished.id}/composition/movements`, {
      ...assembly,
      quantity: 1,
      request_key: randomUUID(),
    });
    const order = await create("/sales-orders", {
      client_id: client.id,
      full_name: "Pessoa Cliente QA",
      whatsapp: "11999874121",
      status: "concluida",
      payment_method: "Pix",
      items: [
        {
          item_name: "Ferradura com Dois Pontos QA",
          product_id: finished.id,
          product_variant_id: exact(finished),
          quantity: 1,
          unit_price: 80,
        },
      ],
    });
    assert.equal(await balance(finished), 0);
    await create(`/sales-orders/${order.id}/returns`, {
      reason: "Devolução QA",
      financial_action: "client_credit",
      items: [{ sales_order_item_id: order.items[0].id, quantity: 1, condition: "sellable", return_to_stock: true }],
    });
    assert.equal(await balance(finished), 1);
    assert.equal((await read("/finance")).profit.composition_cost, 0);
    const attempts = await Promise.all(
      [1, 2].map(() =>
        api(operations, {
          method: "POST",
          body: { ...assembly, quantity: 3, request_key: randomUUID() },
        }),
      ),
    );
    assert.deepEqual(attempts.map((attempt) => attempt.status).sort(), [201, 409]);
    assert.equal(await balance(finished), 4);
    assert.equal(await balance(top), 2);

    const manualPurchase = await create("/purchases", {
      ...purchaseBody,
      status: "confirmed",
      idempotency_key: randomUUID(),
      freight_value: 1.01,
      discount_value: 0.5,
      items: [
        {
          ...purchaseBody.items[0],
          unit_cost: 15,
          quantity: 1,
          batch_code: "RATEIO-QA",
          composition_weights: { [`${stem.id}:${exact(stem)}`]: 1, [`${top.id}:${exact(top)}`]: 2 },
        },
      ],
    });
    assert.equal(manualPurchase.total_value, 15.51);
    assert.equal(manualPurchase.payables.length, 1);
    const manualCosts = await withTenantSchema(clinic.tenant.id, (db) =>
      db.all("SELECT composition_cost_cents FROM stock_movements WHERE purchase_order_id=? ORDER BY jewelry_id", [
        manualPurchase.id,
      ]),
    );
    assert.deepEqual(
      manualCosts.map((movement) => Number(movement.composition_cost_cents)),
      [517, 1034],
    );
    await send(`/jewelry/${top.id}`, "PATCH", { track_lots: true });
    await send(
      `/jewelry/${top.id}/lots`,
      "POST",
      {
        batch_code: "VARIAÇÃO-ERRADA",
        quantity: 1,
        product_variant_id: exact(stem),
        increase_stock: true,
      },
      409,
    );
    const lot = await create(`/jewelry/${top.id}/lots`, {
      batch_code: "ENTRADA-MANUAL",
      quantity: 1,
      product_variant_id: exact(top),
      increase_stock: true,
      unit_cost: 9,
    });
    assert.equal(lot.product_variant_id, exact(top));
    assert.equal(await balance(top), 4);

    assert.ok(
      (await read(`/jewelry/${top.id}/composition/history`)).some((movement) => movement.supplier === supplier.name),
    );
    const redacted = await send(
      "/users",
      "POST",
      {
        name: "Piercer de conferência",
        email: `piercer@${clinic.slug}.test`,
        password: "SenhaForte123",
        role: "piercer",
      },
      201,
    );
    assert.ok(redacted.id);
    const piercer = await loginTenant(clinic.slug, `piercer@${clinic.slug}.test`, "SenhaForte123");
    const visible = await req("/inventory/compositions", { token: piercer.token });
    assert.equal(visible.status, 200);
    assert.equal(visible.json[0].cost_value, undefined);
    assert.equal((await req(operations, { tenant: clinic.slug, method: "POST", body: assembly })).status, 401);
  } finally {
    await deprovisionTenant(clinic.tenant.id);
    await deprovisionTenant(other.tenant.id);
  }
});
