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

export async function assertCanSchedule(db, professionalId, actor = null) {
  for (const id of new Set([Number(professionalId), Number(actor?.professional_id)].filter(Boolean))) {
    if ((await pendingReviews(db, id, true)).length) throw new FinancialRuleError(overdueMessage, 409);
  }
}

export async function reviewIndicator(db, req, appointment) {
  if (appointment.status === "atendido") return;
  const indicators = await db.all(
    "SELECT id,result FROM procedure_chemical_indicators WHERE appointment_id=? AND status='ativo' FOR UPDATE",
    [appointment.id],
  );
  if (
    req.body.indicator_confirmed !== true ||
    !indicators.length ||
    indicators.some((row) => row.result !== "aprovado")
  )
    throw new FinancialRuleError(
      "Registre um indicador químico aprovado e confirme a revisão antes de finalizar.",
      409,
    );
  await recordAudit(db, {
    req,
    module: "clinical",
    action: "chemical_indicator_review",
    entityType: "appointment",
    entityId: appointment.id,
    metadata: { indicators: indicators.map((row) => row.id), professional_id: appointment.professional_id },
  });
}
