import assert from "node:assert/strict";
import { test } from "node:test";
import { createTenant, deleteTenant, loginTenant, platformLogin, req } from "./helpers.mjs";
import { withTenantSchema } from "../src/db/tenantSession.js";
import { localDate, localTimestamp } from "../src/services/utils.js";

test("profissional preenche e finaliza retorno passado com antecedência de 60 minutos, preservando dinheiro, estoque e datas", async () => {
  const platformToken = await platformLogin();
  const clinic = await createTenant("qa-retorno-passado");
  try {
    const { token } = await loginTenant(clinic.slug, clinic.adminEmail, clinic.adminPassword);
    const api = (path, options = {}) => req(path, { token, tenant: clinic.slug, ...options });
    const service = await api("/services", {
      method: "POST",
      body: {
        name: "Retorno",
        category: "Piercing",
        duration_minutes: 30,
        price: 80,
        deposit_value: 20,
        minimum_advance_minutes: 60,
      },
    });
    assert.equal(service.status, 201, JSON.stringify(service.json));
    const professional = await api("/professionals", {
      method: "POST",
      body: { name: "Profissional do retorno", service_ids: [service.json.id] },
    });
    assert.equal(professional.status, 201, JSON.stringify(professional.json));
    const user = await api("/users", {
      method: "POST",
      body: {
        name: "Profissional",
        email: `piercer@${clinic.slug}.test`,
        password: "SenhaForte123",
        role: "piercer",
        professional_id: professional.json.id,
      },
    });
    assert.equal(user.status, 201, JSON.stringify(user.json));
    const piercer = await loginTenant(clinic.slug, `piercer@${clinic.slug}.test`, "SenhaForte123");
    const professionalApi = (path, options = {}) =>
      req(path, { token: piercer.token, tenant: clinic.slug, ...options });
    const product = await api("/jewelry", {
      method: "POST",
      body: { name: "Joia QA", category: "Argolas", quantity: 4, cost_value: 10, sale_value: 20, can_sell: true },
    });
    assert.equal(product.status, 201, JSON.stringify(product.json));
    const future = localDate(new Date(Date.now() + 7 * 86400000));
    const past = localDate(new Date(Date.now() - 2 * 86400000));
    const body = {
      full_name: "Cliente do retorno",
      whatsapp: "11999997777",
      professional_id: professional.json.id,
      service_id: service.json.id,
      procedure: "Retorno",
      piercing_region: "Lóbulo",
      appointment_date: future,
      appointment_time: "10:00",
      status: "confirmado",
      deposit_value: 20,
      deposit_status: "pago",
      deposit_payment_method: "Pix",
      appointment_items: [
        {
          service_id: service.json.id,
          procedure_price: 80,
          jewelry_id: product.json.id,
          jewelry_unit_price: 20,
          quantity: 1,
        },
      ],
    };
    const created = await api("/appointments", { method: "POST", body });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const id = created.json.id;
    const existing = await api("/appointments", { method: "POST", body: { ...body, appointment_time: "11:30" } });
    const whatsapp = await api("/appointments", { method: "POST", body: { ...body, appointment_time: "12:30" } });
    assert.equal(existing.status, 201, JSON.stringify(existing.json));
    assert.equal(whatsapp.status, 201, JSON.stringify(whatsapp.json));
    await withTenantSchema(clinic.tenant.id, (db) =>
      db.run("UPDATE appointments SET status='awaiting_whatsapp_confirmation' WHERE id=?", [whatsapp.json.id]),
    );
    // Simula a passagem do tempo depois de um retorno corretamente agendado.
    await withTenantSchema(clinic.tenant.id, (db) =>
      db.run("UPDATE appointments SET appointment_date=? WHERE id=?", [past, id]),
    );
    const opened = await professionalApi(`/appointments?id=${id}`);
    assert.equal(opened.status, 200);
    const appointment = opened.json[0];
    assert.equal(appointment.appointment_date, past);
    const operational = await professionalApi(`/appointments/${id}`, {
      method: "PATCH",
      body: { status: "em_atendimento", notes: "Conferência do retorno" },
    });
    assert.equal(operational.status, 200, JSON.stringify(operational.json));
    const items = appointment.items.map((item) => ({ ...item, region: "Lóbulo revisado" }));
    const patch = {
      appointment_date: past,
      appointment_time: "10:00:00",
      appointment_items: items,
      notes: "Retorno realizado; cicatrização conferida.",
    };
    const saved = await professionalApi(`/appointments/${id}`, { method: "PATCH", body: patch });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(Number(saved.json.total_value), 100);
    assert.equal(Number(saved.json.remaining_value), 80);
    const createAnother = () => api("/appointments", { method: "POST", body: { ...body, appointment_time: "14:00" } });
    const denied = await createAnother();
    assert.equal(denied.status, 409, JSON.stringify(denied.json));
    assert.match(denied.json.error, /pendentes/);
    assert.ok((await api("/appointments/pending-reviews")).json.some((row) => row.id === id && row.overdue));
    const override = { ...body, appointment_time: "15:00", schedule_override_reason: "Encaixe autorizado" };
    assert.equal((await professionalApi("/appointments", { method: "POST", body: override })).status, 409);
    const exception = await api("/appointments", { method: "POST", body: override });
    assert.equal(exception.status, 201, JSON.stringify(exception.json));
    const audit = await withTenantSchema(clinic.tenant.id, (db) =>
      db.get("SELECT * FROM audit_events WHERE action='schedule_override' AND entity_id=?", [
        String(exception.json.id),
      ]),
    );
    assert.equal(audit.actor_role, "admin");
    assert.ok(audit.created_at && audit.actor_user_id);
    assert.equal(audit.reason, override.schedule_override_reason);
    assert.deepEqual(audit.metadata.pending_ids, [id]);
    assert.equal((await createAnother()).status, 409);
    const move = { appointment_time: "13:30", reason: "Mudança de horário" };
    const blockedMove = await professionalApi(`/appointments/${existing.json.id}`, { method: "PATCH", body: move });
    assert.equal(blockedMove.status, 409, JSON.stringify(blockedMove.json));
    assert.match(blockedMove.json.error, /pendentes/);
    const blockedConfirmation = await api(`/appointments/${whatsapp.json.id}`, {
      method: "PATCH",
      body: { status: "confirmado" },
    });
    assert.equal(blockedConfirmation.status, 409, JSON.stringify(blockedConfirmation.json));
    assert.match(blockedConfirmation.json.error, /liberação administrativa/);
    const adminMove = await api(`/appointments/${existing.json.id}`, {
      method: "PATCH",
      body: { ...move, schedule_override_reason: "Mudança autorizada para este atendimento" },
    });
    assert.equal(adminMove.status, 200, JSON.stringify(adminMove.json));
    await withTenantSchema(clinic.tenant.id, async (db) => {
      const events = await db.all("SELECT reason,metadata FROM audit_events WHERE action='schedule_override' AND entity_id=?", [
        String(existing.json.id),
      ]);
      assert.deepEqual(events.map((row) => row.metadata.pending_ids), [[id]]);
      assert.equal(events[0].reason, "Mudança autorizada para este atendimento");
      const pending = await db.get("SELECT status FROM appointments WHERE id=?", [whatsapp.json.id]);
      assert.equal(pending.status, "awaiting_whatsapp_confirmation");
    });
    const other = await api("/professionals", {
      method: "POST",
      body: { name: "Outra profissional", service_ids: [service.json.id] },
    });
    const otherBody = { ...body, professional_id: other.json.id, appointment_time: "16:00" };
    const actorBypass = await professionalApi("/appointments", {
      method: "POST",
      body: { ...otherBody, schedule_override_reason: "Acesso indevido" },
    });
    assert.equal(actorBypass.status, 409);
    assert.match(actorBypass.json.error, /pendentes/);
    const allowed = await api("/appointments", { method: "POST", body: otherBody });
    assert.equal(allowed.status, 201, JSON.stringify(allowed.json));
    await withTenantSchema(clinic.tenant.id, (db) =>
      db.run("UPDATE appointments SET status='em_atendimento', appointment_date=?, appointment_time=? WHERE id=?", [
        localDate(),
        localTimestamp().slice(11, 16),
        allowed.json.id,
      ]),
    );
    assert.equal(
      (await api("/appointments", { method: "POST", body: { ...otherBody, appointment_time: "17:00" } })).status,
      201,
    );
    const reset = await professionalApi(`/appointments/${id}`, {
      method: "PATCH",
      body: { status: "confirmado", started_at: null },
    });
    assert.equal(reset.status, 409);
    const complete = await professionalApi(`/appointments/${id}/complete`, {
      method: "POST",
      body: {
        clinical_notes: "Cicatrização adequada.",
        aftercare_notes: "Manter os cuidados orientados.",
        payments: [{ amount: 80, method: "Pix", status: "pago" }],
      },
    });
    assert.equal(complete.status, 200, JSON.stringify(complete.json));
    assert.equal(complete.json.status, "atendido");
    assert.equal((await createAnother()).status, 201);
    const piercing = await api("/services", {
      method: "POST",
      body: { name: "Hélix", category: "Piercing", duration_minutes: 30, price: 80 },
    });
    const mixed = await api("/appointments", {
      method: "POST",
      body: {
        ...body,
        appointment_time: "18:00",
        appointment_items: [
          { service_id: service.json.id, procedure_price: 80 },
          { service_id: piercing.json.id, procedure_price: 80 },
        ],
      },
    });
    assert.equal(mixed.status, 201, JSON.stringify(mixed.json));
    const target = "/appointments/" + mixed.json.id;
    const missing = await api(target + "/complete", {
      method: "POST",
      body: { indicator_confirmed: true, payments: [] },
    });
    assert.match(missing.json.error, /indicadores químico e biológico/);
    const unrelated = await api(target + "/chemical-indicators", {
      method: "POST",
      body: { appointment_item_id: mixed.json.items[0].id, identification: "Indicador anterior do retorno", result: "reprovado" },
    });
    assert.equal(unrelated.status, 201, JSON.stringify(unrelated.json));
    assert.deepEqual(unrelated.json.review_indicator_ids, []);
    const unlinked = await api(target + "/chemical-indicators", {
      method: "POST",
      body: { procedure_name: "Outro procedimento", indicator_kind: "biological", identification: "Registro avulso", result: "aprovado" },
    });
    assert.equal(unlinked.status, 201, JSON.stringify(unlinked.json));
    assert.equal(unlinked.json.indicator.appointment_item_id, null);
    const indicator = await api(target + "/chemical-indicators", {
      method: "POST",
      body: { appointment_item_id: mixed.json.items[1].id, identification: "Ciclo QA", result: "aprovado" },
    });
    assert.equal(indicator.status, 201, JSON.stringify(indicator.json));
    assert.deepEqual(indicator.json.review_indicator_ids, []);
    const onlyChemical = await api(target + "/complete", {
      method: "POST",
      body: { indicator_confirmed: true, payments: [] },
    });
    assert.equal(onlyChemical.status, 400, JSON.stringify(onlyChemical.json));
    assert.match(onlyChemical.json.error, /indicadores químico e biológico/);
    const biological = await api(target + "/chemical-indicators", {
      method: "POST",
      body: { appointment_item_id: mixed.json.items[1].id, indicator_kind: "biological", identification: "Biológico QA", result: "aprovado" },
    });
    assert.equal(biological.status, 201, JSON.stringify(biological.json));
    const indicatorIds = [indicator.json.indicator.id, biological.json.indicator.id];
    assert.deepEqual(biological.json.review_indicator_ids, indicatorIds);
    const bypass = await api(target, { method: "PATCH", body: { status: "atendido" } });
    assert.match(bypass.json.error, /indicadores químico e biológico/);
    const done = await api(target + "/complete", { method: "POST", body: { indicator_confirmed: true, payments: [] } });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    const review = await withTenantSchema(clinic.tenant.id, (db) =>
      db.get("SELECT actor_user_id,created_at,metadata FROM audit_events WHERE action='chemical_indicator_review' AND entity_id=?", [
        String(mixed.json.id),
      ]),
    );
    assert.ok(review.actor_user_id && review.created_at);
    assert.equal(review.metadata.professional_id, professional.json.id);
    assert.deepEqual(review.metadata.indicators, indicatorIds);
    assert.equal(complete.json.appointment_date, past);
    assert.equal(String(complete.json.appointment_time).slice(0, 5), "10:00");
    assert.equal(Number(complete.json.remaining_value), 0);
    await withTenantSchema(clinic.tenant.id, async (db) => {
      const execution = await db.get("SELECT * FROM service_executions WHERE appointment_id=?", [id]);
      assert.equal(execution.clinical_notes, "Cicatrização adequada.");
      assert.equal(execution.snapshot.appointment_date, past);
      assert.equal(localDate(new Date(execution.completed_at)), localDate());
      const movements = await db.all("SELECT * FROM stock_movements WHERE appointment_id=?", [id]);
      assert.equal(movements.length, 1);
      assert.equal(movements[0].appointment_professional_id, professional.json.id);
      assert.equal(movements[0].appointment_client_id, appointment.client_id);
      const stock = await db.get("SELECT quantity FROM jewelry_inventory WHERE id=?", [product.json.id]);
      assert.equal(Number(stock.quantity), 3);
      const paid = await db.get(
        "SELECT SUM(amount) AS total FROM payments WHERE appointment_id=? AND status IN ('pago','confirmado')",
        [id],
      );
      assert.equal(Number(paid.total), 100);
      const history = await db.get(
        "SELECT COUNT(*) AS total FROM appointment_reschedule_history WHERE appointment_id=?",
        [id],
      );
      assert.equal(Number(history.total), 0, "reenviar o horário original não gera reagendamento");
    });
    const blockedCreate = await api("/appointments", {
      method: "POST",
      body: { ...body, appointment_date: past, appointment_time: "12:00" },
    });
    assert.equal(blockedCreate.status, 400);
    assert.match(blockedCreate.json.error, /antecedência mínima de 60 minutos/);
    const nearFuture = localTimestamp(new Date(Date.now() + 30 * 60000));
    const tooSoon = await api("/appointments", {
      method: "POST",
      body: { ...body, appointment_date: nearFuture.slice(0, 10), appointment_time: nearFuture.slice(11, 16) },
    });
    assert.equal(tooSoon.status, 400, JSON.stringify(tooSoon.json));
    assert.match(tooSoon.json.error, /antecedência mínima de 60 minutos/);
    for (const withItems of [false, true]) {
      const reschedule = await api(`/appointments/${id}`, {
        method: "PATCH",
        body: {
          appointment_time: "11:00",
          reason: "Reagendamento de teste",
          ...(withItems ? { appointment_items: items } : {}),
        },
      });
      assert.equal(reschedule.status, 400, JSON.stringify(reschedule.json));
      assert.match(reschedule.json.error, /antecedência mínima de 60 minutos/);
    }
  } finally {
    await deleteTenant(platformToken, clinic.tenant.id, clinic.slug);
  }
});

test("baixa preserva reserva de terceiros e exige escolha entre SKUs distintos", async () => {
  const { deductJewelryStock } = await import("../src/services/appointments.js");
  for (const ambiguous of [false, true]) {
    const db = {
      get: async (sql) => {
        if (sql.includes("FROM appointments")) return { id: 1 };
        if (sql.includes("composition_kind")) return null;
        if (sql.includes("FROM jewelry_inventory")) return { id: 2, quantity: 1 };
        if (sql.includes("FROM inventory_reservations")) return { units: 1 };
        if (sql.includes("FROM jewelry_variants")) return null;
        assert.fail(sql);
      },
      all: async (sql) =>
        sql.includes("appointment_items") ? [{ jewelry_id: 2, quantity: 1 }] : ambiguous ? [{ id: 4 }, { id: 5 }] : [],
      run: async (sql) => assert.match(sql, /^UPDATE inventory_reservations/),
    };
    await assert.rejects(deductJewelryStock(db, 1), ambiguous ? /Escolha a variação/ : /Estoque reservado/);
  }
});
