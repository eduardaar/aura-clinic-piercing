import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { withTenantSchema } from "../src/db/tenantSession.js";
import { localDate } from "../src/services/utils.js";
import { deprovisionTenant } from "../src/services/tenants.js";
import { createTenant, loginTenant, req } from "./helpers.mjs";

test("promoção do catálogo usa os preços do banco, protege o total, registra os usos e vale no agendamento com joia", async () => {
  const clinic = await createTenant("qa-promo-preco");
  try {
    const { token } = await loginTenant(clinic.slug, clinic.adminEmail, clinic.adminPassword);
    const api = (path, options = {}) => req(path, { token, tenant: clinic.slug, ...options });
    const publicApi = (path, options = {}) => req(path, { tenant: clinic.slug, ...options });
    const send = async (path, method, body, status = 201) => {
      const response = await api(path, { method, body });
      assert.equal(response.status, status, JSON.stringify(response.json));
      return response.json;
    };
    await send("/subscription", "PATCH", { plan_code: "studio" }, 200);
    const product = await send("/jewelry", "POST", {
      name: "Argola com variações QA", category: "Argolas", sale_value: 100,
      can_sell: true, can_publish: true, can_use_in_service: true, is_catalog_active: true,
      is_published: true, virtual_store_active: true, variants: [
        { variation_name: "Dourada", color: "Dourado", quantity: 20, sale_value: 100, price_manually_overridden: 1 },
        { variation_name: "Prateada", color: "Prata", quantity: 20, sale_value: 100, price_manually_overridden: 1 },
      ],
    });
    const gold = product.variants.find((row) => row.color === "Dourado");
    const silver = product.variants.find((row) => row.color === "Prata");
    const item = { product_id: product.id, product_variant_id: gold.id, quantity: 1, unit_price: 0.01, color: "Prata" };
    const quote = async (...items) => {
      const response = await publicApi("/catalog/price-quote", { method: "POST", body: { items } });
      assert.equal(response.status, 200, JSON.stringify(response.json));
      return response.json;
    };
    const shop = async (body = {}) => publicApi("/sales-orders/public", { method: "POST", body: {
      full_name: "Pessoa QA", whatsapp: "11998990000", accepted_policies: true, payment_method: "Pix",
      idempotency_key: randomUUID(), items: [item], ...body,
    } });
    const offer = await send("/promotions", "POST", {
      name: "Oferta QA", discount_type: "percent", discount_value: 20, status: "paused",
      product_ids: String(product.id), variation_ids: String(gold.id), colors: "Dourado", visible_in_catalog: 1,
    });
    assert.equal((await quote(item)).final_amount, 100);
    const future = localDate(new Date(Date.now() + 3 * 86_400_000));
    await send(`/promotions/${offer.id}`, "PATCH", { status: "active", start_date: future }, 200);
    const scheduled = (await api("/promotions")).json.find((row) => row.id === offer.id);
    assert.equal(scheduled.effective_status, "scheduled");
    assert.equal((await quote(item)).final_amount, 100);
    await send(`/promotions/${offer.id}`, "PATCH", { start_date: "" }, 200);
    const catalog = await publicApi("/catalog");
    const card = catalog.json.items.find((row) => row.id === product.id);
    assert.equal(card.promotional_price, 80);
    assert.equal(card.price_variant_id, gold.id);
    assert.equal(card.variants.find((row) => row.id === gold.id).promotional_price, 80);
    assert.equal(card.variants.find((row) => row.id === silver.id).promotional_price, null);
    const mixed = await quote(item, { ...item, product_variant_id: silver.id });
    assert.equal(mixed.final_amount, 180);
    assert.deepEqual(mixed.itemDiscountCents, [2000, 0]);

    const coupon = await send("/coupons", "POST", { code: "QAMELHOR30", internal_name: "Cupom QA", discount_type: "percent", discount_value: 30 });
    const best = await publicApi("/catalog/price-quote", { method: "POST", body: { items: [item], coupon_code: coupon.code } });
    assert.equal(best.json.final_amount, 70);
    assert.equal(best.json.promotion_discount, 0);

    const sale = await shop({ expected_total_cents: 8000 });
    assert.equal(sale.status, 201, JSON.stringify(sale.json));
    assert.equal(sale.json.total_value, 80);
    assert.equal(sale.json.items[0].discount_value, 20);
    assert.equal(sale.json.payment_url, null);

    const service = await send("/services", "POST", { name: "Perfuração QA", active_online_booking: true, price: 50, duration_minutes: 30 });
    const professional = await send("/professionals", "POST", { name: "Profissional QA", whatsapp: "11998990002", service_ids: [service.id] });
    await send("/availability/generate-weekly", "POST", { professional_id: professional.id, weekdays: [0,1,2,3,4,5,6], start_time: "09:00", end_time: "18:00" });
    const slots = await publicApi(`/booking/slots?professional_id=${professional.id}&service_id=${service.id}&date=${future}`);
    const bookingBody = { service_id: service.id, professional_id: professional.id, jewelry_id: product.id, jewelry_variant_id: gold.id,
      items: [{ item_type: "service", service_id: service.id, quantity: 1 }] };
    const bookingQuote = await publicApi("/booking/price-quote", { method: "POST", body: bookingBody });
    assert.equal(bookingQuote.json.final_amount, 130);
    const booking = await publicApi("/booking/requests", { method: "POST", body: {
      ...bookingBody, appointment_date: future, appointment_time: slots.json.slots[0].time,
      full_name: "Pessoa Agenda QA", whatsapp: "11998990003", expected_total_cents: 13000,
    } });
    assert.equal(booking.status, 201, JSON.stringify(booking.json));
    assert.equal(booking.json.total_value, 130);
    assert.ok(booking.json.items.some((row) => row.jewelry_variant_id === gold.id));

    const uses = await withTenantSchema(clinic.tenant.id, (db) => db.all(
      "SELECT sale_id,appointment_id,discount_amount FROM promotion_usages WHERE promotion_id=? ORDER BY id", [offer.id],
    ));
    assert.deepEqual(uses.map((row) => [row.sale_id, row.appointment_id, Number(row.discount_amount)]),
      [[sale.json.id, null, 20], [null, booking.json.id, 20]]);
    await send(`/promotions/${offer.id}`, "PATCH", { usage_limit: 2 }, 200);
    assert.equal((await quote(item)).final_amount, 100);
    assert.equal((await api("/promotions")).json.find((row) => row.id === offer.id).effective_status, "limit_reached");
    await send(`/promotions/${offer.id}`, "PATCH", { usage_limit: null, end_date: "2001-01-01" }, 200);
    const expired = (await api("/promotions")).json.find((row) => row.id === offer.id);
    assert.equal(expired.effective_status, "ended");
    const stale = await shop({ expected_total_cents: 8000 });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, "catalog_price_changed");
    assert.equal(stale.json.quote.final_amount, 100);
    const count = await withTenantSchema(clinic.tenant.id, (db) => db.get("SELECT COUNT(*) AS total FROM sales_orders"));
    assert.equal(Number(count.total), 1);
  } finally {
    await deprovisionTenant(clinic.tenant.id);
  }
});
