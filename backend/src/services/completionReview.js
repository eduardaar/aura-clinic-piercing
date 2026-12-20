import { isPerforation } from "../config/procedureType.js";
import { FinancialRuleError } from "./finance.js";
import { localTimestamp } from "./utils.js";
import { recordAudit } from "./audit.js";

export const overdueMessage =
  "Existem atendimentos anteriores pendentes de finalização há mais de 24 horas. Abra as pendências na agenda.";
export async function pendingReviews(db, professionalId = null, overdueOnly = false) {
  const now = localTimestamp();
  return db.all(
    `SELECT a.id,a.professional_id,p.name AS professional_name,a.appointment_date,a.appointment_time,
    a.tattoo_project_id, (a.appointment_date || ' ' || a.appointment_time)::timestamp + interval '24 hours' < ?::timestamp AS overdue
    FROM appointments a JOIN professionals p ON p.id=a.professional_id
    WHERE (?::int IS NULL OR a.professional_id=?) AND (a.status='em_atendimento' OR (a.started_at IS NOT NULL AND a.status IN ('confirmado','chegou','pendente')))
      AND (a.appointment_date || ' ' || a.appointment_time)::timestamp < ?::timestamp - (?::boolean::int * interval '24 hours')
    ORDER BY a.appointment_date,a.appointment_time`,
    [now, professionalId, professionalId, now, overdueOnly],
  );
}

export async function assertCanSchedule(db, professionalId, req) {
  const admin = req.user.role === "admin";
  const ids = [professionalId, !admin && req.user.professional_id].map(Number).filter(Boolean);
  for (const id of new Set(ids)) {
    const pending = await pendingReviews(db, id, true);
    if (!pending.length) continue;
    if (!admin) throw new FinancialRuleError(overdueMessage, 409);
    const reason = req.body.schedule_override_reason;
    if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500)
      throw new FinancialRuleError(
        overdueMessage + " Informe o motivo da liberação administrativa (até 500 caracteres).",
        409,
      );
    return { reason: reason.trim(), professional_id: id, pending_ids: pending.map((row) => row.id) };
  }
}

export async function auditScheduleOverride(tx, req, appointmentId, override) {
  if (!override) return;
  const { reason, ...metadata } = override;
  await recordAudit(tx, {
    req,
    module: "appointments",
    action: "schedule_override",
    entityType: "appointment",
    entityId: appointmentId,
    reason,
    metadata,
  });
}

export async function requiredIndicatorItems(db, appointment) {
  if (appointment.tattoo_project_id) return false;
  const items = await db.all(
    `SELECT ai.id,COALESCE((ai.service_rules_snapshot::jsonb->>'is_perforation')::boolean,s.is_perforation) AS is_perforation,
            COALESCE(s.name,p.name) AS name
       FROM appointment_items ai LEFT JOIN procedures p ON p.id=ai.procedure_id
       LEFT JOIN services s ON s.id=COALESCE(ai.service_id,p.service_id)
      WHERE ai.appointment_id=? AND (ai.service_id IS NOT NULL OR ai.procedure_id IS NOT NULL)`,
    [appointment.id],
  );
  if (items.length) {
    const required = items.filter((item) => isPerforation(item.name, item.is_perforation));
    return required.length ? required.map((item) => item.id) : false;
  }
  const service =
    appointment.service_id && (await db.get("SELECT is_perforation,name FROM services WHERE id=?", [appointment.service_id]));
  return isPerforation(service?.name || appointment.procedure, service?.is_perforation);
}

export function indicatorReviewIds(required, indicators) {
  if (!required) return [];
  const relevant = indicators.filter((row) => row.status === "ativo" &&
    (!Array.isArray(required) || required.includes(row.appointment_item_id)));
  const kinds = new Set(relevant.map((row) => row.indicator_kind));
  return kinds.has("chemical") && kinds.has("biological") && relevant.every((row) => row.result === "aprovado")
    ? relevant.map((row) => row.id)
    : [];
}

export async function reviewIndicator(db, req, appointment) {
  if (appointment.status === "atendido") return;
  const required = await requiredIndicatorItems(db, appointment);
  if (!required) return;
  const indicators = await db.all(
    "SELECT id,result,appointment_item_id,status,indicator_kind FROM procedure_chemical_indicators WHERE appointment_id=? AND status='ativo' FOR UPDATE",
    [appointment.id],
  );
  const reviewIds = indicatorReviewIds(required, indicators);
  if (req.body.indicator_confirmed !== true || !reviewIds.length)
    throw new FinancialRuleError(
      "Registre os indicadores químico e biológico aprovados e confirme a revisão antes de finalizar a perfuração.",
      409,
    );
  await recordAudit(db, {
    req,
    module: "clinical",
    action: "chemical_indicator_review",
    entityType: "appointment",
    entityId: appointment.id,
    metadata: { indicators: reviewIds, professional_id: appointment.professional_id },
  });
}
