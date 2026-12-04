import { availableBookingSlots, bookingCalendarContext, registerCompletionPayments } from "./appointments.js";
import { recordAudit } from "./audit.js";
import { firstClientError, normalizeClientData } from "./clientData.js";
import { FinancialRuleError, parseMoneyInputCents, recalculateAppointmentFinancials } from "./finance.js";
import { normalizeEntry } from "./financeLedger.js";
import { syncEntrySettlement } from "./financeSettlement.js";
import { recordPayableChange } from "./payablePayments.js";
import { parseTaxId } from "./taxId.js";
import { validBookingDate } from "./publicBookingAvailability.js";
import { ensureServiceExecution } from "./serviceExecutions.js";
import { addMinutesToTime, localDate, localTimestamp, timeToMinutes } from "./utils.js";

const BODY_LIMIT = 4000;
export const inactiveAppointments = "('cancelado','recusado','remarcado','nao_compareceu')";
export const validTime = (value) => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
export const positiveId = (value) =>
  /^\d+$/.test(String(value)) && Number(value) > 0 && Number(value) <= 2147483647 ? Number(value) : null;

export function boundedText(value, label, { required = false, limit = BODY_LIMIT } = {}) {
  const parsed = typeof value === "string" ? value.trim() : "";
  if ((required && !parsed) || parsed.length > limit) {
    throw new FinancialRuleError(`Informe ${label} com até ${limit} caracteres.`);
  }
  return parsed;
}

export function tattooPhone(value) {
  const { data, errors } = normalizeClientData({ full_name: "Cliente", whatsapp: value });
  if (errors.whatsapp) throw new FinancialRuleError(errors.whatsapp);
  return data.whatsapp;
}

function clientIdentity(body = {}) {
  const phone = body.phone ? tattooPhone(body.phone) : "";
  const cpf = body.cpf ? parseTaxId(body.cpf) : null;
  if (cpf && (!cpf.ok || cpf.type !== "CPF")) throw new FinancialRuleError("Informe um CPF válido.");
  if (!phone && !cpf?.ok) throw new FinancialRuleError("Informe o CPF ou telefone do cliente.");
  return { phone, cpf: cpf?.ok ? cpf.value : "" };
}

export async function lookupTattooClient(db, body) {
  const { phone, cpf } = clientIdentity(body);
  if (cpf) {
    const byCpf = await db.get(
      `SELECT id, full_name, phone, whatsapp FROM clients
       WHERE deleted_at IS NULL AND anonymized_at IS NULL
       AND (regexp_replace(COALESCE(cpf,''),'[^0-9]','','g')=?
         OR regexp_replace(COALESCE(tax_id,''),'[^0-9]','','g')=?) ORDER BY id LIMIT 1`,
      [cpf, cpf],
    );
    if (byCpf) return byCpf;
  }
  if (!phone) return null;
  const international = `55${phone}`;
  const matched = await db.get(
    `SELECT id, full_name, whatsapp, phone, cpf, tax_id FROM clients
      WHERE deleted_at IS NULL AND anonymized_at IS NULL
        AND (regexp_replace(whatsapp, '[^0-9]', '', 'g') IN (?, ?)
          OR regexp_replace(phone, '[^0-9]', '', 'g') IN (?, ?))
      ORDER BY id LIMIT 1`,
    [phone, international, phone, international],
  );
  if (!matched) return null;
  const document = parseTaxId(matched.cpf || matched.tax_id);
  if (cpf && document.ok && document.value !== cpf)
    throw new FinancialRuleError("O telefone informado pertence a um cadastro com outro CPF.", 409);
  return { id: matched.id, full_name: matched.full_name, whatsapp: matched.whatsapp, phone: matched.phone };
}

export async function linkTattooClient(db, professionalId, body, req) {
  const { phone, cpf } = clientIdentity(body);
  return db.transaction(async (tx) => {
    if (phone) await tx.get("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`booking-client:${req.tenant.id}:${phone}`]);
    if (cpf) await tx.get("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`tattoo-cpf:${req.tenant.id}:${cpf}`]);
    let client = await lookupTattooClient(tx, body);
    if (!client) {
      const name = boundedText(body.full_name, "o nome", { required: true, limit: 180 });
      const { data, errors } = normalizeClientData({
        full_name: name,
        whatsapp: phone,
        phone,
        cpf,
        email: body.email,
        birth_date: body.birth_date,
      });
      if (!phone) delete errors.whatsapp;
      if (Object.keys(errors).length) throw new FinancialRuleError(firstClientError(errors));
      client = await tx.get(
        `INSERT INTO clients (full_name, whatsapp, phone, email, birth_date, cpf, tax_id)
          VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, full_name, whatsapp`,
        [data.full_name, phone, data.phone, data.email, data.birth_date, cpf, cpf],
      );
    }
    const linked = await tx.run(
      `INSERT INTO tattoo_clients (professional_id, client_id, notes) VALUES (?, ?, ?)
        ON CONFLICT (professional_id, client_id) DO NOTHING`,
      [professionalId, client.id, boundedText(body.notes, "as observações")],
    );
    if (linked.changes)
      await recordAudit(tx, {
        req,
        module: "tattoo",
        action: "link_client",
        entityType: "client",
        entityId: client.id,
        metadata: { professional_id: professionalId },
      });
    return client;
  });
}

export async function tattooAppointment(db, id, professionalId, forUpdate = false) {
  const appointment =
    positiveId(id) &&
    (await db.get(
      `SELECT a.*, c.deleted_at AS client_deleted_at
      FROM appointments a JOIN clients c ON c.id = a.client_id
      WHERE a.id = ? AND a.professional_id = ? AND a.tattoo_project_id IS NOT NULL
      ${forUpdate ? "FOR UPDATE OF a" : ""}`,
      [id, professionalId],
    ));
  if (!appointment) throw new FinancialRuleError("Sessão não encontrada.", 404);
  if (appointment.client_deleted_at) throw new FinancialRuleError("O cadastro do cliente está indisponível.", 409);
  return appointment;
}

export function sessionInput(body, current = {}) {
  const date = body.appointment_date ?? current.appointment_date;
  const time = body.appointment_time ?? current.appointment_time;
  const duration = Number(body.duration_minutes ?? current.duration_minutes);
  if (
    !validBookingDate(date) ||
    !validTime(time) ||
    !Number.isInteger(duration) ||
    duration < 5 ||
    timeToMinutes(time) + duration >= 1440
  ) {
    throw new FinancialRuleError("Informe uma data, um horário e uma duração válida dentro do mesmo dia.");
  }
  const amount = parseMoneyInputCents(body.total_value ?? current.total_value, "O valor combinado");
  if (amount === null) throw new FinancialRuleError("Informe o valor combinado.");
  return {
    date,
    time,
    duration,
    endTime: addMinutesToTime(time, duration),
    amount: amount / 100,
    type: boundedText(body.procedure ?? current.procedure, "o tipo de serviço", { required: true, limit: 120 }),
    description: boundedText(body.description ?? current.description, "a descrição", { required: true }),
    region: boundedText(body.piercing_region ?? current.piercing_region, "a região do corpo", { limit: 120 }),
    notes: boundedText(body.notes ?? current.notes, "as observações"),
  };
}

export async function checkTattooTime(db, professionalId, date, start, end, excludeId = null, checkBlocks = true) {
  const appointment = await db.get(
    `SELECT id FROM appointments WHERE professional_id = ? AND appointment_date = ?
      AND status NOT IN ${inactiveAppointments} AND id <> ?
      AND appointment_time::time < CAST(? AS time)
      AND COALESCE(NULLIF(end_time, '')::time, appointment_time::time + make_interval(mins => COALESCE(duration_minutes, 40))) > CAST(? AS time)
      LIMIT 1`,
    [professionalId, date, excludeId || 0, end, start],
  );
  const block =
    checkBlocks &&
    (await db.get(
      `SELECT id FROM schedule_blocks WHERE professional_id = ? AND block_type <> 'special_hours'
      AND (start_datetime::timestamp < CAST(? AS timestamp) AND end_datetime::timestamp > CAST(? AS timestamp)
        OR is_full_day = 1 AND start_datetime::date <= CAST(? AS date) AND end_datetime::date >= CAST(? AS date)) LIMIT 1`,
      [professionalId, `${date} ${end}`, `${date} ${start}`, date, date],
    ));
  if (appointment || block) throw new FinancialRuleError("O horário coincide com um atendimento ou bloqueio.", 409);
}

export async function nextTattooSlots(db, professionalId, duration = 60) {
  const now = new Date();
  const dates = Array.from({ length: 14 }, (_, index) => localDate(new Date(now.getTime() + index * 86400000)));
  const context = await bookingCalendarContext(db, { professionalId, from: dates[0], to: dates.at(-1) });
  context.publicAvailability = { restricted: false, windows: [] };
  const slots = [];
  for (const date of dates) {
    const available = await availableBookingSlots(db, {
      professionalId,
      date,
      now,
      calendarContext: context,
      service: { id: null, duration_minutes: duration },
    });
    slots.push(...available.slice(0, 5 - slots.length).map((item) => ({ date, ...item })));
    if (slots.length === 5) break;
  }
  return slots;
}

export function paymentMethod(value) {
  return boundedText(value, "a forma de pagamento", { required: true, limit: 80 });
}

export async function registerTattooDeposit(tx, appointment, amount, method, req) {
  if (appointment.deposit_status === "pago") {
    if (Number(appointment.deposit_value) === amount && appointment.deposit_payment_method === method) return false;
    throw new FinancialRuleError("O sinal já foi registrado. Peça à administração para corrigir o recebimento.", 409);
  }
  if (amount > Number(appointment.remaining_value)) throw new FinancialRuleError("O sinal supera o saldo da sessão.");
  const paidAt = localTimestamp();
  await tx.run(
    `INSERT INTO payments (appointment_id, client_id, amount, payment_type, method, status, paid_at, created_by_user_id)
      VALUES (?, ?, ?, 'sinal', ?, 'pago', ?, ?)`,
    [appointment.id, appointment.client_id, amount, method, paidAt, req.user.id],
  );
  await tx.run(
    `UPDATE appointments SET deposit_value = ?, deposit_expected_value = ?, deposit_status = 'pago',
      deposit_payment_method = ?, deposit_paid_at = ? WHERE id = ?`,
    [amount, amount, method, paidAt, appointment.id],
  );
  await recalculateAppointmentFinancials(tx, appointment.id);
  return true;
}

export async function finishTattooSession(tx, appointment, body, req) {
  const paid = parseMoneyInputCents(body.amount, "O valor pago") || 0;
  if (paid > Math.round(Number(appointment.remaining_value) * 100))
    throw new FinancialRuleError("O pagamento supera o saldo da sessão.");
  const method = paid ? paymentMethod(body.method) : appointment.remaining_payment_method;
  const duration = Number(body.executed_minutes ?? appointment.duration_minutes);
  if (!Number.isInteger(duration) || duration < 1 || duration > 1440) {
    throw new FinancialRuleError("Informe o tempo de execução entre 1 e 1440 minutos.");
  }
  if (paid)
    await registerCompletionPayments(tx, appointment.id, [{ amount: paid / 100, method, status: "pago" }], req.user.id);
  await tx.run(
    "UPDATE appointments SET status = 'atendido', remaining_payment_method = ?, tattoo_executed_minutes = ?, updated_at = ? WHERE id = ?",
    [method, duration, localTimestamp(), appointment.id],
  );
  return ensureServiceExecution(tx, appointment.id, req.user, {
    clinical_notes: appointment.notes,
    firstDueDate: localDate(),
  });
}

export async function settleTattooReceivable(tx, { appointmentId, professionalId, amount, method, key, req }) {
  const entry = await tx.get(
    `SELECT f.* FROM financial_entries f JOIN service_executions se ON se.id = f.source_id
      JOIN appointments a ON a.id = se.appointment_id
      WHERE f.source_type = 'service_execution' AND f.entry_type = 'receivable'
        AND a.id = ? AND a.professional_id = ? AND a.tattoo_project_id IS NOT NULL AND a.status = 'atendido'
        AND f.status NOT IN ('canceled','refunded') AND COALESCE(f.lifecycle_status, 'active') = 'active'
      ORDER BY f.installment_number LIMIT 1 FOR UPDATE OF f`,
    [appointmentId, professionalId],
  );
  if (!entry) throw new FinancialRuleError("Recebível não encontrado.", 404);
  const repeated = await tx.get(
    "SELECT amount, payment_method FROM financial_entry_payments WHERE entry_id = ? AND idempotency_key = ?",
    [entry.id, key],
  );
  if (repeated) {
    if (Number(repeated.amount) !== amount || repeated.payment_method !== method) {
      throw new FinancialRuleError("Esta operação já foi usada para outro pagamento.", 409);
    }
    return;
  }
  const paidCents = Math.round(Number(entry.paid_amount) * 100) + Math.round(amount * 100);
  if (paidCents > Math.round(Number(entry.amount) * 100))
    throw new FinancialRuleError("O pagamento supera o saldo do recebível.");
  const updated = {
    ...entry,
    ...normalizeEntry({ paid_amount: paidCents / 100, paid_at: localDate(), payment_method: method }, entry),
  };
  await tx.run(
    "UPDATE financial_entries SET paid_amount=?, paid_at=?, payment_method=?, status=?, updated_at=now() WHERE id=?",
    [updated.paid_amount, updated.paid_at, updated.payment_method, updated.status, entry.id],
  );
  const card = await syncEntrySettlement(tx, entry, updated, req.user.id);
  await recordPayableChange(tx, entry, updated, req.user.id, { key, card });
  await tx.run(
    "INSERT INTO financial_entry_audit (entry_id, user_id, action, before_data, after_data) VALUES (?, ?, 'payment', ?, ?)",
    [entry.id, req.user.id, JSON.stringify(entry), JSON.stringify(updated)],
  );
}
