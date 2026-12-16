// Teste de ENDPOINT do fluxo completo de uma clínica (happy path do começo ao fim).
// Cria uma clínica própria (createTenant), executa o fluxo de negócio inteiro
// e limpa tudo no final (deleteTenant). Bate contra o servidor de produção
// subido pelo run-suite.mjs (auth real por token + header X-Tenant).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { requestWithClinicalFixture as req, createTenant, loginTenant, platformLogin, deleteTenant } from "./helpers.mjs";
import { withTenantSchema } from "../src/db/tenantSession.js";
import { localDate } from "../src/services/utils.js";

// Estado compartilhado entre os passos do fluxo (montado no before).
const ctx = {
  slug: null,
  token: null,
  tenant: null,
  platformToken: null,
  clientId: null,
  serviceId: null,
  procedureId: null,
  professionalId: null,
  jewelryId: null,
  jewelryVariant: null,
  publicJewelryId: null,
  appointmentId: null,
  publicAppointmentId: null,
  busyAppointmentId: null,
};

// Datas: usa amanhã para o agendamento (evita conflito com "hoje" em rankings).
// Data LOCAL da clínica (America/Sao_Paulo), a mesma que o servidor usa nos
// filtros do mês: em UTC, entre 21h e 24h o teste já caía no dia seguinte e a
// despesa criada "hoje" ficava fora do mês do financeiro.
const HOJE = localDate();
const tomorrow = localDate(new Date(Date.now() + 86400000));
const AMANHA = tomorrow.slice(0, 7) === HOJE.slice(0, 7) ? tomorrow : HOJE;

function nextDateForWeekday(weekday, offsetDays = 1) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  while (date.getDay() !== weekday) date.setDate(date.getDate() + 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// Wrapper que injeta token + tenant automaticamente nas chamadas autenticadas.
function api(path, opts = {}) {
  return req(path, { token: ctx.token, tenant: ctx.slug, ...opts });
}

async function ensureBookingReadyForTests() {
  await api(`/professionals/${ctx.professionalId}`, {
    method: "PATCH",
    body: { service_ids: [ctx.serviceId], active: true },
  });
  await api("/availability/generate-weekly", {
    method: "POST",
    body: {
      professional_id: ctx.professionalId,
      weekdays: [1, 2, 3, 4, 5, 6],
      start_time: "09:00",
      end_time: "18:00",
      lunch_start: "12:00",
      lunch_end: "13:00",
      duration_minutes: 40,
      buffer_minutes: 10,
    },
  });
}

before(async () => {
  const created = await createTenant("qaflow");
  ctx.slug = created.slug;
  ctx.tenant = created.tenant;
  const login = await loginTenant(created.slug, created.adminEmail, created.adminPassword);
  ctx.token = login.token;
  ctx.platformToken = await platformLogin();
});

after(async () => {
  if (ctx.platformToken && ctx.tenant?.id) {
    await deleteTenant(ctx.platformToken, ctx.tenant.id, ctx.slug);
  }
});

// 1) Login já foi feito no before; confirmamos que temos token e role admin.
test("1. login do admin retorna token e role admin", async () => {
  assert.ok(ctx.token, "token deve existir após login");
  const login = await loginTenant(ctx.slug, `admin@${ctx.slug}.test`, "SenhaForte123");
  assert.equal(login.user.role, "admin");
  assert.equal(login.tenant.slug, ctx.slug);
});

test("1b. planos e identidade da loja carregam tenant proprio", async () => {
  const plans = await req("/plans");
  assert.equal(plans.status, 200, JSON.stringify(plans.json));
  assert.ok(plans.json.plans.some((plan) => plan.code === "profissional" && Number(plan.price_cents) === 6990), "plano profissional deve existir com preco correto");

  const identity = await api("/store-identity");
  assert.equal(identity.status, 200, JSON.stringify(identity.json));
  assert.equal(identity.json.tenant.slug, ctx.slug);
  assert.equal(identity.json.identity.store_name, `Clinica ${ctx.slug}`);
  assert.equal(identity.json.subscription.plan_code, "profissional");
  assert.equal(identity.json.subscription.status, "trial_active");
  assert.ok(identity.json.subscription.trial_ends_at, "trial deve ter data final");
  assert.notEqual(identity.json.identity.store_name, "Aura Clinic", "novo tenant nao deve usar Aura Clinic como nome da loja");
});

test("1c. cofre do WhatsApp oficial mascara token e valida configuração", async () => {
  const initial = await api("/integrations/whatsapp");
  assert.equal(initial.status, 200, JSON.stringify(initial.json));
  assert.equal(initial.json.configured, false);

  const invalid = await api("/integrations/whatsapp", {
    method: "PUT",
    body: { phone_number_id: "numero-invalido" }
  });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.json));

  const saved = await api("/integrations/whatsapp", {
    method: "PUT",
    body: {
      access_token: "token-de-teste-comprido-o-suficiente-para-o-cofre",
      phone_number_id: "123456789012345",
      business_account_id: "987654321",
      enabled: false
    }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.configured, true);
  assert.equal(saved.json.enabled, false);
  assert.equal(saved.json.phone_number_id, "123456789012345");
  assert.ok(saved.json.secret_hint?.startsWith("••••"));
  assert.equal(Object.hasOwn(saved.json, "access_token"), false, "token nunca pode sair do cofre");
});

// 2) Cliente: cadastra e confere na listagem.
test("2. cadastra cliente e ele aparece na listagem", async () => {
  const create = await api("/clients", {
    method: "POST",
    body: { full_name: "Maria Teste", whatsapp: "11999990001", instagram: "@maria", birth_date: "1995-03-10" },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.ok(create.json.id, "cliente criado deve ter id");
  assert.equal(create.json.full_name, "Maria Teste");
  ctx.clientId = create.json.id;

  const list = await api("/clients");
  assert.equal(list.status, 200);
  const found = list.json.find((c) => c.id === ctx.clientId);
  assert.ok(found, "cliente deve aparecer na listagem");
  assert.equal(found.full_name, "Maria Teste");
  assert.equal(found.whatsapp, "11999990001");
});

// 3a) Serviço.
test("3a. cadastra serviço e confere na listagem", async () => {
  const create = await api("/services", {
    method: "POST",
    body: { name: "Perfuração de orelha", duration_minutes: 30, price: 120, deposit_value: 40, postcare_enabled: true, postcare_days: [7, 15, 30] },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(create.json.name, "Perfuração de orelha");
  assert.equal(Number(create.json.price), 120);
  ctx.serviceId = create.json.id;

  const list = await api("/services");
  assert.equal(list.status, 200);
  assert.ok(list.json.some((s) => s.id === ctx.serviceId), "serviço deve aparecer");
});

// 3b) Tipo de atendimento: cadastro unificado em /api/services.
test("3b. cadastro de procedimento vive em /services e o alias antigo só lê", async () => {
  // A escrita em /api/procedures foi aposentada: responde 410 e aponta o
  // caminho novo, em vez de aceitar um segundo cadastro paralelo.
  const retirado = await api("/procedures", {
    method: "POST",
    body: { name: "Lóbulo simples", service_id: ctx.serviceId, body_area: "Orelha", price: 100, duration_minutes: 20 },
  });
  assert.equal(retirado.status, 410, JSON.stringify(retirado.json));
  assert.match(retirado.json.error, /\/api\/services/);

  const create = await api("/services", {
    method: "POST",
    body: { name: "Lóbulo simples", body_area: "Orelha", price: 100, duration_minutes: 20 },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(create.json.name, "Lóbulo simples");
  ctx.procedureId = create.json.id;

  // O alias histórico continua respondendo em leitura, sem o registro novo.
  const list = await api("/procedures");
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.json), "o alias antigo devolve array puro");

  const servicos = await api("/services");
  assert.ok(servicos.json.some((item) => item.id === ctx.procedureId), "tipo de atendimento deve aparecer em /services");
});

// 3c) Profissional.
test("3c. cadastra profissional", async () => {
  const create = await api("/professionals", {
    method: "POST",
    body: { name: "Ana Piercer", specialty: "Body piercing", phone: "11977776666", whatsapp: "+5511977776666" },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(create.json.name, "Ana Piercer");
  assert.equal(create.json.active, 1);
  ctx.professionalId = create.json.id;
});

// 3d) Disponibilidade: o provisionamento não semeia availability, então a
// listagem vem vazia e um PATCH em id inexistente deve dar 404.
test("3d. disponibilidade lista vazia e PATCH inexistente dá 404", async () => {
  const list = await api("/availability");
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.json), "availability deve ser array");
  assert.equal(list.json.length, 0, "sem seed de disponibilidade, lista deve vir vazia");

  const patch = await api("/availability/999999", {
    method: "PATCH",
    body: { start_time: "08:00", end_time: "17:00" },
  });
  assert.equal(patch.status, 404, "PATCH em disponibilidade inexistente deve dar 404");
});

test("3e. readiness exige vinculo e agenda semanal; depois fica pronto", async () => {
  const initial = await api("/booking/readiness");
  assert.equal(initial.status, 200);
  assert.equal(initial.json.ready, false);
  assert.ok(initial.json.missing.includes("Configurar horários"));
  assert.ok(initial.json.missing.includes("Vincular serviços aos profissionais"));

  const linkProfessional = await api(`/professionals/${ctx.professionalId}`, {
    method: "PATCH",
    body: { service_ids: [ctx.serviceId], active: true },
  });
  assert.equal(linkProfessional.status, 200, JSON.stringify(linkProfessional.json));
  assert.deepEqual(linkProfessional.json.service_ids, [ctx.serviceId]);

  const deactivate = await api(`/professionals/${ctx.professionalId}`, {
    method: "PATCH",
    body: { active: false },
  });
  assert.equal(deactivate.status, 200, JSON.stringify(deactivate.json));
  assert.equal(deactivate.json.active, 0);

  const reactivate = await api(`/professionals/${ctx.professionalId}`, {
    method: "PATCH",
    body: { active: true },
  });
  assert.equal(reactivate.status, 200, JSON.stringify(reactivate.json));
  assert.equal(reactivate.json.active, 1);

  const generated = await api("/availability/generate-weekly", {
    method: "POST",
    body: {
      professional_id: ctx.professionalId,
      weekdays: [1, 2, 3, 4, 5, 6],
      start_time: "09:00",
      end_time: "18:00",
      lunch_start: "12:00",
      lunch_end: "13:00",
      duration_minutes: 40,
      buffer_minutes: 10,
    },
  });
  assert.equal(generated.status, 201, JSON.stringify(generated.json));
  assert.equal(generated.json.length, 7);
  assert.equal(generated.json.find((day) => Number(day.weekday) === 0)?.is_active, 0);
  assert.equal(generated.json.find((day) => Number(day.weekday) === 6)?.is_active, 1);

  const ready = await api("/booking/readiness");
  assert.equal(ready.status, 200);
  // `ready` exige o checklist inteiro, inclusive itens opcionais (primeiro
  // produto, primeiro termo) que este fluxo não configura. O que a etapa
  // essencial (serviço, profissional, vínculo, agenda semanal) garante é
  // `essentials_ready`.
  assert.equal(ready.json.essentials_ready, true, JSON.stringify(ready.json));

  const config = await api("/booking/config");
  assert.equal(config.status, 200, JSON.stringify(config.json));
  const linkedProfessional = config.json.professionals.find((item) => Number(item.id) === Number(ctx.professionalId));
  assert.ok(linkedProfessional, "profissional vinculado deve aparecer no agendamento publico");
  assert.ok(linkedProfessional.service_ids.map(Number).includes(Number(ctx.serviceId)), "config publico deve informar service_ids do profissional");

  const publicConfigByQuery = await req(`/booking/config?t=${ctx.slug}`);
  assert.equal(publicConfigByQuery.status, 200, JSON.stringify(publicConfigByQuery.json));
  assert.ok(publicConfigByQuery.json.services.some((item) => Number(item.id) === Number(ctx.serviceId)), "link publico deve resolver tenant por query string");
});

test("3g. agenda publica gera slots reais, respeita almoco, domingo, bloqueios e ocupados", async () => {
  await ensureBookingReadyForTests();
  const monday = nextDateForWeekday(1, 8);
  const mondaySlots = await api(`/booking/slots?service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${monday}`);
  assert.equal(mondaySlots.status, 200, JSON.stringify(mondaySlots.json));
  assert.ok(mondaySlots.json.slots.some((slot) => slot.time === "09:00"), "deve exibir inicio do expediente");
  assert.ok(!mondaySlots.json.slots.some((slot) => slot.time >= "12:00" && slot.time < "13:00"), "nao deve exibir horarios no almoco");

  const publicMondaySlots = await req(`/booking/slots?t=${ctx.slug}&service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${monday}`);
  assert.equal(publicMondaySlots.status, 200, JSON.stringify(publicMondaySlots.json));
  assert.ok(publicMondaySlots.json.slots.length > 0, "horarios publicos devem carregar sem header X-Tenant quando o link informa ?t=");

  const sunday = nextDateForWeekday(0, 8);
  const closedSunday = await api(`/booking/slots?service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${sunday}`);
  assert.equal(closedSunday.status, 200, JSON.stringify(closedSunday.json));
  assert.equal(closedSunday.json.slots.length, 0, "domingo deve iniciar indisponivel");

  const specialSunday = await api("/schedule-blocks", {
    method: "POST",
    body: {
      professional_id: ctx.professionalId,
      block_type: "special_hours",
      reason: "Domingo especial",
      start_datetime: `${sunday}T10:00`,
      end_datetime: `${sunday}T12:00`,
      duration_minutes: 30,
      buffer_minutes: 10,
    },
  });
  assert.equal(specialSunday.status, 201, JSON.stringify(specialSunday.json));
  const openSunday = await api(`/booking/slots?service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${sunday}`);
  assert.equal(openSunday.status, 200, JSON.stringify(openSunday.json));
  assert.ok(openSunday.json.slots.some((slot) => slot.time === "10:00"), "horario especial deve liberar domingo");

  const blockedDate = nextDateForWeekday(1, 15);
  const blocked = await api("/schedule-blocks", {
    method: "POST",
    body: {
      professional_id: ctx.professionalId,
      block_type: "unavailable",
      reason: "Folga",
      start_datetime: `${blockedDate}T00:00`,
      end_datetime: `${blockedDate}T23:59`,
      is_full_day: true,
    },
  });
  assert.equal(blocked.status, 201, JSON.stringify(blocked.json));
  const blockedSlots = await api(`/booking/slots?service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${blockedDate}`);
  assert.equal(blockedSlots.status, 200, JSON.stringify(blockedSlots.json));
  assert.equal(blockedSlots.json.slots.length, 0, "data bloqueada nao deve gerar horarios");

  const busyDate = nextDateForWeekday(2, 15);
  const busyAppointment = await api("/appointments", {
    method: "POST",
    body: {
      client_id: ctx.clientId,
      full_name: "Maria Teste",
      whatsapp: "11999990001",
      professional_id: ctx.professionalId,
      service_id: ctx.serviceId,
      procedure: "Teste de agenda",
      piercing_region: "Orelha",
      appointment_date: busyDate,
      appointment_time: "09:00",
      total_value: 120,
      deposit_value: 0,
      deposit_payment_method: "Pix",
      remaining_payment_method: "Pix",
      status: "confirmado",
    },
  });
  assert.equal(busyAppointment.status, 201, JSON.stringify(busyAppointment.json));
  ctx.busyAppointmentId = busyAppointment.json.id;
  const busySlots = await api(`/booking/slots?service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${busyDate}`);
  assert.equal(busySlots.status, 200, JSON.stringify(busySlots.json));
  assert.ok(!busySlots.json.slots.some((slot) => slot.time === "09:00"), "horario ocupado nao deve aparecer");

  const canceled = await api(`/appointments/${ctx.busyAppointmentId}/cancel`, {
    method: "POST",
    body: { resolution: "no_payment", reason: "Cancelamento QA para liberar horário" },
  });
  assert.equal(canceled.status, 200, JSON.stringify(canceled.json));
  assert.equal(canceled.json.appointment?.status, "cancelado");
  assert.equal(Number(canceled.json.appointment?.remaining_value), 0);
  const releasedSlots = await api(`/booking/slots?service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${busyDate}`);
  assert.equal(releasedSlots.status, 200, JSON.stringify(releasedSlots.json));
  assert.ok(releasedSlots.json.slots.some((slot) => slot.time === "09:00"), "cancelamento deve liberar o horario publico");
});

test("3h. agendamento publico aguarda validação pelo WhatsApp, evita duplicidade e gera notificacao", async () => {
  await ensureBookingReadyForTests();
  const publicJewelry = await api("/jewelry", {
    method: "POST",
    body: {
      name: "Argola Publica QA",
      category: "Argolas",
      material: "Titânio",
      color: "Natural",
      quantity: 3,
      sale_value: 90,
      is_catalog_active: true,
      is_published: true,
      virtual_store_active: true,
    },
  });
  assert.equal(publicJewelry.status, 201, JSON.stringify(publicJewelry.json));
  ctx.publicJewelryId = publicJewelry.json.id;
  const publicVariantId = publicJewelry.json.variants[0].id;
  const sunday = nextDateForWeekday(0, 8);
  await api("/schedule-blocks", {
    method: "POST",
    body: {
      professional_id: ctx.professionalId,
      block_type: "special_hours",
      reason: "Domingo especial para agendamento publico",
      start_datetime: `${sunday}T10:00`,
      end_datetime: `${sunday}T12:00`,
      duration_minutes: 30,
      buffer_minutes: 10,
    },
  });
  const idempotency = `qa-public-${ctx.slug}`;
  const body = {
    service_id: ctx.serviceId,
    professional_id: ctx.professionalId,
    appointment_date: sunday,
    appointment_time: "10:40",
    full_name: "Cliente Publico QA",
    whatsapp: "11988887777",
    instagram: "@publicoqa",
    jewelry_id: ctx.publicJewelryId,
    jewelry_variant_id: publicVariantId,
    selected_color: "Natural",
    notes: "Solicitacao criada pelo link publico",
    idempotency_key: idempotency
  };
  const create = await req(`/booking/requests?t=${ctx.slug}`, { method: "POST", body });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(create.json.status, "awaiting_whatsapp_confirmation");
  assert.equal(create.json.source, "public_booking");
  assert.equal(Number(create.json.deposit_value), 40);
  assert.equal(Number(create.json.jewelry_id), Number(ctx.publicJewelryId));
  assert.equal(Number(create.json.jewelry_variant_id), Number(publicVariantId));
  assert.equal(Number(create.json.total_value), 210, "total publico deve somar servico 120 + joia 90");
  assert.ok(create.json.professional_whatsapp_url.includes("wa.me"), "retorno deve trazer link para enviar comprovante");
  ctx.publicAppointmentId = create.json.id;

  const duplicate = await req(`/booking/requests?t=${ctx.slug}`, { method: "POST", body });
  assert.equal(duplicate.status, 200, JSON.stringify(duplicate.json));
  assert.equal(duplicate.json.id, ctx.publicAppointmentId);
  assert.equal(duplicate.json.idempotent, true);

  // --- CPF do agendamento público -----------------------------------------
  //
  // O formulário passou a coletar CPF porque o Asaas recusa criar o pagador sem
  // ele — e sem pagador não existe link de sinal. A regra tem dois lados, e os
  // dois importam: documento errado nunca entra em `clients.tax_id` (o erro só
  // apareceria na primeira cobrança daquele cliente), mas documento AUSENTE não
  // pode bloquear quem agenda numa clínica sem gateway, que é a maioria.
  const bookingConfig = await req(`/booking/config?t=${ctx.slug}`);
  assert.equal(bookingConfig.status, 200, JSON.stringify(bookingConfig.json));
  assert.equal(bookingConfig.json.payment.gateway_enabled, false, "clinica de teste nao tem Asaas configurado");
  // A solicitação acima foi criada SEM CPF e passou: é a prova do lado permissivo.
  assert.equal(create.status, 201);

  const livres = await req(`/booking/slots?t=${ctx.slug}&service_id=${ctx.serviceId}&professional_id=${ctx.professionalId}&date=${sunday}`);
  const horarioLivre = livres.json.slots?.[0]?.time;
  assert.ok(horarioLivre, `precisa sobrar horario para os testes de CPF: ${JSON.stringify(livres.json)}`);

  // Sem joia: estas solicitações são sobre o CPF, e reservar estoque aqui
  // mudaria a contagem que os testes de inventário conferem mais adiante.
  const bodySemJoia = { ...body };
  delete bodySemJoia.jewelry_id;
  delete bodySemJoia.jewelry_variant_id;
  delete bodySemJoia.selected_color;

  const cpfInvalido = await req(`/booking/requests?t=${ctx.slug}`, {
    method: "POST",
    body: { ...bodySemJoia, appointment_time: horarioLivre, idempotency_key: `${idempotency}-cpf-invalido`, cpf: "111.111.111-11" }
  });
  assert.equal(cpfInvalido.status, 400, JSON.stringify(cpfInvalido.json));
  assert.match(cpfInvalido.json.error, /CPF inválido/);

  // Mesmo WhatsApp da solicitação anterior: `upsertClient` casa por telefone e
  // cai no UPDATE. É o caminho que mais importa — é nele que o CPF poderia
  // simplesmente não ser gravado sem ninguém perceber.
  const comCpf = await req(`/booking/requests?t=${ctx.slug}`, {
    method: "POST",
    body: {
      ...bodySemJoia,
      appointment_time: horarioLivre,
      idempotency_key: `${idempotency}-cpf`,
      cpf: "529.982.247-25",
      email: "cpf@qa.local"
    }
  });
  assert.equal(comCpf.status, 201, JSON.stringify(comCpf.json));

  const clientesComCpf = await api("/clients?search=11988887777");
  const clienteComCpf = (clientesComCpf.json.items || clientesComCpf.json).find((item) => item.whatsapp === "11988887777");
  assert.ok(clienteComCpf, "cliente do agendamento com CPF deve existir");
  // Só dígitos: é o formato que o gateway aceita e o que evita o mesmo
  // documento gravado de três jeitos conforme a máscara do formulário.
  assert.equal(clienteComCpf.tax_id, "52998224725");
  assert.equal(clienteComCpf.email, "cpf@qa.local");

  const pending = await api("/appointments?status=pendente");
  assert.equal(pending.status, 200, JSON.stringify(pending.json));
  assert.ok(pending.json.some((item) => Number(item.id) === Number(ctx.publicAppointmentId)), "solicitacao publica deve aparecer como pendente");

  const allAppointments = await api("/appointments");
  assert.equal(allAppointments.status, 200, JSON.stringify(allAppointments.json));
  assert.ok(allAppointments.json.some((item) => Number(item.id) === Number(ctx.publicAppointmentId)), "solicitacao publica deve aparecer na agenda/listagem");

  const notifications = await api("/notifications");
  assert.equal(notifications.status, 200, JSON.stringify(notifications.json));
  const notification = notifications.json.find((item) => Number(item.appointment_id) === Number(ctx.publicAppointmentId) && item.template === "professional_new_public_booking");
  assert.ok(notification, "deve criar notificacao para profissional");
  assert.ok(notification.message.includes("Cliente Publico QA"));
  assert.ok(notification.whatsapp_link.includes("wa.me"));

  const dashboard = await api("/dashboard");
  assert.equal(dashboard.status, 200, JSON.stringify(dashboard.json));
  assert.ok(dashboard.json.adminDashboard.appointmentAlerts.some((item) => item.appointment_id === ctx.publicAppointmentId && item.type === "public-pending"), "dashboard deve listar alerta de solicitacao publica");

  const alerts = await api("/alerts");
  assert.equal(alerts.status, 200, JSON.stringify(alerts.json));
  assert.ok(alerts.json.items.some((item) => item.id === `appointment-public-${ctx.publicAppointmentId}`), "central de alertas deve listar solicitacao publica");
});

test("3f. cria termo digital sem agendamento vinculado", async () => {
  const create = await api("/digital-terms", {
    method: "POST",
    body: {
      client_id: ctx.clientId,
      full_name: "Maria Teste",
      document_number: "123456789",
      whatsapp: "11999990001",
      procedure: "Anamnese avulsa",
      piercing_region: "Orelha",
      orientations_confirmed: true,
      health_declaration: "Sem alergias",
      signature_data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGPgEpHjEpFjgFAABk4A8Z5vd+AAAAAASUVORK5CYII=",
      form_data: { health_history: { diabetes: false } },
    },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.ok(create.json.id, "termo sem agendamento deve ter id");
  assert.equal(create.json.appointment_id, null);
});

// 4a) Joia: cadastra com quantidade inicial (POST /jewelry → 201).
test("4a. cadastra joia com estoque inicial", async () => {
  const create = await api("/jewelry", {
    method: "POST",
    body: {
      name: "Labret Titânio Zircônia",
      category: "Labret",
      material: "Titânio",
      color: "Prata",
      quantity: 10,
      cost_value: 15,
      sale_value: 60,
      low_stock_threshold: 3,
      critical_stock_threshold: 1,
    },
  });

  assert.equal(create.status, 201, `POST /jewelry deveria criar a joia. Resposta: ${JSON.stringify(create.json)}`);
  ctx.jewelryId = create.json.id;
  ctx.jewelryVariant = create.json.variants[0];
  assert.ok(create.json.id, "joia deve ter id");
  // A quantidade agregada vem das variações (variantFromLegacy criou 1 variação).
  assert.equal(Number(create.json.quantity), 10, "quantidade agregada da joia deve ser 10");
  const list = await api("/jewelry");
  assert.equal(list.status, 200);
  assert.ok(list.json.some((j) => j.id === ctx.jewelryId), "joia deve aparecer na listagem");

  const duplicateAuto = await api("/jewelry", {
    method: "POST",
    body: {
      name: "Labret Titânio Zircônia Reserva",
      category: "Labret",
      material: "Titânio",
      color: "Prata",
      variants: [{
        sku: create.json.variants[0].sku,
        material: "Titânio",
        color: "Prata",
        thickness: "1.2mm",
        length: "8mm",
        quantity: 1,
        sale_value: 65,
      }],
    },
  });
  assert.equal(duplicateAuto.status, 201, `SKU automatico duplicado deve ser regenerado. Resposta: ${JSON.stringify(duplicateAuto.json)}`);
  assert.notEqual(duplicateAuto.json.sku, create.json.sku, "SKU principal automatico deve ser unico");
  assert.notEqual(duplicateAuto.json.variants[0].sku, create.json.variants[0].sku, "SKU da variacao automatica deve ser unico");
  ctx.extraJewelryId = duplicateAuto.json.id;
});

test("4a2. edição aceita saldo positivo e zero, mas rejeita estoque negativo", async () => {
  const withQuantity = (quantity) => ({ ...ctx.jewelryVariant, quantity });

  const five = await api(`/jewelry/${ctx.jewelryId}`, {
    method: "PATCH",
    body: { variants: [withQuantity(5)] },
  });
  assert.equal(five.status, 200, JSON.stringify(five.json));

  const decrease = await api(`/jewelry/${ctx.jewelryId}`, {
    method: "PATCH",
    body: { variants: [withQuantity(3)] },
  });
  assert.equal(decrease.status, 200, JSON.stringify(decrease.json));
  assert.equal(Number(decrease.json.variants[0].quantity), 3, "estoque 5 para 3 deve ser permitido");

  const one = await api(`/jewelry/${ctx.jewelryId}`, {
    method: "PATCH",
    body: { variants: [withQuantity(1)] },
  });
  assert.equal(one.status, 200, JSON.stringify(one.json));

  const zero = await api(`/jewelry/${ctx.jewelryId}`, {
    method: "PATCH",
    body: { variants: [withQuantity(0)] },
  });
  assert.equal(zero.status, 200, JSON.stringify(zero.json));
  assert.equal(Number(zero.json.variants[0].quantity), 0, "estoque 1 para zero deve ser permitido");

  for (const quantity of [-1, -10]) {
    const rejected = await api(`/jewelry/${ctx.jewelryId}`, {
      method: "PATCH",
      body: { quantity },
    });
    assert.equal(rejected.status, 400, `quantity ${quantity} deve ser rejeitada pela API`);
    assert.match(rejected.json.error, /não pode ser negativa/i);
  }

  const restore = await api(`/jewelry/${ctx.jewelryId}`, {
    method: "PATCH",
    body: { variants: [withQuantity(10)] },
  });
  assert.equal(restore.status, 200, JSON.stringify(restore.json));
  assert.equal(Number(restore.json.quantity), 10);
  ctx.jewelryVariant = restore.json.variants[0];
});

// 4b) Movimento de estoque no nível de produto (POST /jewelry/:id/movements).
test("4b. registra movimento de estoque (Entrada) e confere quantidade", async () => {
  const mov = await api(`/jewelry/${ctx.jewelryId}/movements`, {
    method: "POST",
    body: { movement_type: "Entrada", quantity: 5, notes: "Reposição QA" },
  });
  assert.equal(mov.status, 200, JSON.stringify(mov.json));
  assert.ok(mov.json.ok, "resposta do movimento deve ter ok=true");
  assert.equal(Number(mov.json.jewelry.quantity), 15, "quantidade do produto deve ir de 10 para 15");

  const movements = await api(`/jewelry/${ctx.jewelryId}/movements`);
  assert.equal(movements.status, 200);
  assert.ok(movements.json.some((m) => m.movement_type === "Entrada" && Number(m.quantity) === 5), "movimento deve ser listado");
});

// 5) Agendamento: liga cliente + profissional + serviço, com data/hora/valores.
test("4c. calcula preços de variações em centavos e normaliza comprimento", async () => {
  const create = await api("/jewelry", {
    method: "POST",
    body: {
      name: "Labret Precificacao QA",
      category: "Labret",
      material: "Titânio",
      color: "Natural",
      is_catalog_active: true,
      is_published: true,
      virtual_store_active: true,
      images: [
        { image_url: "/uploads/labret-principal.png", alt_text: "Labret principal", is_primary: true, sort_order: 1 },
        { image_url: "/uploads/labret-detalhe.png", alt_text: "Labret detalhe", sort_order: 2 }
      ],
      variants: [
        { material: "Titânio ASTM F136", color: "Natural", length: "08 mm", thickness: "1.2mm", cost_value: 50, allocated_freight: 5, additional_cost: 0, price_multiplier: 3, price_rounding_mode: "exact", quantity: 2 },
        { material: "Titânio ASTM F136", color: "Natural", length: "40mm", thickness: "1.2mm", cost_value: 69.9, price_multiplier: 4, price_rounding_mode: "exact", quantity: 1 },
        { material: "Titânio ASTM F136", color: "Natural", length: "", thickness: "1.2mm", cost_value: 50, price_multiplier: 3, price_rounding_mode: "end_90", sale_value: 169.9, price_manually_overridden: true, quantity: 1 },
        { material: "Titânio ASTM F136", color: "Natural", length: "10mm", thickness: "1.2mm", sale_value: 209.7, price_multiplier: 3, price_rounding_mode: "exact", price_manually_overridden: true, estimate_cost_from_sale: true, quantity: 1, images: [{ image_url: "/uploads/labret-10mm.png", is_primary: true }] }
      ]
    }
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  ctx.pricingJewelryId = create.json.id;
  const [v1, v2, v3, v4] = create.json.variants;
  assert.equal(v1.length, "8mm");
  assert.equal(Number(v1.length_mm), 8);
  assert.equal(Number(v1.total_cost_cents), 5500);
  assert.equal(Number(v1.suggested_price_cents), 16500);
  assert.equal(Number(v1.sale_price_cents), 16500);
  assert.equal(Number(v2.length_mm), 40);
  assert.equal(Number(v2.suggested_price_cents), 27960);
  assert.equal(v3.length, "");
  assert.equal(Number(v3.suggested_price_cents), 15090);
  assert.equal(Number(v3.sale_price_cents), 16990);
  assert.equal(Number(v3.price_manually_overridden), 1);
  assert.equal(Number(v4.purchase_cost_cents), 6990);
  assert.equal(Number(v4.cost_estimated), 1);
  assert.equal(Number(v4.sale_price_cents), 20970);
  assert.equal(create.json.images.length, 2, "produto deve salvar varias imagens");
  assert.equal(create.json.images.filter((image) => Number(image.is_primary) === 1).length, 1, "apenas uma imagem deve ser principal");

  const catalog = await req(`/catalog?t=${ctx.slug}`);
  assert.equal(catalog.status, 200, JSON.stringify(catalog.json));
  const publicItem = catalog.json.items.find((item) => Number(item.id) === Number(create.json.id));
  assert.ok(publicItem, "produto precificado deve aparecer no catálogo público");
  assert.equal(publicItem.images.length, 2, "catalogo publico deve exibir galeria");
  assert.equal(publicItem.image_url, "/uploads/labret-principal.png");
  assert.equal(publicItem.variants.find((variant) => variant.length === "10mm").images[0].image_url, "/uploads/labret-10mm.png");
  assert.equal(publicItem.variants[0].sale_value, 165);
  assert.equal(publicItem.variants[0].purchase_cost_cents, undefined, "catálogo público não deve expor custo");
  assert.equal(publicItem.variants[0].price_multiplier, undefined, "catálogo público não deve expor multiplicador");

  const invalidBatch = create.json.variants.map((variant, index) => ({
    ...variant,
    quantity: index === 0 ? 3 : index === 1 ? -1 : variant.quantity,
  }));
  const rejectedBatch = await api(`/jewelry/${create.json.id}`, {
    method: "PATCH",
    body: { variants: invalidBatch },
  });
  assert.equal(rejectedBatch.status, 400, JSON.stringify(rejectedBatch.json));
  assert.match(rejectedBatch.json.error, /não pode ser negativa/i);

  const afterRejectedBatch = await api("/jewelry");
  const unchanged = afterRejectedBatch.json.find((item) => Number(item.id) === Number(create.json.id));
  assert.ok(unchanged, "produto do lote deve continuar disponível");
  assert.deepEqual(
    unchanged.variants.map((variant) => Number(variant.quantity)),
    create.json.variants.map((variant) => Number(variant.quantity)),
    "nenhuma parte do lote inválido deve ser aplicada",
  );
});

test("4d. dashboard e central de alertas usam a mesma regra de estoque crítico", async () => {
  const movement = await api(`/jewelry/${ctx.jewelryId}/movements`, {
    method: "POST",
    body: { movement_type: "Saída", quantity: 14, notes: "Baixa QA para alerta" },
  });
  assert.equal(movement.status, 200, JSON.stringify(movement.json));
  assert.equal(Number(movement.json.jewelry.quantity), 1);

  const dashboard = await api("/dashboard");
  assert.equal(dashboard.status, 200, JSON.stringify(dashboard.json));
  const dashboardCritical = dashboard.json.adminDashboard.criticalStock.find((item) => Number(item.id) === Number(ctx.jewelryId));
  assert.ok(dashboardCritical, "dashboard deve exibir a joia crítica");
  assert.equal(dashboardCritical.alert_level, "Crítico");

  const alerts = await api("/alerts");
  assert.equal(alerts.status, 200, JSON.stringify(alerts.json));
  const stockAlert = alerts.json.items.find((item) => item.id === `stock-${ctx.jewelryId}`);
  assert.ok(stockAlert, "central de alertas deve exibir a mesma joia crítica");
  assert.equal(stockAlert.priority, "high");

  const restored = await api(`/jewelry/${ctx.jewelryId}/movements`, {
    method: "POST",
    body: { movement_type: "Entrada", quantity: 14, notes: "Reposição após teste de alerta" },
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.json));
  assert.equal(Number(restored.json.jewelry.quantity), 15, "teste de alerta deve restaurar o saldo para os fluxos seguintes");
});

test("5a. cria agendamento (com sinal) e ele aparece na listagem", async () => {
  // jewelry_id só é enviado se a joia foi realmente criada (bug de 4a).
  const body = {
    client_id: ctx.clientId,
    full_name: "Maria Teste",
    whatsapp: "11999990001",
    professional_id: ctx.professionalId,
    service_id: ctx.serviceId,
    procedure: "Lóbulo simples",
    piercing_region: "Orelha",
    appointment_date: AMANHA,
    appointment_time: "14:00",
    total_value: 120,
    deposit_value: 40,
    remaining_value: 80,
    deposit_payment_method: "Pix",
    remaining_payment_method: "Cartão",
    status: "confirmado",
  };
  if (ctx.jewelryId) body.jewelry_id = ctx.jewelryId;
  const create = await api("/appointments", { method: "POST", body });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.ok(create.json.id, "agendamento deve ter id");
  assert.equal(Number(create.json.professional_id), Number(ctx.professionalId));
  assert.equal(Number(create.json.deposit_value), 40);
  assert.equal(Number(create.json.total_value), 180, "total deve somar procedimento 120 + joia 60");
  assert.equal(Number(create.json.remaining_value), 140);
  assert.equal(create.json.items.length, 1, "agendamento legado deve criar um item estruturado");
  assert.equal(Number(create.json.items[0].jewelry_id), Number(ctx.jewelryId), "item deve preservar a joia vinculada");
  ctx.appointmentId = create.json.id;

  const list = await api("/appointments");
  assert.equal(list.status, 200);
  const found = list.json.find((a) => a.id === ctx.appointmentId);
  assert.ok(found, "agendamento deve aparecer na listagem");
  assert.equal(found.professional_name, "Ana Piercer");
  assert.equal(found.service_name, "Perfuração de orelha");
});

test("5b. horário duplicado para o mesmo profissional dá 409", async () => {
  const dup = await api("/appointments", {
    method: "POST",
    body: {
      full_name: "Cliente Conflito",
      whatsapp: "11999990002",
      professional_id: ctx.professionalId,
      procedure: "Lóbulo simples",
      piercing_region: "Orelha",
      appointment_date: AMANHA,
      appointment_time: "14:00",
    },
  });
  assert.equal(dup.status, 409, JSON.stringify(dup.json));
});

test("5c. muda status do agendamento até 'atendido'", async () => {
  const patch = await api(`/appointments/${ctx.appointmentId}`, {
    method: "PATCH",
    body: { status: "atendido" },
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.json));
  assert.equal(patch.json.status, "atendido");

  const executions = await api("/service-executions");
  assert.equal(executions.status, 200, JSON.stringify(executions.json));
  const execution = executions.json.find((item) => Number(item.appointment_id) === Number(ctx.appointmentId));
  assert.ok(execution, "agendamento atendido deve gerar uma única execução de serviço");
  const executionDetail = await api(`/service-executions/${execution.id}`);
  assert.equal(executionDetail.status, 200, JSON.stringify(executionDetail.json));
  assert.ok(executionDetail.json.items.some((item) => item.item_type === "service"), "execução deve conter item de serviço");

  // O sinal (pago na reserva) e o restante (pago aqui, ao concluir) existiam
  // em `payments` antes da execução existir; o vínculo retroativo precisa
  // alcançar todos sem criar uma venda artificial.
  const payments = await withTenantSchema(ctx.tenant.id, (db) =>
    db.all("SELECT payment_type, sales_order_id, service_execution_id FROM payments WHERE appointment_id = ?", [ctx.appointmentId])
  );
  assert.ok(payments.length >= 1, "deveria haver ao menos um pagamento vinculado ao atendimento");
  assert.ok(
    payments.every((payment) => Number(payment.service_execution_id) === Number(execution.id) && payment.sales_order_id == null),
    `todo pagamento deve apontar para a execução e não para venda: ${JSON.stringify(payments)}`
  );
});

// 6) Financeiro: o sinal + o restante (registrado ao atender) devem aparecer.
test("6a. finance reflete sinal e restante do atendimento", async () => {
  const finance = await api("/finance");
  assert.equal(finance.status, 200, JSON.stringify(finance.json));
  // O sinal publico fica pendente ate conferencia; recebido agora = 40 sinal interno.
  assert.equal(Number(finance.json.deposits.monthTotal), 40, "apenas o sinal interno pago deve constar em deposits.monthTotal");
  // Ao atender, registra o pagamento restante (140). Total do mes = 40 sinal interno + 140 restante = 180.
  assert.equal(Number(finance.json.totals.month_total), 180, "month_total deve somar sinal interno + restante = 180");
});

test("6b. cria despesa e ela reflete no finance", async () => {
  const create = await api("/expenses", {
    method: "POST",
    body: { description: "Aluguel QA", expense_type: "fixa", category: "Estrutura", amount: 500, due_date: HOJE, status: "paga", payment_method: "Boleto" },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(create.json.description, "Aluguel QA");

  const finance = await api("/finance");
  assert.equal(Number(finance.json.expensesSummary.fixed_total), 500, "despesa fixa de 500 deve constar");
  assert.equal(
    Number(finance.json.profit.estimated),
    180 - 500,
    "lucro estimado = receita do mes (180) - despesas (500)"
  );
});

// 7) Venda: cria pedido com itens e confere na listagem.
test("7. cria venda com itens e confere em sales-orders", async () => {
  const create = await api("/sales-orders", {
    method: "POST",
    body: {
      full_name: "Maria Teste",
      whatsapp: "11999990001",
      client_id: ctx.clientId,
      order_type: "produto",
      payment_method: "Pix",
      status: "concluida",
      items: [
        { item_name: "Labret Titânio", quantity: 2, unit_price: 60, product_id: ctx.jewelryId },
      ],
    },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(Number(create.json.total_value), 120, "total da venda = 2 x 60");
  assert.equal(create.json.items.length, 1);

  const list = await api("/sales-orders");
  assert.equal(list.status, 200);
  assert.ok(list.json.some((o) => o.id === create.json.id), "venda deve aparecer na listagem");

  // Venda de balcão já nasce paga (status concluida): a baixa em `payments`
  // precisa existir e já vir vinculada ao título, sem depender de backfill.
  const payments = await withTenantSchema(ctx.tenant.id, (db) =>
    db.all("SELECT amount, sales_order_id FROM payments WHERE sales_order_id = ?", [create.json.id])
  );
  assert.equal(payments.length, 1, "venda de balcão paga deve gerar exatamente uma baixa");
  assert.equal(Number(payments[0].amount), 120, "valor da baixa deve bater com o total da venda");
});

// 7b) Venda que nasce pendente (ex.: catálogo aguardando pagamento) e é
// confirmada depois — cenário que antes desta correção nunca gerava baixa
// (nem pelo webhook do Asaas, nem pela confirmação manual daqui).
test("7b. venda pendente confirmada manualmente gera a baixa que faltava", async () => {
  const create = await api("/sales-orders", {
    method: "POST",
    body: {
      full_name: "Maria Teste",
      whatsapp: "11999990001",
      client_id: ctx.clientId,
      order_type: "produto",
      payment_method: "Pix",
      status: "aberta",
      items: [
        { item_name: "Argola Titânio", quantity: 1, unit_price: 90, product_id: ctx.jewelryId },
      ],
    },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.equal(create.json.status, "aberta");

  const beforeConfirm = await withTenantSchema(ctx.tenant.id, (db) =>
    db.all("SELECT id FROM payments WHERE sales_order_id = ?", [create.json.id])
  );
  assert.equal(beforeConfirm.length, 0, "venda ainda aberta não deve ter baixa nenhuma");

  // "A receber" unificado: uma venda de balcão/catálogo pendente precisa
  // aparecer no forecast — antes desta correção, só agendamento entrava aqui.
  const financeWhilePending = await api("/finance");
  assert.ok(
    Number(financeWhilePending.json.forecast.pending) >= 90,
    `forecast.pending deveria incluir a venda aberta de 90: ${JSON.stringify(financeWhilePending.json.forecast)}`
  );

  const confirm = await api(`/sales-orders/${create.json.id}`, {
    method: "PATCH",
    // Concluir a operação e baixar o recebimento são decisões distintas. Aqui
    // a confirmação manual representa pagamento efetivo, então o modo precisa
    // ser informado explicitamente.
    body: { status: "concluida", receivable_mode: "paid" },
  });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.json));

  const afterConfirm = await withTenantSchema(ctx.tenant.id, (db) =>
    db.all("SELECT amount, status, sales_order_id FROM payments WHERE sales_order_id = ?", [create.json.id])
  );
  assert.equal(afterConfirm.length, 1, "confirmar manualmente deve gerar exatamente uma baixa");
  assert.equal(Number(afterConfirm[0].amount), 90);
  assert.equal(afterConfirm[0].status, "pago");

  // Confirmar de novo (ex.: staff clicou duas vezes) não pode duplicar a baixa.
  const confirmAgain = await api(`/sales-orders/${create.json.id}`, {
    method: "PATCH",
    body: { status: "concluida", receivable_mode: "paid" },
  });
  assert.equal(confirmAgain.status, 200, JSON.stringify(confirmAgain.json));
  const afterSecondConfirm = await withTenantSchema(ctx.tenant.id, (db) =>
    db.all("SELECT id FROM payments WHERE sales_order_id = ?", [create.json.id])
  );
  assert.equal(afterSecondConfirm.length, 1, "confirmar duas vezes não deve duplicar a baixa");
});

// 8a) Prontuário médico.
test("8a. cria prontuário do cliente", async () => {
  const create = await api(`/clients/${ctx.clientId}/medical-records`, {
    method: "POST",
    body: {
      appointment_id: ctx.appointmentId,
      record_date: HOJE,
      piercing_history: "Primeiro furo",
      jewelry_used: "Labret Titânio",
      guidance: "Higienizar 2x ao dia",
    },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.ok(create.json.id, "prontuário deve ter id");

  // O enriquecimento saiu da listagem (que agora é enxuta) e passou a viver no
  // detalhe do cliente: é lá que o prontuário deve aparecer.
  const detail = await api(`/clients/${ctx.clientId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  assert.ok(Array.isArray(detail.json.medicalRecords), "detalhe deve trazer medicalRecords");
  assert.ok(detail.json.medicalRecords.length >= 1, "prontuário deve constar no cliente");

  // E a listagem NÃO deve mais carregar os agregados por cliente.
  const list = await api("/clients");
  const client = list.json.find((c) => c.id === ctx.clientId);
  assert.ok(client, "cliente deve aparecer na listagem");
  assert.equal(client.medicalRecords, undefined, "listagem deve ser enxuta (sem medicalRecords)");
  assert.equal(client.timeline, undefined, "listagem deve ser enxuta (sem timeline)");
});

// 8b) Termo digital.
test("8b. cria termo digital vinculado ao agendamento", async () => {
  const create = await api("/digital-terms", {
    method: "POST",
    body: {
      appointment_id: ctx.appointmentId,
      client_id: ctx.clientId,
      full_name: "Maria Teste",
      document_number: "123456789",
      whatsapp: "11999990001",
      orientations_confirmed: true,
      health_declaration: "Sem alergias",
      // PNG 2x2 RGB válido (o backend renderiza a assinatura no PDF do termo).
      signature_data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGPgEpHjEpFjgFAABk4A8Z5vd+AAAAAASUVORK5CYII=",
      form_data: { epilepsia: false, diabetes: false },
    },
  });
  assert.equal(create.status, 201, JSON.stringify(create.json));
  assert.ok(create.json.id, "termo deve ter id");

  const list = await api("/digital-terms");
  assert.equal(list.status, 200);
  assert.ok(list.json.some((t) => t.id === create.json.id), "termo deve aparecer na listagem");
});

// 8c) Pós-atendimento: ao atender, followups (7/15/30 dias) foram gerados.
test("8c. pós-atendimento gera followups do atendimento", async () => {
  const postCare = await api("/post-care");
  assert.equal(postCare.status, 200, JSON.stringify(postCare.json));
  const meus = postCare.json.filter((f) => f.appointment_id === ctx.appointmentId);
  assert.equal(meus.length, 3, "devem existir 3 followups (7/15/30 dias)");
  assert.deepEqual(
    meus.map((f) => f.reminder_day).sort((a, b) => a - b),
    [7, 15, 30],
    "os dias de lembrete devem ser 7, 15 e 30"
  );
});

// 8d) Fidelidade: atender concedeu 10 (procedimento) + 5 (joia, se houver).
// Sem joia (bug de 4a) o esperado é 10; com joia, 15. Resgatamos parte deles.
test("8d. fidelidade acumulou pontos e permite resgate válido", async () => {
  const esperadoTotal = ctx.jewelryId ? 15 : 10;
  const redeem = await api(`/clients/${ctx.clientId}/loyalty-redemptions`, {
    method: "POST",
    body: { points_used: 5, discount_value: 5, notes: "Resgate QA" },
  });
  assert.equal(redeem.status, 201, JSON.stringify(redeem.json));
  assert.equal(Number(redeem.json.totalEarned), esperadoTotal, `total ganho deve ser ${esperadoTotal} (10 procedimento${ctx.jewelryId ? " + 5 joia" : ""})`);
  assert.equal(Number(redeem.json.redeemedPoints), 5);
  assert.equal(Number(redeem.json.availablePoints), esperadoTotal - 5, `após resgatar 5, sobram ${esperadoTotal - 5}`);
});

test("8e. resgate acima do saldo disponível dá 400", async () => {
  const redeem = await api(`/clients/${ctx.clientId}/loyalty-redemptions`, {
    method: "POST",
    body: { points_used: 999, discount_value: 10 },
  });
  assert.equal(redeem.status, 400, JSON.stringify(redeem.json));
});

// 9) Dashboard e ERP respondem 200 com números coerentes.
test("9a. dashboard responde 200 com estrutura esperada", async () => {
  const dash = await api("/dashboard");
  assert.equal(dash.status, 200, JSON.stringify(dash.json));
  assert.ok(dash.json.stats, "deve haver bloco stats");
  assert.ok(Array.isArray(dash.json.todaysAppointments), "todaysAppointments deve ser array");
  assert.ok(dash.json.adminDashboard, "deve haver adminDashboard");
  assert.ok(Array.isArray(dash.json.adminDashboard.monthlyRevenue), "monthlyRevenue deve ser array");
});

test("9b. erp responde 200 com métricas coerentes", async () => {
  const erp = await api("/erp");
  assert.equal(erp.status, 200, JSON.stringify(erp.json));
  assert.equal(Number(erp.json.metrics.clients), 2, "deve haver 2 clientes, incluindo o cliente do link publico");
  assert.equal(Number(erp.json.metrics.appointments), 4, "deve haver 4 agendamentos: interno, horario ocupado do teste de slots e as duas solicitacoes publicas (sem e com CPF)");
  const expectedJewelryCount = [ctx.publicJewelryId, ctx.jewelryId, ctx.extraJewelryId, ctx.pricingJewelryId].filter(Boolean).length;
  assert.equal(Number(erp.json.metrics.jewelry), expectedJewelryCount, "quantidade de joias coerente com o que foi criado");
  // Receita paga = 40 sinal interno + 140 restante + 120 da venda (7) + 90 da venda confirmada depois (7b).
  assert.equal(Number(erp.json.metrics.revenue), 390, "receita paga deve ser 390 (40 sinal + 140 restante + 120 venda + 90 venda confirmada depois)");
});
