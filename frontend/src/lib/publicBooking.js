const clinicClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function publicBookingStart(now = Date.now()) {
  const parts = Object.fromEntries(
    clinicClock
      .formatToParts(new Date(Math.ceil((now + 86_400_000) / 1000) * 1000))
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function publicSlotHasLeadTime(date, time, now = Date.now()) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(time) &&
    `${date} ${time}:00` >= publicBookingStart(now)
  );
}

export function readPublicBookingToken(location = window.location) {
  if (!/^\/agendar\/convite\/?$/.test(location.pathname)) return null;
  return new URLSearchParams(location.hash.slice(1)).get("chave") ?? "";
}

export const bookingLinkError = (code) => /^booking_link_(expired|invalid|used)$/.test(String(code || ""));
