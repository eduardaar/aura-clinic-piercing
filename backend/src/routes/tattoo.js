import { assertCanSchedule,pendingReviews,auditScheduleOverride } from "../services/completionReview.js";

import { Router } from "express";
import { withDb } from "../middleware/withDb.js";
import { cancelAppointmentWithResolution } from "../services/appointmentCancellations.js";
import { recordAudit } from "../services/audit.js";
import { FinancialRuleError, parseMoneyInputCents, recalculateAppointmentFinancials } from "../services/finance.js";
import { requireWithinLimit } from "../services/planLimits.js";
import { validBookingDate } from "../services/publicBookingAvailability.js";
import { appointmentEndTime, inactiveAppointments, lockSharedSchedule, sharedScheduleEnabled } from "../services/scheduleOccupancy.js";
import { requireFeature } from "../services/subscriptions.js";
import {
  boundedText,
  checkTattooTime,
  finishTattooSession,
  linkTattooClient,
  lookupTattooClient,
  nextTattooSlots,
  paymentMethod,
  positiveId,
  registerTattooDeposit,
  sessionInput,
  settleTattooReceivable,
  tattooAppointment,
  validTime,
} from "../services/tattoo.js";
import {
  issueTattooLink, remoteTattooForm, returnTattooForm,
  listTattooAnamneses,
  newTattooAnamnesis,
  readTattooAnamnesis,
  saveTattooAnamnesis,
  tattooAnamnesisTemplate,
  writeTattooAnamnesisPdf,
} from "../services/tattooAnamnesis.js";
import { localDate, localMonth, localTimestamp } from "../services/utils.js";

const router = Router();
const root = "/api/tattoo";
const closed = new Set(["atendido", "cancelado", "nao_compareceu"]);
const sessionColumns = `a.id,
  (SELECT CASE WHEN v.signed_at IS NOT NULL THEN 'Assinada' WHEN v.remote_submission IS NOT NULL THEN 'Recebida' ELSE 'Rascunho' END
    FROM tattoo_anamnesis_versions v WHERE v.appointment_id=a.id AND v.professional_id=a.professional_id
    ORDER BY v.id DESC LIMIT 1) AS form_status, a.client_id, a.tattoo_project_id, a.procedure, a.description, a.piercing_region,
  (SELECT name FROM professionals WHERE id=a.professional_id) AS professional_name,(SELECT calendar_color FROM professionals WHERE id=a.professional_id) AS calendar_color, a.appointment_date, a.appointment_time, a.duration_minutes, a.tattoo_executed_minutes, a.end_time, a.total_value, a.deposit_value,
  a.deposit_status, a.remaining_value, a.notes, a.status, p.name AS project_name, c.full_name AS client_name`;
const sessionFrom = `appointments a JOIN tattoo_projects p ON p.id = a.tattoo_project_id
  JOIN clients c ON c.id = a.client_id`;

// Both the administrator and the tattoo artist use these handlers. Every request
// from an artist uses the professional linked to the authenticated account.
function tattooRoute(handler) {
  return withDb(
    async (req, res, db) => {
      if (req.user.role !== "tattoo" && req.user.role !== "admin")
        return res.status(403).json({ error: "Acesso não autorizado." });
      if (!(await requireFeature(req, res, "agenda"))) return;
      try {
        const professionalId = positiveId(
          req.user.role === "tattoo" ? req.user.professional_id : req.query.professional_id,
        );
        if (!professionalId) throw new FinancialRuleError("Selecione um profissional da categoria Tatuador.", 403);
        const professional = await db.get(
          "SELECT id, name, active FROM professionals WHERE id = ? AND professional_category = 'tattoo'",
          [professionalId],
        );
        if (!professional || (req.user.role === "tattoo" && !Number(professional.active))) {
          throw new FinancialRuleError(
            "O vínculo com um profissional ativo é necessário para acessar a área de tatuagem.",
            403,
          );
        }
        await handler(req, res, db, professional);
      } catch (error) {
        if (error instanceof FinancialRuleError) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    },
    { tattoo: true },
  );
}

function anamnesisRoute(handler) {
  return tattooRoute((req, res, db, professional) => {
    res.set("Cache-Control", "private, no-store");

    return handler(req, res, db, professional);
  });
}

function checkOpen(appointment) {
  if (closed.has(appointment.status)) throw new FinancialRuleError("Esta sessão já foi encerrada.", 409);
}

function dateRange(query, fallback, maximumDays) {
  const from = query.from ?? fallback;
  const to = query.to ?? from;
  if (
    !validBookingDate(from) ||
    !validBookingDate(to) ||
    from > to ||
    (Date.parse(to) - Date.parse(from)) / 86400000 > maximumDays
  ) {
    throw new FinancialRuleError("Selecione um período válido.");
  }
  return [from, to];
}

function auditSession(db, req, id, action, metadata = {}) {
  return recordAudit(db, { req, module: "tattoo", action, entityType: "appointment", entityId: id, metadata });
}

async function lockProfessional(tx, professionalId) {
  await tx.get("SELECT id FROM professionals WHERE id = ? FOR UPDATE", [professionalId]);
}

function listSessions(db, professionalId, from, to) {
  return db.all(
    `SELECT ${sessionColumns} FROM ${sessionFrom}
      WHERE a.professional_id = ? AND a.appointment_date BETWEEN ? AND ?
      ORDER BY a.appointment_date, a.appointment_time, a.id`,
    [professionalId, from, to],
  );
}

// A baixa agregada de um recebível tem os mesmos valores que seus eventos
// individuais. Usa-se só o evento, com a data e método daquela baixa.
const paymentHistory = `
  SELECT a.id AS appointment_id, a.client_id, a.procedure, c.full_name AS client_name,
    p.amount, p.paid_at, p.method, p.payment_type, 'payment:' || p.id AS receipt_id
  FROM payments p JOIN appointments a ON a.id = p.appointment_id JOIN clients c ON c.id = a.client_id
  WHERE a.professional_id = ? AND a.tattoo_project_id IS NOT NULL
    AND p.status IN ('pago','confirmado') AND p.financial_entry_id IS NULL
  UNION ALL
  SELECT a.id, a.client_id, a.procedure, c.full_name, pe.amount, pe.paid_at, pe.payment_method, 'recebimento', 'entry:' || pe.id
  FROM financial_entry_payments pe JOIN financial_entries f ON f.id = pe.entry_id
  JOIN service_executions se ON se.id = f.source_id JOIN appointments a ON a.id = se.appointment_id
  JOIN clients c ON c.id = a.client_id
  WHERE a.professional_id = ? AND a.tattoo_project_id IS NOT NULL
    AND f.source_type = 'service_execution' AND f.entry_type = 'receivable'
    AND COALESCE(f.lifecycle_status, 'active') = 'active'`;

router.get(
  `${root}/overview`,
  tattooRoute(async (_req, res, db, professional) => {
    const id = professional.id;
    const today = localDate();
    const now = localTimestamp();
    const month = localMonth();
    const upcoming = await db.all(
      `SELECT ${sessionColumns} FROM ${sessionFrom}
      WHERE a.professional_id = ? AND a.appointment_date || ' ' || a.appointment_time || ':00' >= ?
        AND a.status NOT IN ${inactiveAppointments} AND a.status <> 'atendido'
      ORDER BY a.appointment_date, a.appointment_time, a.id LIMIT 8`,
      [id, now],
    );
    const stats = await db.get(
      `SELECT
      (SELECT COUNT(*)::int FROM tattoo_clients tc JOIN clients c ON c.id=tc.client_id
        WHERE tc.professional_id = ? AND c.deleted_at IS NULL) AS clients,
      (SELECT COUNT(*)::int FROM service_executions se JOIN appointments a ON a.id=se.appointment_id
        WHERE se.professional_id = ? AND a.tattoo_project_id IS NOT NULL AND se.status = 'completed'
          AND to_char(se.completed_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = ?) AS completed,
      (SELECT COALESCE(SUM(a.remaining_value),0) FROM appointments a WHERE a.professional_id = ?
        AND a.tattoo_project_id IS NOT NULL AND a.status NOT IN ${inactiveAppointments}) AS outstanding,
      (SELECT COALESCE(SUM(r.amount),0) FROM (${paymentHistory}) r WHERE LEFT(r.paid_at,7) = ?) AS revenue`,
      [id, id, month, id, id, id, month],
    );
    res.json({
      professional,
      today: await listSessions(db, id, today, today),
      upcoming,
      stats,
      slots: await nextTattooSlots(db, id),
    });
  }),
);

router.get(
  `${root}/agenda`,
  tattooRoute(async (req, res, db, professional) => {
    const [from, to] = dateRange(req.query, localDate(), 45);
    const blocks = await db.all(
      `SELECT id, start_datetime, end_datetime, reason FROM schedule_blocks
      WHERE professional_id = ? AND LEFT(start_datetime,10) <= ? AND LEFT(end_datetime,10) >= ?
        AND block_type = 'block' ORDER BY start_datetime, id`,
      [professional.id, to, from],
    );
    const hours = await db.all(
      `SELECT weekday, is_active, start_time, end_time FROM professional_availability
      WHERE professional_id = ? ORDER BY weekday`,
      [professional.id],
    );
    const shared = await sharedScheduleEnabled(db);
    const sharedItems = shared ? await db.all(
      `SELECT a.id, a.appointment_date, a.appointment_time, a.end_time, a.duration_minutes,
        p.name AS professional_name,p.calendar_color
      FROM appointments a JOIN professionals p ON p.id = a.professional_id
      WHERE a.appointment_date BETWEEN ? AND ? AND a.status NOT IN ${inactiveAppointments}
        AND (a.professional_id <> ? OR a.tattoo_project_id IS NULL)
      ORDER BY a.appointment_date, a.appointment_time, a.id`,
      [from, to, professional.id],
    ) : [];
    res.set("Cache-Control", "private, no-store");
    res.json({
      pending: await db.all(`SELECT ${sessionColumns} FROM ${sessionFrom} WHERE a.professional_id=? AND a.status='em_atendimento' ORDER BY a.appointment_date`,[professional.id]),
      reviews: await pendingReviews(db,professional.id),
      items: await listSessions(db, professional.id, from, to),
      shared_items: sharedItems.map(item => ({
        ...item, end_time: appointmentEndTime(item),
      })),
      blocks,
      hours,
    });
  }),
);

router.put(
  `${root}/hours`,
  tattooRoute(async (req, res, db, professional) => {
    const { weekdays, start, end } = req.body || {};
    if (
      !Array.isArray(weekdays) ||
      weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
      !validTime(start) ||
      !validTime(end) ||
      start >= end
    ) {
      throw new FinancialRuleError("Informe os dias e uma faixa de horário válida.");
    }
    await db.transaction(async (tx) => {
      await lockProfessional(tx, professional.id);
      await tx.run("UPDATE professional_availability SET is_active=0 WHERE professional_id = ?", [professional.id]);
      for (const day of new Set(weekdays)) {
        await tx.run(
          `INSERT INTO professional_availability (professional_id, weekday, start_time, end_time, is_active)
          VALUES (?, ?, ?, ?, 1) ON CONFLICT (professional_id, weekday)
          DO UPDATE SET start_time=EXCLUDED.start_time, end_time=EXCLUDED.end_time, is_active=1`,
          [professional.id, day, start, end],
        );
      }
      await recordAudit(tx, {
        req,
        module: "tattoo",
        action: "update_hours",
        entityType: "professional",
        entityId: professional.id,
      });
    });
    res.json({ ok: true });
  }),
);

router.post(
  `${root}/blocks`,
  tattooRoute(async (req, res, db, professional) => {
    const { date, start, end } = req.body || {};
    if (!validBookingDate(date) || !validTime(start) || !validTime(end) || start >= end) {
      throw new FinancialRuleError("Informe a data e uma faixa de horário válida.");
    }
    const reason = boundedText(req.body.reason, "o motivo", { required: true, limit: 200 });
    const result = await db.transaction(async (tx) => {
      await lockProfessional(tx, professional.id);
      await checkTattooTime(tx, professional.id, date, start, end, { checkBlocks: false });
      return tx.get(
        "INSERT INTO schedule_blocks (professional_id, start_datetime, end_datetime, reason) VALUES (?, ?, ?, ?) RETURNING id",
        [professional.id, `${date} ${start}`, `${date} ${end}`, reason],
      );
    });
    res.status(201).json(result);
  }),
);

router.delete(
  `${root}/blocks/:id`,
  tattooRoute(async (req, res, db, professional) => {
    const deleted = await db.run(
      "DELETE FROM schedule_blocks WHERE id = ? AND professional_id = ? AND block_type = 'block'",
      [positiveId(req.params.id), professional.id],
    );
    if (!deleted.changes) throw new FinancialRuleError("Bloqueio não encontrado.", 404);
    res.json({ ok: true });
  }),
);

router.get(
  `${root}/clients`,
  tattooRoute(async (req, res, db, professional) => {
    const search = `%${String(req.query.q || "")
      .trim()
      .slice(0, 120)}%`;
    const after = positiveId(req.query.after) || 0;
    const items = await db.all(
      `SELECT c.id, c.full_name, c.whatsapp FROM tattoo_clients tc JOIN clients c ON c.id=tc.client_id
      WHERE tc.professional_id = ? AND c.deleted_at IS NULL AND c.id > ?
        AND (c.full_name ILIKE ? OR c.whatsapp ILIKE ?)
      ORDER BY c.id LIMIT 51`,
      [professional.id, after, search, search],
    );
    res.json({ items: items.slice(0, 50), next: items.length > 50 ? items[49].id : null });
  }),
);

router.post(
  `${root}/clients/lookup`,
  tattooRoute(async (req, res, db) => {
    res.json({ client: (await lookupTattooClient(db, req.body)) || null });
  }),
);

router.post(
  `${root}/clients`,
  tattooRoute(async (req, res, db, professional) => {
    if (!(await lookupTattooClient(db, req.body)) && !(await requireWithinLimit(req, res, "clients", db))) return;
    res.status(201).json(await linkTattooClient(db, professional.id, req.body, req));
  }),
);

router.get(
  `${root}/clients/:id`,
  tattooRoute(async (req, res, db, professional) => {
    const clientId = positiveId(req.params.id);
    const args = [professional.id, clientId];
    const client = await db.get(
      `SELECT c.id, c.full_name, c.whatsapp, c.email, c.birth_date, tc.notes FROM tattoo_clients tc
      JOIN clients c ON c.id=tc.client_id WHERE tc.professional_id = ? AND tc.client_id = ? AND c.deleted_at IS NULL`,
      args,
    );
    if (!client) throw new FinancialRuleError("Cliente não encontrado.", 404);
    const projects = await db.all(
      "SELECT id, name FROM tattoo_projects WHERE professional_id = ? AND client_id = ? ORDER BY id DESC",
      args,
    );
    const sessions = await db.all(
      `SELECT ${sessionColumns} FROM ${sessionFrom} WHERE a.professional_id = ? AND a.client_id = ?
      ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`,
      args,
    );
    const payments = await db.all(
      `SELECT * FROM (${paymentHistory}) r WHERE r.client_id = ? ORDER BY r.paid_at DESC, r.receipt_id DESC`,
      [professional.id, professional.id, clientId],
    );
    res.json({ client, projects, sessions, payments });
  }),
);

router.patch(
  `${root}/clients/:id`,
  tattooRoute(async (req, res, db, professional) => {
    const changed = await db.run(
      `UPDATE tattoo_clients tc SET notes = ? FROM clients c WHERE c.id=tc.client_id AND c.deleted_at IS NULL
      AND tc.professional_id = ? AND tc.client_id = ?`,
      [boundedText(req.body?.notes, "as observações"), professional.id, positiveId(req.params.id)],
    );
    if (!changed.changes) throw new FinancialRuleError("Cliente não encontrado.", 404);
    res.json({ ok: true });
  }),
);

router.post(
  `${root}/sessions`,
  tattooRoute(async (req, res, db, professional) => {
    if (!(await requireWithinLimit(req, res, "appointments_month", db))) return;
    const body = req.body || {};
    const input = sessionInput(body);
    const deposit = (parseMoneyInputCents(body.deposit_value, "O sinal") || 0) / 100;
    const clientId = positiveId(body.client_id);
    const result = await db.transaction(async (tx) => {
      const shared = await lockSharedSchedule(tx);
      await lockProfessional(tx, professional.id);
      const link = await tx.get(
        `SELECT c.id FROM tattoo_clients tc JOIN clients c ON c.id=tc.client_id
        WHERE tc.professional_id=? AND tc.client_id=? AND c.deleted_at IS NULL AND c.lifecycle_status <> 'blocked'
        FOR SHARE OF c`,
        [professional.id, clientId],
      );
      if (!link) throw new FinancialRuleError("Selecione um cliente ativo vinculado ao profissional.", 404);
      const override = await assertCanSchedule(tx,professional.id,req);
      await checkTattooTime(tx, professional.id, input.date, input.time, input.endTime, { shared });
      let projectId = positiveId(body.project_id);
      if (body.project_id && !projectId) throw new FinancialRuleError("Projeto inválido.");
      if (projectId) {
        const project = await tx.get(
          "SELECT id FROM tattoo_projects WHERE id=? AND professional_id=? AND client_id=?",
          [projectId, professional.id, clientId],
        );
        if (!project) throw new FinancialRuleError("Projeto não encontrado.", 404);
      } else {
        const name = boundedText(body.project_name, "o nome do projeto", { required: true, limit: 160 });
        const project = await tx.get(
          "INSERT INTO tattoo_projects (professional_id, client_id, name) VALUES (?, ?, ?) RETURNING id",
          [professional.id, clientId, name],
        );
        projectId = project.id;
      }
      const appointment = await tx.get(
        `INSERT INTO appointments (client_id, professional_id, tattoo_project_id, procedure, description, piercing_region,
         appointment_date, appointment_time, end_time, duration_minutes, total_value, service_value, subtotal_value,
         remaining_value, notes, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmado', 'manual') RETURNING *`,
        [
          clientId,
          professional.id,
          projectId,
          input.type,
          input.description,
          input.region,
          input.date,
          input.time,
          input.endTime,
          input.duration,
          input.amount,
          input.amount,
          input.amount,
          input.amount,
          input.notes,
        ],
      );
      await auditScheduleOverride(tx, req, appointment.id, override);
      if (deposit) await registerTattooDeposit(tx, appointment, deposit, paymentMethod(body.deposit_method), req);
      await auditSession(tx, req, appointment.id, "create", {
        project_id: projectId,
        professional_id: professional.id,
      });
      return { id: appointment.id };
    });
    res.status(201).json(result);
  }),
);

router.patch(
  `${root}/sessions/:id`,
  tattooRoute(async (req, res, db, professional) => {
    await db.transaction(async (tx) => {
      const shared = await lockSharedSchedule(tx);
      await lockProfessional(tx, professional.id);
      const appointment = await tattooAppointment(tx, req.params.id, professional.id, true);
      checkOpen(appointment);
      const input = sessionInput(req.body || {}, appointment);
      if(appointment.status==="em_atendimento" && req.user.role!=="admin" && (input.date!==appointment.appointment_date || input.time!==appointment.appointment_time))
        throw new FinancialRuleError("Finalize a sessão iniciada ou solicite a correção à administração.",409);
      if (input.amount < Number(appointment.deposit_value))
        throw new FinancialRuleError("O valor não pode ficar abaixo do sinal pago.");
      if (input.date !== appointment.appointment_date || input.time !== appointment.appointment_time ||
          input.endTime !== appointmentEndTime(appointment))
        await checkTattooTime(tx, professional.id, input.date, input.time, input.endTime, { excludeId: appointment.id, shared });
      await tx.run(
        `UPDATE appointments SET procedure=?, description=?, piercing_region=?, appointment_date=?, appointment_time=?,
        end_time=?, duration_minutes=?, total_value=?, service_value=?, subtotal_value=?, notes=? WHERE id=?`,
        [
          input.type,
          input.description,
          input.region,
          input.date,
          input.time,
          input.endTime,
          input.duration,
          input.amount,
          input.amount,
          input.amount,
          input.notes,
          appointment.id,
        ],
      );
      await recalculateAppointmentFinancials(tx, appointment.id);
      await auditSession(tx, req, appointment.id, "update");
    });
    res.json({ ok: true });
  }),
);

router.post(
  `${root}/sessions/:id/deposit`,
  tattooRoute(async (req, res, db, professional) => {
    const amount = parseMoneyInputCents(req.body?.amount, "O sinal") / 100;
    if (amount <= 0) throw new FinancialRuleError("Informe um sinal maior que zero.");
    const method = paymentMethod(req.body?.method);
    await db.transaction(async (tx) => {
      const appointment = await tattooAppointment(tx, req.params.id, professional.id, true);
      checkOpen(appointment);
      if (await registerTattooDeposit(tx, appointment, amount, method, req)) {
        await auditSession(tx, req, appointment.id, "deposit", { amount });
      }
    });
    res.json({ ok: true });
  }),
);

router.post(`${root}/sessions/:id/start`,tattooRoute(async(req,res,db,professional)=>{
  await db.transaction(async tx=>{
    const appointment=await tattooAppointment(tx,req.params.id,professional.id,true);
    checkOpen(appointment);
    await tx.run("UPDATE appointments SET status='em_atendimento',started_at=coalesce(started_at,?) WHERE id=?",[new Date().toISOString(),appointment.id]);
    await auditSession(tx,req,appointment.id,"start");
  });
  res.json({ok:true});
}));

router.post(
  `${root}/sessions/:id/complete`,
  tattooRoute(async (req, res, db, professional) => {
    const result = await db.transaction(async (tx) => {
      const appointment = await tattooAppointment(tx, req.params.id, professional.id, true);
      checkOpen(appointment);
      const amount = parseMoneyInputCents(req.body?.amount, "O valor pago") || 0;
      if (
        amount < Math.round(Number(appointment.remaining_value) * 100) &&
        !(await requireFeature(req, res, "basic_finance"))
      )
        return null;
      if (!await tx.get("SELECT 1 FROM tattoo_anamnesis_versions WHERE appointment_id=? AND professional_id=? AND client_id=? AND signed_at IS NOT NULL AND snapshot->'professional_signature' IS NOT NULL",
        [appointment.id,professional.id,appointment.client_id])) throw new FinancialRuleError("Conclua a anamnese desta sessão com as assinaturas obrigatórias.",409);

      const execution = await finishTattooSession(tx, appointment, req.body || {}, req);
      await auditSession(tx, req, appointment.id, "complete",{professional_id:professional.id});
      return { id: execution.id };
    });
    if (result) res.json(result);
  }),
);

router.post(
  `${root}/sessions/:id/payments`,
  tattooRoute(async (req, res, db, professional) => {
    if (!(await requireFeature(req, res, "basic_finance"))) return;
    const appointment = await tattooAppointment(db, req.params.id, professional.id);
    const amount = parseMoneyInputCents(req.body?.amount, "O valor pago") / 100;
    if (amount <= 0) throw new FinancialRuleError("Informe um pagamento maior que zero.");
    const method = paymentMethod(req.body?.method);
    const key = boundedText(req.body?.key, "a identificação do pagamento", { required: true, limit: 120 });
    await db.transaction(async (tx) => {
      await settleTattooReceivable(tx, {
        appointmentId: appointment.id,
        professionalId: professional.id,
        amount,
        method,
        key,
        req,
      });
    });
    res.json({ ok: true });
  }),
);

router.post(
  `${root}/sessions/:id/cancel`,
  tattooRoute(async (req, res, db, professional) => {
    const reason = boundedText(req.body?.reason, "o motivo do cancelamento", { required: true, limit: 500 });
    const resolution = req.body?.resolution;
    if (!["no_payment", "retain_deposit", "manual_refund"].includes(resolution))
      throw new FinancialRuleError("Informe o destino do sinal.");
    const refundMethod = resolution === "manual_refund" ? paymentMethod(req.body?.refund_method) : null;
    if (refundMethod && !(await requireFeature(req, res, "basic_finance"))) return;
    await db.transaction(async (tx) => {
      const appointment = await tattooAppointment(tx, req.params.id, professional.id, true);
      checkOpen(appointment);
      const hasDeposit = Number(appointment.deposit_value) > 0 && appointment.deposit_status === "pago";
      if (hasDeposit === (resolution === "no_payment"))
        throw new FinancialRuleError("Confira o sinal recebido antes de cancelar.");
      await cancelAppointmentWithResolution(
        tx,
        appointment.id,
        { reason, resolution, refund_method: refundMethod },
        req.user.id,
      );
      await auditSession(tx, req, appointment.id, "cancel", { resolution });
    });
    res.json({ ok: true });
  }),
);

router.post("/api/public/tattoo-form", withDb(async (req,res,db)=>{
  res.set("Cache-Control","private, no-store");
  if (!(await requireFeature(req,res,"agenda"))) return;
  try { res.json(await remoteTattooForm(db,req)); }
  catch(error) {
    if(error instanceof FinancialRuleError) return res.status(error.status).json({error:error.message});
    throw error;
  }
}));

router.post(root+"/sessions/:id/share", anamnesisRoute(async(req,res,db,professional)=>{
  const appointment = await tattooAppointment(db,req.params.id,professional.id);
  checkOpen(appointment);
  res.status(201).json(await issueTattooLink(db,req,professional,appointment));
}));

router.get(root+"/anamneses", anamnesisRoute(async(req,res,db,professional)=>{
  const offset = Math.min(positiveId(req.query.offset)||0,1000000);
  const items = await db.all(`SELECT v.id,v.version, c.id AS client_id,c.full_name,v.appointment_id,v.signed_at,
      v.remote_submission IS NOT NULL AS received,v.updated_at
    FROM tattoo_anamnesis_versions v JOIN clients original ON original.id=v.client_id
    JOIN clients c ON c.id=COALESCE(original.merged_into_client_id,original.id)
    JOIN tattoo_clients tc ON tc.client_id=c.id AND tc.professional_id=v.professional_id
    WHERE v.professional_id=? AND c.deleted_at IS NULL AND c.anonymized_at IS NULL AND c.full_name ILIKE ?
    ORDER BY v.updated_at DESC,v.id DESC LIMIT 51 OFFSET ?`,[professional.id,"%"+String(req.query.q||"").trim()+"%",offset]);
  res.json({items:items.slice(0,50),more:items.length>50});
}));

const anamnesisPath = `${root}/clients/:clientId/anamneses`;

router.get(anamnesisPath, anamnesisRoute(async (req, res, db, professional) => {
  res.json({
    items: await listTattooAnamneses(db, professional.id, req.params.clientId),
    template: tattooAnamnesisTemplate,
    professional: professional.name,
    establishment: req.tenant.name,
  });
}));

router.post(anamnesisPath, anamnesisRoute(async (req, res, db, professional) => {
  const item = await newTattooAnamnesis(db, req, professional, req.params.clientId);
  res.status(201).json({ item });
}));

router.get(`${anamnesisPath}/:id`, anamnesisRoute(async (req, res, db, professional) => {
  const item = await readTattooAnamnesis(db, req, professional.id, req.params.clientId, req.params.id);
  res.json({ item });
}));

router.post(anamnesisPath+"/:id/return", anamnesisRoute(async(req,res,db,professional)=>{
  await returnTattooForm(db,req,professional);
  res.json({ok:true});
}));

router.patch(`${anamnesisPath}/:id`, anamnesisRoute(async (req, res, db, professional) => {
  const item = await saveTattooAnamnesis(db, req, professional, req.params.clientId, req.params.id);
  res.json({ item });
}));

router.post(`${anamnesisPath}/:id/sign`, anamnesisRoute(async (req, res, db, professional) => {
  const item = await saveTattooAnamnesis(db, req, professional, req.params.clientId, req.params.id, true);
  res.json({ item });
}));

router.get(`${anamnesisPath}/:id/pdf`, anamnesisRoute(async (req, res, db, professional) => {
  const item = await readTattooAnamnesis(db, req, professional.id, req.params.clientId, req.params.id, "anamnesis_export");
  if (!item.signed_at) throw new FinancialRuleError("Conclua a assinatura para exportar o PDF.", 409);
  res.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="anamnese-tatuagem-${item.id}.pdf"`,
  });
  writeTattooAnamnesisPdf(res, item);
}));

router.get(`${root}/sessions/:id/anamnesis`, anamnesisRoute(async (req, res, db, professional) => {
  const appointment = await tattooAppointment(db, req.params.id, professional.id);
  const items = await listTattooAnamneses(db, professional.id, appointment.client_id, appointment.id);
  res.json({
    items, exists: Boolean(items.length), signed_at: items.find((item) => item.signed_at)?.signed_at || null,
    template_available: true, template: tattooAnamnesisTemplate,
    professional: professional.name, establishment: req.tenant.name,
  });
}));

router.post(`${root}/sessions/:id/anamnesis`, anamnesisRoute(async (req, res, db, professional) => {
  const appointment = await tattooAppointment(db, req.params.id, professional.id);
  const item = await newTattooAnamnesis(db, req, professional, appointment.client_id, appointment);
  res.status(201).json({ item, exists: true, template_available: true });
}));

router.get(
  `${root}/finance`,
  tattooRoute(async (req, res, db, professional) => {
    if (!(await requireFeature(req, res, "basic_finance"))) return;
    const [from, to] = dateRange(req.query, localDate(), 366);
    const query = `FROM (${paymentHistory}) r WHERE LEFT(r.paid_at,10) BETWEEN ? AND ?`;
    const args = [professional.id, professional.id, from, to];
    const summary = await db.get(`SELECT COALESCE(SUM(r.amount),0) AS received ${query}`, args);
    const offset = Math.min(positiveId(req.query.offset) || 0, 1000000);
    const items = await db.all(`SELECT * ${query} ORDER BY r.paid_at DESC, r.receipt_id DESC LIMIT 51 OFFSET ?`, [
      ...args,
      offset,
    ]);
    const pending = await db.all(
      `SELECT ${sessionColumns} FROM ${sessionFrom}
      WHERE a.professional_id = ? AND a.remaining_value > 0 AND a.status NOT IN ${inactiveAppointments}
        AND a.appointment_date BETWEEN ? AND ?
      ORDER BY a.appointment_date, a.appointment_time`,
      [professional.id, from, to],
    );
    res.json({ summary, items: items.slice(0, 50), next: items.length > 50 ? offset + 50 : null, pending });
  }),
);

export default router;
