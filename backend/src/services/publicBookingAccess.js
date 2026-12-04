import { createHash, randomBytes } from "node:crypto";
import { normalizeWhatsappNumber, whatsappLink } from "./notifications.js";
import { addMinutesToTime, localTimestamp, rangesOverlap, timeToMinutes } from "./utils.js";
import { parseServiceRulesSnapshot } from "./serviceRules.js";

export const WHATSAPP_PENDING = "awaiting_whatsapp_confirmation";
export const PUBLIC_BOOKING_LEAD_MINUTES = 24 * 60;

export class BookingLinkError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function bookingMinimumStart(now, advance = 0) {
  const minutes = Math.max(PUBLIC_BOOKING_LEAD_MINUTES, Number(advance) || 0);
  return localTimestamp(new Date(Math.ceil((now.getTime() + minutes * 60_000) / 1000) * 1000));
}

export async function issuePublicBookingLink(db, userId) {
  const token = randomBytes(32).toString("base64url");
  const row = await db.get(
    `WITH instant AS (SELECT clock_timestamp() AS value)
     INSERT INTO public_booking_links(token_hash,created_by,created_at,expires_at)
     SELECT ?,?,value,value+INTERVAL '24 hours' FROM instant RETURNING id,created_at,expires_at`,
    [tokenHash(token), userId],
  );
  return { ...row, token };
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

export async function getPublicBookingLink(db, token, { lock = false, allowUsed = false } = {}) {
  if (token === undefined || token === null) return null;
  if (typeof token !== "string" || !/^[\w-]{43}$/.test(token))
    throw new BookingLinkError(404, "booking_link_invalid", "Este link de agendamento não está disponível.");
  const link = await db.get(
    `SELECT *, clock_timestamp() >= expires_at AS expired FROM public_booking_links
     WHERE token_hash=? ${lock ? "FOR UPDATE" : ""}`,
    [tokenHash(token)],
  );
  if (!link) throw new BookingLinkError(404, "booking_link_invalid", "Este link de agendamento não está disponível.");
  if (link.expired) throw new BookingLinkError(410, "booking_link_expired", "Este link de agendamento expirou.");
  if (link.used_at && !allowUsed)
    throw new BookingLinkError(409, "booking_link_used", "Este link de agendamento já foi utilizado.");
  return link;
}

export function bookingWhatsapp(professional) {
  for (const number of [professional.whatsapp, professional.phone]) {
    const normalized = normalizeWhatsappNumber(number);
    if (/^\+[1-9]\d{10,14}$/.test(normalized)) return normalized;
  }
  return "";
}

export async function bookingLinkErrorResponse(db, res, error) {
  if (!(error instanceof BookingLinkError)) throw error;
  const contact = await db.get("SELECT value FROM catalog_settings WHERE key='whatsapp_phone'");
  let phone = bookingWhatsapp({ whatsapp: contact?.value });
  if (!phone) {
    const professionals = await db.all("SELECT whatsapp,phone FROM professionals WHERE active=1 ORDER BY id");
    phone = professionals.map(bookingWhatsapp).find(Boolean) || "";
  }
  res.set("Cache-Control", "private, no-store");
  return res.status(error.status).json({
    error: error.message,
    code: error.code,
    renewal_whatsapp_url: phone ? whatsappLink(phone, "Olá! Preciso de um novo link para agendar um horário.") : null,
  });
}

export function bookingWhatsappMessage({
  appointment,
  professional,
  name,
  storeName,
  services,
  jewelry,
  attachProof = false,
}) {
  return [
    `Olá! Acabei de realizar um agendamento pelo site de ${storeName}.`,
    "",
    `Nome: ${name}`,
    `Profissional: ${professional.name}`,
    `Data: ${String(appointment.appointment_date).split("-").reverse().join("/")}`,
    `Horário: ${String(appointment.appointment_time).slice(0, 5)}`,
    `Agendamento: #${appointment.id}`,
    services ? `${services.includes(", ") ? "Serviços" : "Serviço"}: ${services}` : "",
    jewelry ? `Joia: ${jewelry}` : "",
    "",
    "Segue a confirmação do meu agendamento.",
    attachProof ? "Vou encaminhar também o comprovante do sinal." : "",
  ]
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join("\n")
    .trim();
}

// Usa a mesma trava que as solicitações públicas, sem impor a antecedência
// pública a alterações feitas pela equipe.
export async function hasAppointmentOverlap(db, appointment, { publicPendingOnly = false } = {}) {
  const { professional_id, appointment_date, appointment_time, end_time, duration_minutes, id } = appointment;
  const appointments = await db.all(
    `SELECT appointment_time,end_time,duration_minutes,service_rules_snapshot FROM appointments
     WHERE professional_id=? AND appointment_date=? AND (?::int IS NULL OR id<>?::int)
       AND status NOT IN ('cancelado','recusado','remarcado','nao_compareceu')
       ${publicPendingOnly ? "AND status='awaiting_whatsapp_confirmation'" : ""}`,
    [professional_id, appointment_date, id ?? null, id ?? null],
  );
  const end = (row) =>
    timeToMinutes(row.end_time || addMinutesToTime(row.appointment_time, Number(row.duration_minutes || 40))) +
    Math.max(
      0,
      ...parseServiceRulesSnapshot(row.service_rules_snapshot).map((rule) =>
        Number(rule.scheduling_interval_minutes || 0),
      ),
    );
  return appointments.some((row) =>
    rangesOverlap(
      timeToMinutes(appointment_time),
      end({ ...appointment, end_time, duration_minutes }),
      timeToMinutes(row.appointment_time),
      end(row),
    ),
  );
}
