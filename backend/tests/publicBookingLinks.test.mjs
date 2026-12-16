import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { createTenant, loginTenant, req } from "./helpers.mjs";
import { withTenantSchema } from "../src/db/tenantSession.js";
import { deprovisionTenant } from "../src/services/tenants.js";
import { localDate, localTimestamp } from "../src/services/utils.js";
import { availableBookingSlots } from "../src/services/appointments.js";
import { bookingMinimumStart } from "../src/services/publicBookingAccess.js";

test("24 horas em Brasília, incluindo o milissegundo da virada e a regra maior do serviço", async () => {
  const now = new Date("2026-08-03T17:00:00Z");
  assert.equal(bookingMinimumStart(now), "2026-08-04 14:00:00");
  assert.equal(bookingMinimumStart(new Date(now.getTime() + 1)), "2026-08-04 14:00:01");
  assert.equal(bookingMinimumStart(now, 2880), "2026-08-05 14:00:00");
  const context = {
    availability: [{ weekday: 2, start_time: "13:30", end_time: "15:30", duration_minutes: 30 }],
    appointments: [],
    blocks: [],
    publicAvailability: { restricted: false, windows: [] },
  };
  const options = {
    service: { id: 1, duration_minutes: 30 },
    professionalId: 1,
    date: "2026-08-04",
    calendarContext: context,
  };
  const slots = await availableBookingSlots({}, { ...options, now, publicBooking: true });
  assert.deepEqual(
    slots.map((slot) => slot.time),
    ["14:00", "14:30", "15:00"],
  );
  assert.deepEqual(
    (await availableBookingSlots({}, { ...options, now: new Date(now.getTime() + 1), publicBooking: true })).map(
      (slot) => slot.time,
    ),
    ["14:30", "15:00"],
  );
  assert.equal((await availableBookingSlots({}, { ...options, now }))[0].time, "13:30");
});

test("convite individual vence em 24 horas, é de uso único e aguarda confirmação da equipe", async () => {
  const clinic = await createTenant("qa-link-whatsapp");
  const other = await createTenant("qa-link-isolado");
  try {
    const { token } = await loginTenant(clinic.slug, clinic.adminEmail, clinic.adminPassword);
    const adminApi = (path, options = {}) => req(path, { token, tenant: clinic.slug, ...options });
    const publicApi = (path, bookingToken, options = {}) =>
      req(path, {
        tenant: clinic.slug,
        ...options,
        headers: bookingToken === undefined ? undefined : { "X-Booking-Link": bookingToken },
      });
    const create = async (path, body) => {
      const result = await adminApi(path, { method: "POST", body });
      assert.equal(result.status, 201, JSON.stringify(result.json));
      return result.json;
    };
    const service = await create("/services", {
      name: "Perfuração link QA",
      duration_minutes: 30,
      active_online_booking: true,
      price: 80,
      deposit_value: 0,
    });
    const artist = await create("/professionals", {
      name: "Eduarda QA",
      whatsapp: "11987654321",
      service_ids: [service.id],
    });
    const colleague = await create("/professionals", {
      name: "Erick QA",
      whatsapp: "71987654321",
      service_ids: [service.id],
    });
    const incomplete = await create("/professionals", { name: "Cadastro sem WhatsApp QA", service_ids: [service.id] });
    const artists = [artist, colleague];
    for (const member of artists)
      await create("/availability/generate-weekly", {
        professional_id: member.id,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        start_time: "09:00",
        end_time: "18:00",
      });
    const config = await publicApi("/booking/config");
    assert.equal(config.json.rules.minimum_advance_minutes, 1440);
    assert.deepEqual(
      config.json.professionals.map((person) => person.id),
      [artist.id, colleague.id],
    );
    assert.ok(config.json.professionals.every((person) => !("whatsapp" in person) && !("phone" in person)));
    assert.equal((await publicApi("/booking/links", undefined, { method: "POST" })).status, 401);

    const invitation = await create("/booking/links");
    const expired = await create("/booking/links");
    assert.notEqual(invitation.token, expired.token);
    assert.equal(new Date(invitation.expires_at) - new Date(invitation.created_at), 86_400_000);
    const migrated = await withTenantSchema(clinic.tenant.id, (db) =>
      db.get("SELECT token_hash, used_at FROM public_booking_links WHERE id=?", [invitation.id]),
    );
    assert.equal(migrated.token_hash, createHash("sha256").update(invitation.token).digest("hex"));
    assert.equal(migrated.used_at, null);
    await withTenantSchema(clinic.tenant.id, (db) =>
      db.run(
        "UPDATE public_booking_links SET created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' WHERE id=?",
        [expired.id],
      ),
    );
    const invalid = await publicApi("/booking/config", "not-a-token");
    assert.equal(invalid.status, 404);
    const dead = await publicApi("/booking/config", expired.token);
    assert.equal(dead.status, 410);
    assert.match(dead.json.renewal_whatsapp_url, /^https:\/\/wa.me\//);
    assert.equal((await publicApi("/booking/config", invitation.token, { tenant: other.slug })).status, 404);

    const date = localDate(new Date(Date.now() + 4 * 86_400_000));
    const query = `service_id=${service.id}&professional_id=${artist.id}`;
    assert.equal((await publicApi(`/booking/slots?${query}&date=${date}`, expired.token)).status, 410);
    assert.equal((await publicApi(`/booking/dates?${query}&month=${date.slice(0, 7)}`, expired.token)).status, 410);
    const slots = await publicApi(`/booking/slots?${query}&date=${date}`, invitation.token);
    assert.ok(slots.json.slots.length);
    const body = {
      service_id: service.id,
      professional_id: artist.id,
      appointment_date: date,
      appointment_time: slots.json.slots[0].time,
      full_name: "Pessoa Cliente Pública",
      whatsapp: "11999470001",
      idempotency_key: randomUUID(),
    };
    assert.equal((await publicApi("/booking/requests", expired.token, { method: "POST", body })).status, 410);
    const lessThanDay = localTimestamp(new Date(Date.now() + 2 * 3_600_000));
    const early = await publicApi("/booking/requests", invitation.token, {
      method: "POST",
      body: {
        ...body,
        appointment_date: lessThanDay.slice(0, 10),
        appointment_time: lessThanDay.slice(11, 16),
      },
    });
    assert.equal(early.status, 409);
    assert.match(early.json.error, /24 horas/);
    assert.equal(
      (
        await publicApi("/booking/requests", undefined, {
          method: "POST",
          body: { ...body, professional_id: incomplete.id },
        })
      ).status,
      409,
    );

    const [one, two] = await Promise.all(
      [0, 1].map(() => publicApi("/booking/requests", invitation.token, { method: "POST", body })),
    );
    assert.deepEqual([one.status, two.status].sort(), [200, 201], JSON.stringify([one.json, two.json]));
    assert.equal(one.json.id, two.json.id);
    assert.equal(one.json.status, "awaiting_whatsapp_confirmation");
    assert.equal(one.json.client_id, undefined);
    assert.match(one.json.professional_whatsapp_url, /^https:\/\/wa.me\/5511987654321\?/);
    assert.match(decodeURIComponent(two.json.professional_whatsapp_url), new RegExp(`Agendamento: #${one.json.id}`));
    const retryAnotherTime = await publicApi("/booking/requests", invitation.token, {
      method: "POST",
      body: {
        ...body,
        appointment_time: "11:00",
        idempotency_key: randomUUID(),
      },
    });
    assert.equal(retryAnotherTime.status, 409);
    assert.equal(retryAnotherTime.json.code, "booking_link_used");
    assert.equal((await publicApi("/booking/config", invitation.token)).status, 409);
    const secondPerson = await publicApi("/booking/requests", undefined, {
      method: "POST",
      body: {
        ...body,
        full_name: "Outra Pessoa Cliente",
        whatsapp: "71999470002",
        appointment_time: slots.json.slots.at(-1).time,
        professional_id: colleague.id,
      },
    });
    assert.equal(secondPerson.status, 201, JSON.stringify(secondPerson.json));
    assert.match(secondPerson.json.professional_whatsapp_url, /^https:\/\/wa.me\/5571987654321\?/);

    const email = `piercer@${clinic.slug}.test`;
    const password = "SenhaForte123";
    await create("/users", { name: "Eduarda QA", email, password, role: "piercer", professional_id: artist.id });
    const staff = await loginTenant(clinic.slug, email, password);
    const staffApi = (path, options = {}) => req(path, { token: staff.token, tenant: clinic.slug, ...options });
    assert.equal((await staffApi(`/appointments?id=${one.json.id}`)).json[0].id, one.json.id);
    assert.equal((await staffApi(`/appointments/${secondPerson.json.id}`, {
      method: "PATCH",
      body: { status: "confirmado" },
    })).status, 403);
    const confirm = () => staffApi(`/appointments/${one.json.id}`, {
      method: "PATCH",
      body: { status: "confirmado" },
    });
    await withTenantSchema(clinic.tenant.id, (db) => db.run(
      "UPDATE professional_availability SET is_active=0 WHERE professional_id=?", [artist.id],
    ));
    const outsideHours = await confirm();
    assert.equal(outsideHours.status, 409, JSON.stringify(outsideHours.json));
    assert.match(outsideHours.json.error, /disponibilidade/);
    await withTenantSchema(clinic.tenant.id, (db) => db.run(
      "UPDATE professional_availability SET is_active=1 WHERE professional_id=?", [artist.id],
    ));
    const confirmed = await confirm();
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    assert.equal(confirmed.json.status, "confirmado");
    const history = await adminApi(`/appointments/${one.json.id}/public-status-history`);
    assert.deepEqual(
      history.json.map((event) => [event.previous_status, event.next_status]),
      [
        ["awaiting_whatsapp_confirmation", "confirmado"],
        [null, "awaiting_whatsapp_confirmation"],
      ],
    );
    await withTenantSchema(clinic.tenant.id, async (db) => {
      const used = await db.get("SELECT used_at,appointment_id FROM public_booking_links WHERE id=?", [invitation.id]);
      assert.equal(used.appointment_id, one.json.id);
      assert.ok(used.used_at);
      await db.run(
        "UPDATE public_booking_links SET created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' WHERE id=?",
        [invitation.id],
      );
    });
    assert.equal((await publicApi("/booking/config", invitation.token)).status, 410);
    const active = await adminApi(`/appointments?id=${one.json.id}`);
    assert.equal(active.json[0].status, "confirmado");
  } finally {
    await deprovisionTenant(clinic.tenant.id);
    await deprovisionTenant(other.tenant.id);
  }
});
