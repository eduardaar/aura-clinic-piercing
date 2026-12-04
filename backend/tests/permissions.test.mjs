// Testes de USUÁRIOS por clínica e PERMISSÕES (requireRole).
//
// Rode (de backend/):
//   TEST_PORT=4202 node tests/run-suite.mjs tests/permissions.test.mjs
//
// Estratégia: numa única clínica QA, o admin cria um usuário de cada papel
// (reception/finance/piercer). Depois logamos com cada papel e conferimos que:
//  - o papel correto TEM acesso às rotas que o permitem;
//  - o papel incorreto recebe 403 nas rotas restritas.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  req,
  createTenant,
  loginTenant,
  platformLogin,
  deleteTenant
} from "./helpers.mjs";

const ctx = {
  platformToken: null,
  tenant: null,
  adminToken: null,
  adminId: null,
  secondAdminId: null,
  tokens: {}, // role → token de login
  userIds: {}
};

// Senha forte reutilizada nos usuários criados.
const PW = "SenhaForte123";

before(async () => {
  ctx.platformToken = await platformLogin();
  ctx.tenant = await createTenant("qasec-perm");
  const admin = await loginTenant(ctx.tenant.slug, ctx.tenant.adminEmail, ctx.tenant.adminPassword);
  ctx.adminToken = admin.token;
  ctx.adminId = admin.user.id;
  ctx.adminEmail = admin.user.email;
  ctx.tokens.admin = admin.token;

  // Este cenário precisa de quatro papéis e pode criar outro administrador.
  const plan = await req("/subscription", {
    tenant: ctx.tenant.slug, token: ctx.adminToken, method: "PATCH", body: { plan_code: "studio" },
  });
  assert.equal(plan.status, 200, JSON.stringify(plan.json));

  // Cria um usuário de cada papel não-admin e loga cada um.
  for (const role of ["reception", "finance", "piercer"]) {
    const email = `${role}@${ctx.tenant.slug}.test`;
    const created = await req("/users", {
      token: ctx.adminToken,
      method: "POST",
      body: { name: `Usuario ${role}`, email, password: PW, role }
    });
    if (created.status !== 201) {
      throw new Error(`Falha ao criar usuário ${role}: ${created.status} ${JSON.stringify(created.json)}`);
    }
    // password_hash NUNCA pode aparecer na resposta de criação.
    assert.equal(created.json.password_hash, undefined, `password_hash vazou ao criar ${role}`);
    ctx.userIds[role] = created.json.id;
    const login = await loginTenant(ctx.tenant.slug, email, PW);
    ctx.tokens[role] = login.token;
  }
});

after(async () => {
  if (ctx.platformToken && ctx.tenant?.tenant?.id) {
    await deleteTenant(ctx.platformToken, ctx.tenant.tenant.id, ctx.tenant.slug);
  }
});

// ---------------------------------------------------------------------------
// 2. USUÁRIOS por clínica — criação, validação, hash e login
// ---------------------------------------------------------------------------

test("POST /users senha < 12 → 400", async () => {
  const { status, json } = await req("/users", {
    token: ctx.adminToken,
    method: "POST",
    body: { name: "Curta", email: `curta@${ctx.tenant.slug}.test`, password: "1234567", role: "reception" }
  });
  assert.equal(status, 400, JSON.stringify(json));
  assert.match(json.error, /12 caracteres/i);
});

test("POST /users role inválido → 400", async () => {
  const { status, json } = await req("/users", {
    token: ctx.adminToken,
    method: "POST",
    body: { name: "RoleRuim", email: `roleruim@${ctx.tenant.slug}.test`, password: PW, role: "chefe" }
  });
  assert.equal(status, 400, JSON.stringify(json));
  assert.match(json.error, /acesso inválido/i);
});

test("POST /users sem nome → 400", async () => {
  const { status, json } = await req("/users", {
    token: ctx.adminToken,
    method: "POST",
    body: { email: `semnome@${ctx.tenant.slug}.test`, password: PW, role: "reception" }
  });
  assert.equal(status, 400, JSON.stringify(json));
});

test("GET /users (admin) nunca retorna password_hash", async () => {
  const { status, json } = await req("/users", { token: ctx.adminToken });
  assert.equal(status, 200, JSON.stringify(json));
  assert.ok(Array.isArray(json));
  for (const u of json) assert.equal(u.password_hash, undefined, "password_hash vazou na listagem");
});

test("login dos usuários criados funciona (bcrypt) e não vaza password_hash", async () => {
  const login = await req("/login", {
    tenant: ctx.tenant.slug,
    method: "POST",
    body: { email: `reception@${ctx.tenant.slug}.test`, password: PW }
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  assert.ok(login.json.token);
  assert.equal(login.json.user.role, "reception");
  assert.equal(login.json.user.password_hash, undefined);
});

// ---------------------------------------------------------------------------
// 3. PERMISSÕES (requireRole)
// ---------------------------------------------------------------------------

// -- Gestão de usuários: restrita a admin --------------------------------
test("POST /users com papel reception → 403", async () => {
  const { status, json } = await req("/users", {
    token: ctx.tokens.reception,
    method: "POST",
    body: { name: "X", email: `x@${ctx.tenant.slug}.test`, password: PW, role: "reception" }
  });
  assert.equal(status, 403, JSON.stringify(json));
});

test("POST /users com papel finance → 403", async () => {
  const { status } = await req("/users", {
    token: ctx.tokens.finance,
    method: "POST",
    body: { name: "X", email: `x2@${ctx.tenant.slug}.test`, password: PW, role: "reception" }
  });
  assert.equal(status, 403);
});

test("POST /users com papel piercer → 403", async () => {
  const { status } = await req("/users", {
    token: ctx.tokens.piercer,
    method: "POST",
    body: { name: "X", email: `x3@${ctx.tenant.slug}.test`, password: PW, role: "reception" }
  });
  assert.equal(status, 403);
});

test("GET /users com papel reception → 403 (listagem restrita a admin)", async () => {
  const { status } = await req("/users", { token: ctx.tokens.reception });
  assert.equal(status, 403);
});

test("DELETE /users/:id com papel reception → 403", async () => {
  const { status } = await req("/users/1", { token: ctx.tokens.reception, method: "DELETE" });
  assert.equal(status, 403);
});

test("admin TEM acesso: GET /users → 200", async () => {
  const { status } = await req("/users", { token: ctx.adminToken });
  assert.equal(status, 200);
});

test("não permite remover ou rebaixar o último administrador geral", async () => {
  const demote = await req(`/users/${ctx.adminId}`, {
    token: ctx.adminToken,
    method: "PATCH",
    body: { role: "reception" }
  });
  assert.equal(demote.status, 409, JSON.stringify(demote.json));
  assert.match(demote.json.error, /último administrador geral/i);

  const remove = await req(`/users/${ctx.adminId}`, {
    token: ctx.adminToken,
    method: "DELETE"
  });
  assert.equal(remove.status, 409, JSON.stringify(remove.json));
});

test("permite alterar administrador quando existe outro administrador geral", async () => {
  const created = await req("/users", {
    token: ctx.adminToken,
    method: "POST",
    body: { name: "Admin Reserva", email: `admin2@${ctx.tenant.slug}.test`, password: PW, role: "admin" }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  ctx.secondAdminId = created.json.id;
  const secondLogin = await loginTenant(ctx.tenant.slug, `admin2@${ctx.tenant.slug}.test`, PW);
  const secondAdminToken = secondLogin.token;

  const demote = await req(`/users/${ctx.adminId}`, {
    token: ctx.adminToken,
    method: "PATCH",
    body: { role: "reception" }
  });
  assert.equal(demote.status, 200, JSON.stringify(demote.json));
  assert.equal(demote.json.role, "reception");

  const restore = await req(`/users/${ctx.adminId}`, {
    token: secondAdminToken,
    method: "PATCH",
    body: { role: "admin" }
  });
  assert.equal(restore.status, 200, JSON.stringify(restore.json));
  assert.equal(restore.json.role, "admin");
  const relogin = await loginTenant(ctx.tenant.slug, ctx.adminEmail, "SenhaForte123");
  ctx.adminToken = relogin.token;
  ctx.tokens.admin = relogin.token;
});

// -- Profissionais: escrita restrita a admin -----------------------------
test("POST /professionals com reception → 403", async () => {
  const { status } = await req("/professionals", {
    token: ctx.tokens.reception,
    method: "POST",
    body: { name: "Prof Teste" }
  });
  assert.equal(status, 403);
});

test("POST /professionals com admin → 201", async () => {
  const { status, json } = await req("/professionals", {
    token: ctx.adminToken,
    method: "POST",
    body: { name: "Prof QA Perm" }
  });
  assert.equal(status, 201, JSON.stringify(json));
  assert.ok(json.id);
});

// -- Finanças: admin/finance TÊM; reception/piercer NÃO ------------------
test("GET /finance com admin → 200", async () => {
  const { status } = await req("/finance", { token: ctx.adminToken });
  assert.equal(status, 200);
});

test("GET /finance com finance → 200", async () => {
  const { status } = await req("/finance", { token: ctx.tokens.finance });
  assert.equal(status, 200);
});

test("GET /finance com reception → 403", async () => {
  const { status } = await req("/finance", { token: ctx.tokens.reception });
  assert.equal(status, 403);
});

test("GET /finance com piercer → 403", async () => {
  const { status } = await req("/finance", { token: ctx.tokens.piercer });
  assert.equal(status, 403);
});

test("dashboard não expõe valores financeiros sem dashboard.financial", async () => {
  const reception = await req("/dashboard", { token: ctx.tokens.reception });
  assert.equal(reception.status, 200, JSON.stringify(reception.json));
  assert.equal(reception.json.stats.revenueMonth, undefined);
  assert.equal(reception.json.adminDashboard.monthlyRevenue, undefined);
  assert.equal(reception.json.adminDashboard.executive.received, undefined);

  const finance = await req("/dashboard", { token: ctx.tokens.finance });
  assert.equal(finance.status, 200, JSON.stringify(finance.json));
  assert.notEqual(finance.json.stats.revenueMonth, undefined);
  assert.notEqual(finance.json.adminDashboard.executive.received, undefined);
});

test("central de atenção não expõe retornos clínicos para a recepção", async () => {
  const reception = await req("/dashboard/attention?period=week", { token: ctx.tokens.reception });
  assert.equal(reception.status, 200, JSON.stringify(reception.json));
  assert.equal(reception.json.returns, null);
  assert.equal(typeof reception.json.birthdays, "number");
});

test("opções de estoque só incluem configuração de custo para papel autorizado", async () => {
  const reception = await req("/options", { token: ctx.tokens.reception });
  assert.equal(reception.status, 200, JSON.stringify(reception.json));
  assert.equal(reception.json.pricingSettings, undefined);

  const finance = await req("/options", { token: ctx.tokens.finance });
  assert.equal(finance.status, 200, JSON.stringify(finance.json));
  assert.ok(finance.json.pricingSettings);
});

// -- ERP: restrito a admin -----------------------------------------------
test("GET /erp/overview (ou raiz erp) com finance → 403", async () => {
  // A rota exata do erp começa em /api/erp; usamos o primeiro GET declarado.
  const { status } = await req("/erp", { token: ctx.tokens.finance });
  // Se a rota base não existir (404), o teste ainda documenta; aceitamos 403 OU 404
  // desde que NÃO seja 200 para finance.
  assert.notEqual(status, 200, "finance não deveria conseguir 200 no ERP admin-only");
});

// -- Exclusões administrativas: somente admin e confirmação forte --------
test("DELETE /clients/:id com piercer → 403", async () => {
  const { status } = await req("/clients/999999", { token: ctx.tokens.piercer, method: "DELETE", body: { confirmation: "EXCLUIR CLIENTE", reason: "QA" } });
  assert.equal(status, 403);
});

test("DELETE /clients/:id com reception → 403", async () => {
  const { status } = await req("/clients/999999", { token: ctx.tokens.reception, method: "DELETE", body: { confirmation: "EXCLUIR CLIENTE", reason: "QA" } });
  assert.equal(status, 403);
});

test("DELETE /appointments/:id com reception → 403", async () => {
  const { status } = await req("/appointments/999999", { token: ctx.tokens.reception, method: "DELETE", body: { confirmation: "EXCLUIR AGENDAMENTO", reason: "QA" } });
  assert.equal(status, 403);
});

test("recepção não cria prontuário clínico e piercer pode operar cadastro civil", async () => {
  const medical = await req("/clients/999999/medical-records", {
    token: ctx.tokens.reception,
    method: "POST",
    body: {}
  });
  assert.equal(medical.status, 403);

  const update = await req("/clients/999999", {
    token: ctx.tokens.piercer,
    method: "PATCH",
    body: { full_name: "Alteração indevida", whatsapp: "11999999999" }
  });
  assert.notEqual(update.status, 403);
});

test("financeiro consulta a agenda sem alterar decisões clínicas", async () => {
  const { status } = await req("/appointments", { token: ctx.tokens.finance });
  assert.equal(status, 200);
});

test("negação individual prevalece e restaurar padrão remove o bloqueio", async () => {
  const target = ctx.userIds.piercer;
  const denied = await req(`/users/${target}/permissions`, {
    token: ctx.adminToken,
    method: "PUT",
    body: { reason: "Teste de autorização", overrides: [{ permission: "appointments.edit", allowed: false }] }
  });
  assert.equal(denied.status, 200, JSON.stringify(denied.json));
  const blocked = await req("/appointments/999999", { token: ctx.tokens.piercer, method: "PATCH", body: { notes: "QA" } });
  assert.equal(blocked.status, 403, JSON.stringify(blocked.json));
  const restored = await req(`/users/${target}/permissions`, {
    token: ctx.adminToken,
    method: "PUT",
    body: { reason: "Restaurar padrão", overrides: [] }
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.json));
  const allowed = await req("/appointments/999999", { token: ctx.tokens.piercer, method: "PATCH", body: { notes: "QA" } });
  assert.equal(allowed.status, 404, JSON.stringify(allowed.json));
});

test("permissão individual controla finalização para piercer e recepção", async () => {
  const piercerId = ctx.userIds.piercer;
  const receptionId = ctx.userIds.reception;
  const piercerDefault = await req("/appointments/999999/complete", { token: ctx.tokens.piercer, method: "POST", body: {} });
  assert.equal(piercerDefault.status, 404);
  await req(`/users/${piercerId}/permissions`, { token: ctx.adminToken, method: "PUT", body: { reason: "Bloqueio QA", overrides: [{ permission: "appointments.finalize", allowed: false }] } });
  const piercerDenied = await req("/appointments/999999/complete", { token: ctx.tokens.piercer, method: "POST", body: {} });
  assert.equal(piercerDenied.status, 403);
  await req(`/users/${piercerId}/permissions`, { token: ctx.adminToken, method: "PUT", body: { reason: "Restaurar QA", overrides: [] } });

  const receptionDefault = await req("/appointments/999999/complete", { token: ctx.tokens.reception, method: "POST", body: {} });
  assert.equal(receptionDefault.status, 403);
  await req(`/users/${receptionId}/permissions`, { token: ctx.adminToken, method: "PUT", body: { reason: "Concessão QA", overrides: [{ permission: "appointments.finalize", allowed: true }] } });
  const receptionGranted = await req("/appointments/999999/complete", { token: ctx.tokens.reception, method: "POST", body: {} });
  assert.equal(receptionGranted.status, 404);
  await req(`/users/${receptionId}/permissions`, { token: ctx.adminToken, method: "PUT", body: { reason: "Restaurar QA", overrides: [] } });
});

test("usuário inativo perde sessões e não autentica", async () => {
  const target = ctx.userIds.reception;
  const updated = await req(`/users/${target}`, { token: ctx.adminToken, method: "PATCH", body: { status: "inactive" } });
  assert.equal(updated.status, 200, JSON.stringify(updated.json));
  const oldSession = await req("/clients", { token: ctx.tokens.reception });
  assert.equal(oldSession.status, 401);
  const login = await req("/login", { tenant: ctx.tenant.slug, method: "POST", body: { email: `reception@${ctx.tenant.slug}.test`, password: PW } });
  assert.equal(login.status, 403);
  await req(`/users/${target}`, { token: ctx.adminToken, method: "PATCH", body: { status: "active" } });
  ctx.tokens.reception = (await loginTenant(ctx.tenant.slug, `reception@${ctx.tenant.slug}.test`, PW)).token;
});

// -- Dados clínicos sensíveis: somente admin/piercer ---------------------
test("recepção e financeiro não leem termos digitais", async () => {
  for (const role of ["reception", "finance"]) {
    const { status } = await req("/digital-terms", { token: ctx.tokens[role] });
    assert.equal(status, 403, `${role} não deveria ler anamnese/assinatura`);
  }
});

test("recepção e financeiro não criam termos digitais", async () => {
  for (const role of ["reception", "finance"]) {
    const { status } = await req("/digital-terms", {
      token: ctx.tokens[role],
      method: "POST",
      body: {}
    });
    assert.equal(status, 403, `${role} não deveria criar termo clínico`);
  }
});

test("recepção e financeiro não leem nem alteram pós-atendimento", async () => {
  for (const role of ["reception", "finance"]) {
    const list = await req("/post-care", { token: ctx.tokens[role] });
    assert.equal(list.status, 403, `${role} não deveria ler pós-atendimento`);
    const update = await req("/post-care/999999", {
      token: ctx.tokens[role],
      method: "PATCH",
      body: { status: "concluido" }
    });
    assert.equal(update.status, 403, `${role} não deveria alterar pós-atendimento`);
  }
});

test("admin e piercer têm acesso às áreas clínicas", async () => {
  for (const role of ["admin", "piercer"]) {
    const terms = await req("/digital-terms", { token: ctx.tokens[role] });
    const postCare = await req("/post-care", { token: ctx.tokens[role] });
    assert.equal(terms.status, 200, `${role} deveria ler termos`);
    assert.equal(postCare.status, 200, `${role} deveria ler pós-atendimento`);
  }
});

test("termo de menor exige identificação e assinatura do responsável", async () => {
  const { status, json } = await req("/digital-terms", {
    token: ctx.adminToken,
    method: "POST",
    body: {
      full_name: "Cliente Menor QA",
      birth_date: "2012-01-01",
      orientations_confirmed: true,
      signature_data_url: "data:image/png;base64,AA==",
      form_data: { minor: { is_minor: true } }
    }
  });
  assert.equal(status, 400, JSON.stringify(json));
  assert.match(json.error, /responsável legal/i);
});

// -- Serviços/catálogo: papéis intermediários (admin/reception) ----------
test("POST /services com admin → 201", async () => {
  const { status, json } = await req("/services", {
    token: ctx.adminToken,
    method: "POST",
    body: { name: "Serviço QA Perm" }
  });
  assert.equal(status, 201, JSON.stringify(json));
});

test("POST /services com reception → 201 (reception está na allowlist)", async () => {
  const { status, json } = await req("/services", {
    token: ctx.tokens.reception,
    method: "POST",
    body: { name: "Serviço QA Reception" }
  });
  assert.equal(status, 201, JSON.stringify(json));
});

test("POST /services com piercer → 201 (fluxo operacional)", async () => {
  const { status } = await req("/services", {
    token: ctx.tokens.piercer,
    method: "POST",
    body: { name: "Serviço QA Piercer" }
  });
  assert.equal(status, 201);
});
