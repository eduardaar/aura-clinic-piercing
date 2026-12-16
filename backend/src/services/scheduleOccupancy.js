import { parseServiceRulesSnapshot } from "./serviceRules.js";
import { addMinutesToTime, rangesOverlap, timeToMinutes } from "./utils.js";

const releasedStatuses = ["cancelado", "recusado", "remarcado", "nao_compareceu"];
export const inactiveAppointments = `('${releasedStatuses.join("','")}')`;
export const occupiesSchedule = (status) => !releasedStatuses.includes(status);

export async function sharedScheduleEnabled(_db) {
  return true;
}

// Todas as origens de agendamento na mesma clínica conferem o espaço sob a mesma trava.
export async function lockSharedSchedule(db) {
  const shared = await sharedScheduleEnabled(db);
  if (shared)
    await db.get("SELECT pg_advisory_xact_lock(hashtextextended('agenda-shared-space:' || current_schema(), 0))");
  return shared;
}

export function appointmentEndTime(row) {
  return row.end_time || addMinutesToTime(row.appointment_time, Number(row.duration_minutes || 40));
}

export function appointmentInterval(row) {
  return Math.max(0, ...parseServiceRulesSnapshot(row.service_rules_snapshot)
    .map((rule) => Number(rule.scheduling_interval_minutes || 0)));
}

export async function hasAppointmentOverlap(db, appointment, { shared = false, publicPendingOnly = false } = {}) {
  const { professional_id, appointment_date, appointment_time, id } = appointment;
  if (await db.get(`SELECT 1 FROM schedule_blocks WHERE professional_id=? AND block_type <> 'special_hours'
    AND (start_datetime::timestamp < ?::timestamp AND end_datetime::timestamp > ?::timestamp
      OR is_full_day=1 AND ?::date BETWEEN start_datetime::date AND end_datetime::date) LIMIT 1`,
    [professional_id, appointment_date+" "+appointmentEndTime(appointment), appointment_date+" "+appointment_time,appointment_date])) return true;
  const appointments = await db.all(
    `SELECT appointment_time,end_time,duration_minutes,service_rules_snapshot FROM appointments
     WHERE appointment_date=? AND (?::boolean OR professional_id=?) AND (?::int IS NULL OR id<>?::int)
       AND status NOT IN ${inactiveAppointments}
       ${publicPendingOnly ? "AND status='awaiting_whatsapp_confirmation'" : ""}`,
    [appointment_date, shared, professional_id, id ?? null, id ?? null],
  );
  return appointments.some((row) =>
    rangesOverlap(
      timeToMinutes(appointment_time),
      timeToMinutes(appointmentEndTime(appointment)) + appointmentInterval(appointment),
      timeToMinutes(row.appointment_time),
      timeToMinutes(appointmentEndTime(row)) + appointmentInterval(row),
    ),
  );
}
