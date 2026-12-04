import assert from "node:assert/strict";
import { test } from "node:test";
import { publicSlotHasLeadTime, readPublicBookingToken } from "../src/lib/publicBooking.js";

test("a tela calcula 24h no horário de Brasília sem confiar no fuso do aparelho", () => {
  const now = Date.parse("2026-08-03T17:00:00Z");
  assert.equal(publicSlotHasLeadTime("2026-08-04", "13:59", now), false);
  assert.equal(publicSlotHasLeadTime("2026-08-04", "14:00", now), true);
  assert.equal(publicSlotHasLeadTime("2026-08-04", "14:00", now + 1), false);
  assert.equal(publicSlotHasLeadTime("2026-08-04", "14:01", now + 1), true);
});

test("convite identifica chave no fragmento; URL pública padrão segue disponível", () => {
  assert.equal(readPublicBookingToken({ pathname: "/agendar/convite", hash: "#chave=abc" }), "abc");
  assert.equal(readPublicBookingToken({ pathname: "/agendar/convite", hash: "" }), "");
  assert.equal(readPublicBookingToken({ pathname: "/agendar", hash: "#chave=abc" }), null);
});
