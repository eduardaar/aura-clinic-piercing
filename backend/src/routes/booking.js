// Rotas publicas de agendamento online.
import { pendingReviews } from "../services/completionReview.js";
import { Router } from "express";
import { createHash } from "crypto";
import { withDb, withFeature } from "../middleware/withDb.js";
import { parseUpload, privateUpload, registerPrivateFiles } from "../middleware/upload.js";
import { addMinutesToTime } from "../services/utils.js";
import { availableBookingSlots,
  bookingCalendarContext,
  upsertClient, listAppointments } from "../services/appointments.js";
import { P } from "../config/permissions.js";
import { authorizePermission } from "../middleware/requirePermission.js";
import {
  BookingLinkError, bookingLinkErrorResponse, bookingMinimumStart, bookingWhatsapp, bookingWhatsappMessage,
  getPublicBookingLink, issuePublicBookingLink, PUBLIC_BOOKING_LEAD_MINUTES, WHATSAPP_PENDING,
} from "../services/publicBookingAccess.js";
import { getStoreName, queueProfessionalBookingNotification, whatsappLink } from "../services/notifications.js";
import { pricePublicPromotion, recordPromotionUses } from "../services/promotions.js";
import { reserveAppointmentItems } from "../services/reservations.js";
import { createPaymentIntent, publicPaymentIntent } from "../services/payments.js";
import { tenantClient } from "../services/asaas/credentials.js";
import { createAppointmentDepositCharge } from "../services/tenantCharges.js";
import { bookingTaxId } from "../services/taxId.js";
import { scheduleAppointmentClientAutomations } from "../services/communications.js";
import { resolveServiceRules, validateAppointmentTimingRules, validateClientServiceRules } from "../services/serviceRules.js";
import { getClinicOperationalSettings, mergeOperationalRequirements, resolveOperationalRequirements } from "../services/operationalRequirements.js";
import { validBookingDate } from "../services/publicBookingAvailability.js";
import { lockSharedSchedule } from "../services/scheduleOccupancy.js";
import { parseAcknowledgedServiceIds, serviceAcknowledgementHash } from "../services/servicePresentation.js";
import { BookingSelectionError, resolveBookingSelection } from "../services/bookingSelection.js";

const router = Router();

// Falha de reserva de estoque: precisa virar 409 para o cliente, mas sem deixar
// de abortar a transação da solicitação inteira. Por isso é uma classe própria —
// no catch dá para separá-la de um erro real de banco (que continua virando 500).
class ReservationConflict extends Error {}

// Cupom que deixou de valer entre a cotação e a gravação (ex.: outra pessoa
// usou a última vaga): aborta a transação e volta como 400 para o cliente.
class CouponConflict extends Error {}
class BookingPriceConflict extends Error {
  constructor(quote) {
    super("O total do agendamento mudou. Confira o novo valor antes de confirmar.");
    this.quote = quote;
  }
}
class BookingSlotConflict extends Error {}

function publicBookingKey(req, body) {
  const provided = String(req.get("Idempotency-Key") || body.idempotency_key || body.public_booking_token || "").trim();
  if (provided) return createHash("sha256").update(JSON.stringify([
    req.tenant?.slug || "", provided.slice(0, 180), String(body.whatsapp || "").replace(/\D/g, ""),
    String(body.full_name || "").trim().toLowerCase(),
  ])).digest("hex");
  return createHash("sha256")
    .update([
      req.tenant?.slug || "",
      body.service_id || "",
      body.professional_id || "",
      body.appointment_date || "",
      body.appointment_time || "",
      String(body.whatsapp || "").replace(/\D/g, ""),
      String(body.full_name || "").trim().toLowerCase()
    ].join("|"))
    .digest("hex");
}

function publicBookingRoute(handler) {
  return withFeature("online_booking", async (req, res, db) => {
    const token = req.get("X-Booking-Link");
    if (token !== undefined || req.method === "POST") res.set("Cache-Control", "private, no-store");
    try {
      const link = await getPublicBookingLink(db, token, { allowUsed: req.path === "/api/booking/requests" });
      return await handler(req, res, db, link, token);
    } catch (error) {
      return bookingLinkErrorResponse(db, res, error);
    }
  });
}

async function repeatedBookingReceipt(db, req, res, body, bookingKey, requiredId) {
  const values = requiredId ? [bookingKey, requiredId] : [bookingKey];
  const filter = requiredId ? "WHERE a.public_booking_key=? AND a.id=?" : "WHERE a.public_booking_key=?";
  const appointment = (await listAppointments(db, filter, values))[0];
  if (!appointment) return false;
  const professional = await db.get("SELECT name,whatsapp,phone FROM professionals WHERE id=?", [appointment.professional_id]);
  if (!professional) return false;
  const intent = await db.get("SELECT * FROM payment_intents WHERE appointment_id=? ORDER BY id DESC LIMIT 1", [appointment.id]);
  res.status(200).json(bookingReceipt({
    appointment, body, professional, intent, idempotent: true, storeName: await getStoreName(db, req.tenant.name),
  }));
  return true;
}

function bookingReceipt({ appointment, body, professional, intent, storeName, items, services, jewelry, idempotent = false }) {
  const invoiceUrl = intent?.invoice_url || null;
  const noDeposit = Number(appointment.deposit_value || 0) <= 0;
  const name = typeof body.full_name === "string" ? body.full_name.trim() : "";
  const message = bookingWhatsappMessage({
    appointment, professional, name, storeName, services, jewelry, attachProof: !noDeposit && !invoiceUrl,
  });
  const fields = ["id", "status", "source", "procedure", "professional_id", "appointment_date", "appointment_time",
    "end_time", "duration_minutes", "jewelry_id", "jewelry_variant_id", "total_value", "deposit_value",
    "remaining_value", "service_value", "jewelry_value", "discount_value", "public_acknowledgements"];
  return {
    ...Object.fromEntries(fields.map((field) => [field, appointment[field]])),
    full_name: name,
    whatsapp: String(body.whatsapp || "").trim(),
    instagram: String(body.instagram || "").trim() || null,
    items: items ?? (appointment.items || []).map((item) => ({
      service_id: item.service_id, jewelry_id: item.jewelry_id, jewelry_variant_id: item.jewelry_variant_id,
      quantity: item.quantity, name: item.service_name || item.jewelry_name,
    })),
    idempotent,
    payment_intent: publicPaymentIntent(intent),
    professional_whatsapp_url: whatsappLink(bookingWhatsapp(professional), message),
    payment_url: invoiceUrl,
    online_payment_available: Boolean(invoiceUrl),
    payment_instructions: invoiceUrl
      ? "Pague o sinal pelo link e envie a confirmação pelo WhatsApp. A equipe confirma o horário."
      : !noDeposit ? "Envie também o comprovante do sinal pelo WhatsApp para a conferência da equipe." : null,
  };
}

function parseItems(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function bookingReadiness(db) {
  const [
    activeServices,
    activeProfessionals,
    weeklyAvailability,
    linkedProfessionals,
    products,
    clients,
    terms,
    profileSettings,
    catalogTheme
  ] = await Promise.all([
    db.get("SELECT COUNT(*) AS count FROM services WHERE is_active=true AND active_online_booking = 1"),
    db.get("SELECT COUNT(*) AS count FROM professionals WHERE active = 1"),
    db.get(`
      SELECT COUNT(*) AS count
      FROM professional_availability a
      JOIN professionals p ON p.id = a.professional_id
      WHERE a.is_active = 1 AND p.active = 1
    `),
    db.get(`
      SELECT COUNT(*) AS count
      FROM professional_services ps
      JOIN professionals p ON p.id = ps.professional_id
      JOIN services s ON s.id = ps.service_id
      WHERE p.active = 1 AND s.is_active=true AND s.active_online_booking = 1
    `),
    db.get("SELECT COUNT(*) AS count FROM jewelry_inventory"),
    db.get("SELECT COUNT(*) AS count FROM clients"),
    db.get("SELECT COUNT(*) AS count FROM digital_terms"),
    db.all("SELECT key, value FROM catalog_settings WHERE key IN ('whatsapp_phone', 'company_address', 'company_instagram')"),
    db.get("SELECT logo_url, slogan FROM catalog_theme WHERE id = 1")
  ]);
  const settings = Object.fromEntries(profileSettings.map((item) => [item.key, String(item.value || "").trim()]));
  const clinicProfileReady = Boolean(settings.whatsapp_phone || settings.company_address || settings.company_instagram);
  const catalogCustomized = Boolean(String(catalogTheme?.logo_url || "").trim() || String(catalogTheme?.slogan || "").trim());
  const checklist = [
    { key: "clinicProfile", label: "Completar dados da clínica", description: "Informe ao menos um canal de contato para seus clientes.", essential: true, done: clinicProfileReady },
    { key: "services", label: "Cadastrar tipos de atendimento", description: "Defina procedimento, valor, duração e regras em um único cadastro.", essential: true, done: Number(activeServices.count || 0) > 0 },
    { key: "professionals", label: "Cadastrar profissionais", description: "Inclua quem realiza os atendimentos.", essential: true, done: Number(activeProfessionals.count || 0) > 0 },
    { key: "links", label: "Vincular serviços aos profissionais", description: "Defina quem pode atender cada serviço.", essential: true, done: Number(linkedProfessionals.count || 0) > 0 },
    { key: "weeklySchedule", label: "Configurar horários", description: "Abra a agenda semanal de quem atende.", essential: true, done: Number(weeklyAvailability.count || 0) > 0 },
    { key: "products", label: "Cadastrar primeiro produto", description: "Monte o estoque inicial de joias.", essential: false, done: Number(products.count || 0) > 0 },
    { key: "clients", label: "Cadastrar primeiro cliente", description: "Comece sua base de relacionamento.", essential: false, done: Number(clients.count || 0) > 0 },
    { key: "terms", label: "Criar primeiro termo digital", description: "Registre o aceite de um atendimento.", essential: false, done: Number(terms.count || 0) > 0 },
    { key: "catalog", label: "Personalizar catálogo", description: "Adicione logo ou mensagem à sua vitrine online.", essential: false, done: catalogCustomized }
  ];
  const completed = checklist.filter((item) => item.done).length;
  const essentialsReady = checklist.filter((item) => item.essential).every((item) => item.done);
  const progress = Math.round((completed / checklist.length) * 100);
  return {
    ready: checklist.every((item) => item.done),
    completed,
    total: checklist.length,
    progress,
    essentials_ready: essentialsReady,
    // Após concluir o essencial ou 70% da jornada, o Onboarding deixa de ser
    // atalho principal e vai para o fim do menu lateral.
    deprioritize: essentialsReady || progress >= 70,
    checklist,
    missing: checklist.filter((item) => !item.done).map((item) => item.label),
    counts: {
      activeServices: Number(activeServices.count || 0),
      activeProcedures: Number(activeServices.count || 0),
      activeProfessionals: Number(activeProfessionals.count || 0),
      weeklyAvailability: Number(weeklyAvailability.count || 0),
      linkedProfessionals: Number(linkedProfessionals.count || 0),
      products: Number(products.count || 0),
      clients: Number(clients.count || 0),
      terms: Number(terms.count || 0)
    }
  };
}

router.get("/api/booking/readiness", withDb(async (_req, res, db) => {
  res.json(await bookingReadiness(db));
}));

router.post("/api/booking/links", withFeature("online_booking", async (req, res, db) => {
  if (!authorizePermission(req, res, P.APPOINTMENTS_CREATE)) return;
  res.set("Cache-Control", "private, no-store");
  res.status(201).json(await issuePublicBookingLink(db, req.user.id));
}));

router.get("/api/booking/config", publicBookingRoute(async (_req, res, db, link) => {
  const services = await db.all("SELECT * FROM services WHERE is_active=true AND active_online_booking = 1 ORDER BY name");
  // Rota PÚBLICA: só colunas que a página de agendamento exibe. `p.*`
  // entregava a qualquer visitante comissão, e-mail, telefone e WhatsApp da equipe.
  const professionalsRows = await db.all(`
    SELECT DISTINCT p.id, p.name, p.specialty, p.photo_url, p.calendar_color, p.whatsapp, p.phone
    FROM professionals p
    JOIN professional_services ps ON ps.professional_id = p.id
    JOIN services s ON s.id = ps.service_id
    WHERE p.active = 1 AND s.is_active=true AND s.active_online_booking = 1
    ORDER BY p.name
  `);
  const links = await db.all(`
    SELECT ps.professional_id, ps.service_id
    FROM professional_services ps
    JOIN professionals p ON p.id = ps.professional_id
    JOIN services s ON s.id = ps.service_id
    WHERE p.active = 1 AND s.is_active=true AND s.active_online_booking = 1
  `);
  const professionals = professionalsRows.filter(bookingWhatsapp).map((professional) => ({
    id: professional.id,
    name: professional.name,
    specialty: professional.specialty,
    photo_url: professional.photo_url,
    calendar_color: professional.calendar_color,
    service_ids: links
      .filter((link) => Number(link.professional_id) === Number(professional.id))
      .map((link) => link.service_id)
  }));
  // Booleano, nunca a credencial. É o que permite ao formulário saber se o CPF
  // é obrigatório (há gateway: o sinal vira link de pagamento e o Asaas exige
  // documento) ou apenas recomendado (sem gateway: comprovante por WhatsApp).
  // Sem essa informação a tela só teria duas saídas ruins: exigir CPF de todo
  // mundo, ou nunca exigir e deixar o sinal online quebrar depois do envio.
  const gatewayEnabled = Boolean(await tenantClient(db));
  res.json({
    services,
    professionals,
    link_expires_at: link?.expires_at ?? null,
    payment: {
      gateway_enabled: gatewayEnabled,
      tax_id_required: gatewayEnabled
    },
    rules: {
      cancellation: "Remarcações e cancelamentos devem ser solicitados com antecedência.",
      minimum_advance_minutes: PUBLIC_BOOKING_LEAD_MINUTES,
      payment: gatewayEnabled
        ? "Pague o sinal pelo link e envie a confirmação pelo WhatsApp. A equipe confirma o horário."
        : "Envie a confirmação e o comprovante do sinal pelo WhatsApp para a equipe conferir.",
      },
    });
}),
);

router.get(
  "/api/booking/dates",
  publicBookingRoute(async (req, res, db) => {
    const professionalId = Number(req.query.professional_id || 0);
    const month = String(req.query.month || "");
    if (!Number.isSafeInteger(professionalId) || professionalId <= 0 || !validBookingDate(`${month}-01`)) {
      return res.status(400).json({ error: "Informe serviço, profissional e mês válido (AAAA-MM)." });
    }
    let service;
    try {
      service = await resolveBookingSelection(db, req.query, professionalId);
    } catch (error) {
      if (error instanceof BookingSelectionError) return res.status(error.status).json({ error: error.message });
      throw error;
    }
    if ((await pendingReviews(db, professionalId, true)).length) return res.json({ month, dates: [] });
    const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
    const calendarContext = await bookingCalendarContext(db, {
      professionalId,
      from: `${month}-01`,
      to: `${month}-${String(days).padStart(2, "0")}`,
    });
    const dates = [];
    const now = new Date();
    for (let day = 1; day <= days; day += 1) {
      const date = `${month}-${String(day).padStart(2, "0")}`;
      const slots = await availableBookingSlots(db, { service, professionalId, date, calendarContext, now, publicBooking: true });
      if (slots.length) dates.push(date);
    }
    res.json({ month, dates });
  }),
);

router.get("/api/booking/slots", publicBookingRoute(async (req, res, db) => {
  const professionalId = Number(req.query.professional_id || 0);
  const date = String(req.query.date || "");
  if (!Number.isSafeInteger(professionalId) || professionalId <= 0 || !validBookingDate(date)) {
    return res.status(400).json({ error: "Servico, profissional e data sao obrigatorios." });
  }
  let service;
  try {
    service = await resolveBookingSelection(db, req.query, professionalId);
  } catch (error) {
    if (error instanceof BookingSelectionError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
  if ((await pendingReviews(db, professionalId, true)).length) return res.json({ date, slots: [] });
  const slots = await availableBookingSlots(db, { service, professionalId, date, publicBooking: true });
  res.json({ date, slots });
}));

async function resolvePublicBookingItems(db, body, service, professionalId) {
  const jewelryId = Number(body.jewelry_id || 0) || null;
  const variantId = Number(body.jewelry_variant_id || 0) || null;
  const jewelry = jewelryId ? await db.get("SELECT * FROM jewelry_inventory WHERE id = ? AND can_use_in_service=true AND can_publish=true AND is_catalog_active = 1 AND is_published = 1 AND virtual_store_active = 1 AND status != 'arquivado'", [jewelryId]) : null;
  if (jewelryId && !jewelry) throw new BookingSelectionError("Joia selecionada não encontrada no catálogo.", 404);
  const variant = variantId ? await db.get("SELECT * FROM jewelry_variants WHERE id = ? AND jewelry_id = ? AND is_active = 1", [variantId, jewelryId]) : null;
  if (variantId && !variant) throw new BookingSelectionError("Variação selecionada não encontrada.", 404);
  const requestedItems = parseItems(body.items);
  if (requestedItems.length > 100) throw new BookingSelectionError("A solicitação pode ter até 100 itens.", 400);
  const bookingItems = [];
  // Cadastro de cada serviço solicitado, para a ciência das informações completas.
  const bookedServices = new Map();
  const clinicOperationalSettings = await getClinicOperationalSettings(db);
  const serviceSnapshot = (item) => {
    const operationalRequirements = resolveOperationalRequirements({ clinic: clinicOperationalSettings, service: item });
    return { ...resolveServiceRules(item), operational_requirements: operationalRequirements };
  };
  if (!requestedItems.length || !requestedItems.some((item) => item.item_type === "service")) {
    bookedServices.set(Number(service.id), service);
    bookingItems.push({ item_type: "service", service_id: service.id, name: service.name, quantity: 1, unit_price: Number(service.price || service.base_price || 0), duration_minutes: Number(service.duration_minutes || 40), deposit_value: Number(service.deposit_value ?? 0), service_rules_snapshot: serviceSnapshot(service) });
  }
  for (const requested of requestedItems) {
    const quantity = Number(requested.quantity ?? requested.qty ?? 1);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2147483647) throw new BookingSelectionError("Quantidade inválida.", 400);
    if (requested.item_type === "service" || requested.service_id) {
      const itemService = await db.get("SELECT * FROM services WHERE id=? AND is_active=true AND active_online_booking=1", [requested.service_id]);
      if (!itemService) throw new BookingSelectionError("Um dos serviços selecionados não está disponível.", 404);
      const itemLinked = await db.get("SELECT id FROM professional_services WHERE professional_id=? AND service_id=?", [professionalId, itemService.id]);
      if (!itemLinked) throw new BookingSelectionError("O profissional selecionado não realiza todos os serviços escolhidos.", 409);
      bookedServices.set(Number(itemService.id), itemService);
      bookingItems.push({ item_type: "service", service_id: itemService.id, name: itemService.name, quantity, unit_price: Number(itemService.price || itemService.base_price || 0), duration_minutes: Number(itemService.duration_minutes || 40), deposit_value: Number(itemService.deposit_value ?? 0), notes: requested.notes || "", service_rules_snapshot: serviceSnapshot(itemService) });
    } else if (requested.jewelry_id || requested.product_id) {
      const itemJewelryId = Number(requested.jewelry_id || requested.product_id);
      const itemVariantId = Number(requested.jewelry_variant_id || requested.variation_id || 0) || null;
      const itemJewelry = await db.get("SELECT * FROM jewelry_inventory WHERE id=? AND can_use_in_service=true AND can_publish=true AND is_catalog_active=1 AND is_published=1 AND virtual_store_active=1 AND status!='arquivado'", [itemJewelryId]);
      if (!itemJewelry) throw new BookingSelectionError("Uma das joias selecionadas não está disponível.", 404);
      const itemVariant = itemVariantId ? await db.get("SELECT * FROM jewelry_variants WHERE id=? AND jewelry_id=? AND is_active=1", [itemVariantId, itemJewelryId]) : null;
      if (itemVariantId && !itemVariant) throw new BookingSelectionError("Uma das variações selecionadas não está disponível.", 404);
      bookingItems.push({ item_type: "jewelry", jewelry_id: itemJewelryId, jewelry_variant_id: itemVariantId, product_id: itemJewelryId, variation_id: itemVariantId, name: itemJewelry.name, category: itemJewelry.category, color: itemVariant?.color || itemJewelry.color, material: itemVariant?.material || itemJewelry.material, stone: itemJewelry.stone, quantity, unit_price: Number(itemVariant?.sale_value ?? itemJewelry.sale_value ?? 0), notes: requested.notes || "" });
    }
  }
  if (jewelry && !bookingItems.some((item) => item.item_type === "jewelry")) bookingItems.push({ item_type: "jewelry", jewelry_id: jewelry.id, jewelry_variant_id: variant?.id || null, product_id: jewelry.id, variation_id: variant?.id || null, name: jewelry.name, category: jewelry.category, color: variant?.color || jewelry.color, material: variant?.material || jewelry.material, stone: jewelry.stone, quantity: 1, unit_price: Number(variant?.sale_value ?? jewelry.sale_value ?? 0), notes: body.notes || "" });
  const serviceValue = bookingItems.filter((item) => item.item_type === "service").reduce((sum, item) => sum + item.unit_price * item.quantity, 0);
  const jewelryValue = bookingItems.filter((item) => item.item_type === "jewelry").reduce((sum, item) => sum + item.unit_price * item.quantity, 0);
  return { jewelryId, variantId, jewelry, variant, bookingItems, bookedServices, serviceValue, jewelryValue };
}

router.post("/api/booking/price-quote", publicBookingRoute(async (req, res, db) => {
  const body = req.body || {};
  const service = await db.get("SELECT * FROM services WHERE id=? AND is_active=true AND active_online_booking=1", [body.service_id]);
  if (!service) return res.status(404).json({ error: "Serviço não encontrado." });
  try {
    const { bookingItems } = await resolvePublicBookingItems(db, body, service, Number(body.professional_id));
    const whatsapp = String(body.whatsapp || "").trim();
    const client = whatsapp ? await db.get("SELECT id FROM clients WHERE whatsapp=?", [whatsapp]) : null;
    const price = await pricePublicPromotion(db, { items: bookingItems, couponCode: body.coupon_code, clientId: client?.id });
    res.set("Cache-Control", "no-store");
    return res.status(price.valid ? 200 : 400).json(price);
  } catch (error) {
    if (error instanceof BookingSelectionError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
}));

router.post("/api/booking/requests", publicBookingRoute(async (req, res, db, accessLink, token) => {
  await parseUpload(privateUpload.fields([{ name: "reference_photo", maxCount: 1 }, { name: "payment_proof", maxCount: 1 }]), req, res);
  const body = req.body || {};
  console.info("[booking-request] request recebido", { tenant: req.tenant, service_id: body.service_id, professional_id: body.professional_id, appointment_date: body.appointment_date, appointment_time: body.appointment_time });

  const key = publicBookingKey(req, body);
  const bookingKey = accessLink ? createHash("sha256").update(`${token}:${key}`).digest("hex") : key;
  if (accessLink?.used_at) {
    if (accessLink.appointment_id && await repeatedBookingReceipt(db, req, res, body, bookingKey, accessLink.appointment_id)) return;
    throw new BookingLinkError(409, "booking_link_used", "Este link de agendamento já foi utilizado.");
  }
  if (!accessLink && await repeatedBookingReceipt(db, req, res, body, bookingKey, null)) return;

  const service = await db.get("SELECT * FROM services WHERE id = ? AND is_active=true AND active_online_booking = 1", [body.service_id]);
  if (!service) return res.status(404).json({ error: "Servico nao encontrado." });

  const professionalId = Number(body.professional_id || 0);
  const professional = await db.get("SELECT * FROM professionals WHERE id = ? AND active = 1", [professionalId]);
  if (!professional) return res.status(404).json({ error: "Profissional nao encontrado ou inativo." });

  const linked = await db.get("SELECT id FROM professional_services WHERE professional_id = ? AND service_id = ?", [professionalId, service.id]);
  if (!linked) return res.status(409).json({ error: "Este profissional nao realiza o servico selecionado." });

  const date = String(body.appointment_date || "");
  const time = String(body.appointment_time || "");
  if (typeof body.full_name !== "string" || typeof body.whatsapp !== "string" || !body.full_name.trim() || !body.whatsapp.trim()) return res.status(400).json({ error: "Nome e WhatsApp sao obrigatorios." });

  if (!bookingWhatsapp(professional)) return res.status(409).json({
    code: "booking_professional_whatsapp_missing", error: "O WhatsApp deste profissional ainda não está configurado. Escolha outro profissional ou fale com o estúdio.",
  });
  if (!validBookingDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    return res.status(400).json({ error: "Informe uma data e um horário válidos." });
  if (`${date} ${time}:00` < bookingMinimumStart(new Date())) return res.status(409).json({
    code: "booking_slot_unavailable", error: "Escolha um horário com pelo menos 24 horas de antecedência (horário de Brasília).",
  });

  let selection;
  try {
    selection = await resolvePublicBookingItems(db, body, service, professionalId);
  } catch (error) {
    if (error instanceof BookingSelectionError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
  const { jewelryId, variantId, jewelry, variant, bookingItems, bookedServices, serviceValue, jewelryValue } = selection;
  const grossValue = serviceValue + jewelryValue;
  const configuredDeposit = bookingItems.filter((item) => item.item_type === "service")
    .reduce((sum, item) => sum + Number(item.deposit_value || 0), 0);
  const serviceRulesSnapshot = bookingItems.filter((item) => item.item_type === "service").map((item) => item.service_rules_snapshot);
  const operationalRequirementsSnapshot = mergeOperationalRequirements(serviceRulesSnapshot.map((item) => item.operational_requirements));
  const publicClient = { birth_date: body.birth_date || null };
  const guardianProvided = Boolean(String(body.guardian_name || "").trim() && String(body.guardian_document || "").replace(/\D/g, ""));
  const clientRuleError = validateClientServiceRules({ rules: serviceRulesSnapshot, client: publicClient, appointmentDate: date, guardianProvided });
  if (clientRuleError) return res.status(400).json({ error: clientRuleError });
  const timingRuleError = validateAppointmentTimingRules({ rules: serviceRulesSnapshot, appointmentDate: date, appointmentTime: time });
  if (timingRuleError) return res.status(400).json({ error: timingRuleError });

  // Valida a composição completa antes de criar/alterar o cadastro da cliente.
  const durationMinutes = bookingItems.filter((item) => item.item_type === "service").reduce((sum, item) => sum + Number(item.duration_minutes || 0) * Number(item.quantity || 1), 0) || Number(service.duration_minutes || 40);
  const slotSelection = { service: { ...service, duration_minutes: durationMinutes,
    scheduling_interval_minutes: Math.max(0, ...serviceRulesSnapshot.map((rule) => Number(rule.scheduling_interval_minutes || 0))),
    minimum_advance_minutes: Math.max(0, ...serviceRulesSnapshot.map((rule) => Number(rule.minimum_advance_minutes || 0))) }, professionalId, date, publicBooking: true };
  const multiItemSlots = await availableBookingSlots(db, slotSelection);
  if (!multiItemSlots.some((slot) => slot.time === time)) {
    if (await repeatedBookingReceipt(db, req, res, body, bookingKey, null)) return;
    return res.status(409).json({ error: "O horário não está disponível para a duração total dos serviços selecionados.", code: "booking_slot_unavailable" });
  }
  const endTime = addMinutesToTime(time, durationMinutes);

  // Ciência das informações completas: obrigatória só nos serviços marcados
  // pela clínica. Não substitui o termo de consentimento formal, que continua
  // sendo exigido na conclusão do atendimento quando o serviço pede.
  const acknowledgedIds = parseAcknowledgedServiceIds(body.acknowledged_service_ids);
  const missingAcknowledgement = [...bookedServices.values()].find((item) => item.requires_acknowledgement && !acknowledgedIds.has(Number(item.id)));
  if (missingAcknowledgement) {
    return res.status(400).json({ error: `Confirme a leitura das informações de ${missingAcknowledgement.name} antes de enviar.`, code: "acknowledgement_required" });
  }
  const acknowledgedAt = new Date().toISOString();
  const publicAcknowledgements = [...bookedServices.values()]
    .filter((item) => acknowledgedIds.has(Number(item.id)))
    .map((item) => ({ service_id: Number(item.id), service_name: item.name, content_hash: serviceAcknowledgementHash(item), acknowledged_at: acknowledgedAt }));
  const serviceNames = [...bookedServices.values()].map((item) => item.name).join(", ") || service.name;

  // A clínica tem gateway configurado? A checagem é só uma leitura do cofre
  // (sem rede) e precisa acontecer ANTES da transação, porque decide duas
  // coisas: se o CPF é obrigatório nesta solicitação e se o intent nasce como
  // `manual` lá dentro ou como cobrança do Asaas aqui fora.
  //
  // Sem gateway, tudo segue exatamente como antes: comprovante por WhatsApp e
  // conferência manual. A maioria das clínicas opera assim.
  const gatewayAvailable = configuredDeposit > 0 && Boolean(await tenantClient(db));

  // O backend é a autoridade sobre o CPF: a tela valida para dar erro no campo,
  // mas quem garante o dado é aqui — a rota é pública e recebe qualquer corpo.
  const taxId = bookingTaxId({ value: body.cpf || body.tax_id, requiresOnlineCharge: false });
  if (!taxId.ok) return res.status(400).json({ error: taxId.error });

  const clientInput = {
    full_name: body.full_name,
    whatsapp: body.whatsapp,
    instagram: body.instagram || "",
    birth_date: body.birth_date || "",
    client_notes: body.notes || "",
    // Normalizado para dígitos: é o formato que o Asaas aceita e o que evita o
    // mesmo documento gravado de três jeitos conforme a máscara do formulário.
    tax_id: taxId.value,
    email: body.email || ""
  };
  let client;
  const referencePhoto = req.files?.reference_photo?.[0] ? `/api/private-files/${req.files.reference_photo[0].filename}` : "";
  const paymentProof = req.files?.payment_proof?.[0] ? `/api/private-files/${req.files.payment_proof[0].filename}` : "";

  // Joia reservada = peça física presa. Manda a cobrança ser PIX com janela
  // curta, para não segurar estoque contra um boleto de dois dias.
  const reservesStock = bookingItems.some((item) => item.item_type === "jewelry" && item.jewelry_id);

  // Agendamento público: agendamento, sinal, itens, reserva de estoque e
  // intenção de pagamento entram juntos ou não entram. Antes, quando a reserva
  // falhava, o código apagava na mão o que já tinha gravado — compensação que
  // deixava lixo se o próprio DELETE falhasse. Agora é o ROLLBACK que desfaz.
  let outcome;
  try {
    outcome = await db.transaction(async (tx) => {
      // Reenvios da mesma solicitação e pedidos para a mesma profissional
      // precisam esperar o commit anterior antes de conferir o horário.
      await tx.get("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`booking:${req.tenant.id}:${bookingKey}`]);
      const link = await getPublicBookingLink(tx, token, { lock: true, allowUsed: true });
      const repeated = await tx.get("SELECT id FROM appointments WHERE public_booking_key=?", [bookingKey]);
      if (repeated && (!link || link.appointment_id === repeated.id))
        return { appointmentId: repeated.id, paymentIntent: null, idempotent: true };
      if (link?.used_at) throw new BookingLinkError(409, "booking_link_used", "Este link de agendamento já foi utilizado.");
      const shared = await lockSharedSchedule(tx);
      const currentProfessional = await tx.get("SELECT id,active,whatsapp,phone FROM professionals WHERE id=? FOR UPDATE", [professionalId]);
      if (!currentProfessional?.active || !bookingWhatsapp(currentProfessional))
        throw new BookingSlotConflict("Este profissional não está disponível para agendamento online.");
      if((await pendingReviews(tx,professionalId,true)).length) throw new BookingSlotConflict("Profissional indisponível.");
      const currentSlots = await availableBookingSlots(tx, { ...slotSelection, shared });
      if (!currentSlots.some((slot) => slot.time === time)) {
        throw new BookingSlotConflict("O horário acabou de ser ocupado. Escolha outro horário disponível.");
      }
      await tx.get("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`booking-client:${req.tenant.id}:${String(body.whatsapp).replace(/\D/g, "")}`]);
      client = await upsertClient(tx, clientInput, { publicFlow: true });
      const price = await pricePublicPromotion(tx, {
        items: bookingItems, couponCode: body.coupon_code, clientId: client.id, forUpdate: true,
      });
      if (!price.valid) throw new CouponConflict(price.error);
      if (body.expected_total_cents !== undefined && Number(body.expected_total_cents) !== Math.round(price.final_amount * 100))
        throw new BookingPriceConflict(price);
      const totalValue = price.final_amount;
      const bookingDiscount = price.discount_amount;
      const depositValue = Math.min(configuredDeposit, totalValue);
      const remainingValue = Math.max(totalValue - depositValue, 0);
      const onlinePayment = depositValue > 0 && gatewayAvailable;
      if (onlinePayment && !taxId.value) {
        throw new CouponConflict(bookingTaxId({ value: taxId.value, requiresOnlineCharge: true }).error);
      }
      const lockedCoupon = price.coupon ? {
        coupon: price.coupon,
        snapshot: { ...price, coupon_discount_amount: price.coupon_discount, discount_amount: bookingDiscount },
      } : null;
      const result = await tx.run(
        `INSERT INTO appointments
          (client_id, professional_id, service_id, jewelry_id, jewelry_variant_id, procedure, description, piercing_region, appointment_date, appointment_time, end_time, duration_minutes, total_value, deposit_value, remaining_value, deposit_payment_method, remaining_payment_method, status, source, public_booking_key, notes, reference_photo_url, payment_proof_url, service_rules_snapshot, operational_requirements_snapshot, subtotal_value, service_value, jewelry_value, discount_value, coupon_id, coupon_code, coupon_snapshot, requires_whatsapp_confirmation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE) RETURNING id`,
        [
          client.id,
          professionalId,
          service.id,
          jewelryId,
          variantId,
          service.name,
          service.description || "",
          service.name,
          date,
          time,
          endTime,
          durationMinutes,
          totalValue,
          depositValue,
          remainingValue,
          "Pix",
          "Pix",
          WHATSAPP_PENDING,
          "public_booking",
          bookingKey,
          [body.notes || "", body.selected_color ? `Observação de cor: ${body.selected_color}` : ""].filter(Boolean).join("\n"),
          referencePhoto,
          paymentProof,
          JSON.stringify(serviceRulesSnapshot),
          JSON.stringify(operationalRequirementsSnapshot),
          grossValue,
          serviceValue,
          jewelryValue,
          bookingDiscount,
          lockedCoupon?.coupon?.id || null,
          lockedCoupon?.coupon?.code || null,
          lockedCoupon ? JSON.stringify(lockedCoupon.snapshot) : null
        ]
      );
      if (lockedCoupon?.coupon?.id) {
        // O uso guarda só o desconto do CUPOM (como a venda faz): o relatório
        // de Cupons soma esta coluna, e somar a promoção junto inflaria o
        // "desconto concedido" pelo cupom.
        await tx.run(
          `INSERT INTO coupon_usages (coupon_id, client_id, appointment_id, original_amount, discount_amount, final_amount)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [lockedCoupon.coupon.id, client.id, result.returnedId, grossValue, lockedCoupon.snapshot.coupon_discount_amount, totalValue]
        );
      }
      await tx.run("UPDATE appointments SET deposit_expected_value=?, public_acknowledgements=?::jsonb WHERE id=?", [depositValue, JSON.stringify(publicAcknowledgements), result.returnedId]);
      if (depositValue > 0) {
        await tx.run(
          "INSERT INTO payments (appointment_id, client_id, amount, payment_type, method, status, paid_at) VALUES (?, ?, ?, 'sinal', 'Pix', 'pendente', ?)",
          [result.returnedId, client.id, depositValue, `${date}T${time}:00`]
        );
      }
      await recordPromotionUses(tx, price.promotions, { clientId: client.id, appointmentId: result.returnedId });
      for (const item of bookingItems) {
        await tx.run(
          `INSERT INTO appointment_items
            (appointment_id, service_id, jewelry_id, jewelry_variant_id, quantity, procedure_price, jewelry_unit_price, duration_minutes, subtotal, notes, service_rules_snapshot)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            result.returnedId, item.service_id || null, item.jewelry_id || null, item.jewelry_variant_id || null,
            item.quantity, item.item_type === "service" ? item.unit_price : 0,
            item.item_type === "jewelry" ? item.unit_price : 0, item.duration_minutes || 0,
            item.unit_price * item.quantity, item.notes || "", JSON.stringify(item.service_rules_snapshot || {})
          ]
        );
      }
      try {
        // reserveAppointmentItems abre a própria transação (BEGIN/COMMIT
        // legado): aninhada aqui ela vira SAVEPOINT, então não fecha esta.
        await reserveAppointmentItems(tx, {
          appointmentId: result.returnedId,
          clientId: client.id,
          reservationKey: bookingKey,
          items: bookingItems,
          minutes: 30
        });
      } catch (error) {
        throw new ReservationConflict(error.message);
      }
      // Com gateway configurado o intent NÃO nasce aqui: quem o cria é o
      // `createAppointmentDepositCharge`, depois da transação, porque ele
      // precisa falar com o Asaas e chamada de rede não pode rodar dentro de
      // uma transação aberta (seguraria o lock das reservas pelo tempo do
      // round-trip, e um timeout do gateway desfaria o agendamento inteiro).
      const intent =
        depositValue > 0 && !onlinePayment
          ? await createPaymentIntent(tx, {
              appointmentId: result.returnedId,
              clientId: client.id,
              amount: depositValue,
              provider: "manual",
              idempotencyKey: `booking:${bookingKey}:deposit`
            })
          : null;
      if (link) {
        const consumed = await tx.get(
          `UPDATE public_booking_links SET used_at=clock_timestamp(),appointment_id=?
           WHERE id=? AND used_at IS NULL AND expires_at>clock_timestamp() RETURNING id`,
          [result.returnedId, link.id],
        );
        if (!consumed) throw new BookingLinkError(410, "booking_link_expired", "Este link de agendamento expirou.");
      }
      await registerPrivateFiles(tx, Object.values(req.files || {}).flat(), "public_booking", result.returnedId);
      return { appointmentId: result.returnedId, paymentIntent: intent, onlinePayment, depositValue };
    });
  } catch (error) {
    if (error instanceof BookingPriceConflict) return res.status(409).json({ error: error.message, code: "catalog_price_changed", quote: error.quote });
    if (error instanceof BookingSlotConflict) return res.status(409).json({ error: error.message, code: "booking_slot_unavailable" });
    if (error instanceof ReservationConflict) return res.status(409).json({ error: error.message });
    if (error instanceof CouponConflict) return res.status(400).json({ valid: false, error: error.message });
    throw error;
  }
  const { appointmentId, onlinePayment, depositValue } = outcome;
  if (outcome.idempotent) {
    if (await repeatedBookingReceipt(db, req, res, body, bookingKey, appointmentId)) return;
    return res.status(409).json({ error: "Agendamento indisponível." });
  }
  let paymentIntent = outcome.paymentIntent;

  // Cobrança online FORA da transação, e best-effort.
  //
  // O agendamento já está gravado e as joias já estão reservadas: uma falha do
  // Asaas a esta altura não pode desfazer nada disso. O serviço devolve o
  // intent vivo com `online_payment_available: false` e a clínica cobra pelo
  // caminho manual de sempre — trocar o agendamento de um cliente por uma
  // indisponibilidade do gateway seria péssimo negócio.
  if (onlinePayment) {
    try {
      paymentIntent = await createAppointmentDepositCharge(db, {
        appointmentId,
        clientId: client.id,
        amount: depositValue,
        description: `Sinal - ${service.name}`,
        // Mesma chave do caminho manual: o reenvio do formulário (F5, clique
        // duplo) reaproveita o intent em vez de emitir uma segunda fatura.
        idempotencyKey: `booking:${bookingKey}:deposit`,
        reservesStock
      });
    } catch (error) {
      console.error(`[Asaas] sinal do agendamento ${appointmentId}: ${error.message}`);
      paymentIntent = null;
    }
  }

  const appointment = await listAppointments(db, "WHERE a.id = ?", [appointmentId]).then((rows) => rows[0]);
  // Fila de notificações fica FORA da transação: é entrega best-effort e não
  // pode fazer o agendamento já confirmado voltar atrás.
  await queueProfessionalBookingNotification(db, {
    appointmentId,
    professionalId,
    client,
    // A mensagem à profissional lista todos os serviços pedidos, não só o primeiro.
    service: { ...service, name: serviceNames },
    appointment,
    storeName: await getStoreName(db, req.tenant?.name)
  });
  await scheduleAppointmentClientAutomations(db, appointmentId);
  res.status(201).json(bookingReceipt({
    appointment, body, professional, intent: paymentIntent, storeName: await getStoreName(db, req.tenant.name),
    items: bookingItems, services: serviceNames,
    jewelry: jewelry ? [jewelry.name, variant?.variation_name].filter(Boolean).join(" · ") : "",
  }));
}));

export default router;
