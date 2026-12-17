import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { BASE, createTenant, deleteTenant, loginTenant, platformLogin, req } from "./helpers.mjs";
import { restoreTattooDraft, tattooAge } from "../src/services/tattooAnamnesis.js";
import { withTenantSchema } from "../src/db/tenantSession.js";
import { localDate } from "../src/services/utils.js";

test("retomar rascunho antigo conserva relatos e exige aceite do modelo novo", () => {
  const draft = { accepted: true, image: { publicity: true }, answers: [
    { key: "other_health", answer: true, detail: "A" },
    { key: "medication", answer: true, detail: "B" },
    { key: "other_condition", answer: true, detail: "C" }
  ] };
  const form = restoreTattooDraft(draft);
  assert.equal(form.answers.length, 19);
  assert.equal(form.answers.at(-1).detail, "A\nUso de medicamentos: B\nOutra condição: C");
  assert.equal(form.accepted, false);
  assert.equal(form.image.publicity, false);
  assert.equal(draft.answers[0].detail, "A");
  assert.deepEqual(restoreTattooDraft(form), form);
});

const tenants = [];
const password = "SenhaTattooTeste123";
let platformToken;
let clinic, otherClinic, admin, piercer, artist, colleague, piercerId, artistId, colleagueId, clientId, sessionId, projectId;
const date = "2031-03-10";

async function expect(path, token, status, method = "GET", body, tenant) {
  const response = await req(path, { token, method, body, tenant });
  assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(response.json)}`);
  return response.json;
}

async function createAccount(token, clinicSlug, role, professionalId, name) {
  const email = `${name}@example.test`;
  await expect("/users", token, 201, "POST", { name, email, password, role, professional_id: professionalId });
  return (await loginTenant(clinicSlug, email, password)).token;
}

before(async () => {
  platformToken = await platformLogin();
  clinic = await createTenant("qa-tattoo");
  tenants.push(clinic);
  otherClinic = await createTenant("qa-tattoo-other");
  tenants.push(otherClinic);
  admin = (await loginTenant(clinic.slug, clinic.adminEmail, clinic.adminPassword)).token;
});

after(async () => {
  for (const tenant of tenants) await deleteTenant(platformToken, tenant.tenant.id, tenant.slug);
});

test("admin cadastra e vincula o tatuador; piercing mantém a categoria e as rotas", async () => {
  const existing = await expect("/professionals", admin, 201, "POST", { name: "Piercer QA" });
  piercerId = existing.id;
  assert.equal(existing.professional_category, "piercer");
  const professional = await expect("/professionals", admin, 201, "POST", {
    name: "Artista A",
    professional_category: "tattoo",
  });
  artistId = professional.id;
  colleagueId = (
    await expect("/professionals", admin, 201, "POST", { name: "Artista B", professional_category: "tattoo" })
  ).id;
  await expect("/users", admin, 400, "POST", {
    name: "Vínculo errado",
    email: "wrong@example.test",
    password,
    role: "tattoo",
    professional_id: existing.id,
  });
  piercer = await createAccount(admin, clinic.slug, "piercer", existing.id, "piercer");
  artist = await createAccount(admin, clinic.slug, "tattoo", artistId, "artist");
  colleague = await createAccount(admin, clinic.slug, "tattoo", colleagueId, "colleague");
  await expect("/appointments", piercer, 200);
  await expect("/jewelry", piercer, 200);
  await expect("/tattoo/overview", piercer, 403);
  for (const path of [
    "/appointments",
    "/dashboard",
    "/clients",
    "/finance/ledger",
    "/professionals",
    "/users",
    "/jewelry",
    "/schedule-blocks",
  ]) {
    await expect(path, artist, 403);
  }
  await expect("/account/sessions", artist, 200);
  await expect("/tattoo/overview", artist, 403, "GET", undefined, otherClinic.slug);
  const overview = await expect(`/tattoo/overview?professional_id=${colleagueId}`, artist, 200);
  assert.equal(overview.professional.id, artistId);
});

test("reutiliza cliente da clínica, limita o histórico, agenda sessões e recusa sobreposição", async () => {
  const client = await expect("/clients", admin, 201, "POST", {
    full_name: "Cliente compartilhada",
    whatsapp: "11911112222",
    notes: "Nota interna da clínica",
  });
  clientId = client.id;
  const lookup = await expect("/tattoo/clients/lookup", artist, 200, "POST", { phone: "(11) 91111-2222" });
  assert.equal(lookup.client.id, clientId);
  assert.equal(lookup.client.notes, undefined);
  await expect(`/tattoo/clients/${clientId}`, artist, 404);
  const shared = await expect("/tattoo/clients", artist, 201, "POST", {
    phone: "5511911112222",
    notes: "Nota da tatuagem",
  });
  assert.equal(shared.id, clientId);
  const newClient = await expect("/tattoo/clients", artist, 201, "POST", {
    phone: "11911113333",
    full_name: "Cliente nova",
    email: "paciente@example.test",
    birth_date: "1997-08-31",
  });
  assert.notEqual(newClient.id, clientId);
  await expect(`/tattoo/clients/${clientId}`, colleague, 404);
  const body = {
    client_id: clientId,
    project_name: "Floral",
    procedure: "Tatuagem",
    description: "Primeira sessão",
    piercing_region: "Antebraço",
    appointment_date: date,
    appointment_time: "09:00",
    duration_minutes: 180,
    total_value: 450,
    deposit_value: 100,
    deposit_method: "Pix",
  };
  const appointment = await expect("/tattoo/sessions", artist, 201, "POST", body);
  sessionId = appointment.id;
  await expect("/tattoo/sessions", artist, 409, "POST", { ...body, appointment_time: "10:30" });
  const agenda = await expect(`/tattoo/agenda?from=${date}&to=${date}`, artist, 200);
  assert.equal(agenda.items[0].remaining_value, 350);
  projectId = agenda.items[0].tattoo_project_id;
  const other = await expect("/tattoo/sessions", artist, 201, "POST", {
    ...body,
    project_id: projectId,
    description: "Segunda sessão",
    appointment_time: "14:00",
    deposit_value: 0,
  });
  await expect(`/tattoo/sessions/${other.id}`, artist, 200, "PATCH", {
    appointment_time: "14:30",
    duration_minutes: 90,
  });
  await expect(`/tattoo/sessions/${other.id}/cancel`, artist, 200, "POST", {
    resolution: "no_payment",
    reason: "Cliente reagendará",
  });
  await expect(`/tattoo/sessions/${sessionId}`, colleague, 404, "PATCH", { notes: "Não deve ser salvo" });
  await expect(`/appointments/${sessionId}/complete`, admin, 409, "POST", {});
  const profile = await expect(`/tattoo/clients/${clientId}`, artist, 200);
  assert.equal(profile.client.notes, "Nota da tatuagem");
  assert.equal(profile.projects.length, 1);
  assert.equal(profile.sessions.length, 2);
});

test("bloqueia horários próprios e prepara ficha de tatuagem sem copiar o formulário de piercing", async () => {
  await expect("/tattoo/hours", artist, 200, "PUT", { weekdays: [1, 2], start: "09:00", end: "18:00" });
  const block = await expect("/tattoo/blocks", artist, 201, "POST", {
    date,
    start: "12:00",
    end: "13:00",
    reason: "Almoço",
  });
  await expect(`/tattoo/blocks/${block.id}`, colleague, 404, "DELETE");
  await expect(`/tattoo/sessions/${sessionId}`, artist, 409, "PATCH", { appointment_time: "12:15" });
  const path = `/tattoo/sessions/${sessionId}/anamnesis`;
  assert.equal((await expect(path, artist, 200)).exists, false);
  assert.equal((await expect(path, artist, 201, "POST", {})).template_available, true);
  assert.equal((await expect(path, artist, 200)).exists, true);
  await expect(path, colleague, 404);
  await expect(`/tattoo/blocks/${block.id}`, artist, 200, "DELETE");
});

test("agenda compartilhada mostra só ocupação de colegas e impede colisões na tatuagem, agenda interna e online", async () => {
  const sharedDate = "2031-03-11";
  const agendaPath = `/tattoo/agenda?from=${sharedDate}&to=${sharedDate}`;
  const client = await expect("/tattoo/clients", artist, 201, "POST", {
    full_name: "Cliente QA do espaço compartilhado", phone: "11941114444",
  });
  const session = {
    client_id: client.id, project_name: "Projeto compartilhamento QA", procedure: "Tatuagem", description: "Sessão QA",
    appointment_date: sharedDate, appointment_time: "10:30", duration_minutes: 60, total_value: 100,
  };
  const appointment = {
    professional_id: piercerId, appointment_date: sharedDate, appointment_time: "10:00",
    procedure: "Serviço restrito", piercing_region: "Orelha", duration_minutes: 60,
    client_id: client.id, notes: "Observação restrita",
  };
  const existing = await expect("/appointments", piercer, 201, "POST", appointment);
  assert.equal((await expect(agendaPath, artist, 200)).shared_items.length, 1);
  await withTenantSchema(clinic.tenant.id, (db) => db.run(
    "INSERT INTO catalog_settings (key,value) VALUES ('agenda_shared_space','1')",
  ));
  try {
    const agenda = await expect(agendaPath, artist, 200);
    assert.deepEqual(agenda.shared_items, [{
      id: existing.id, appointment_date: sharedDate, appointment_time: "10:00",
      end_time: "11:00", duration_minutes:60, professional_name: "Piercer QA", calendar_color: agenda.shared_items[0].calendar_color,
    }]);
    assert.deepEqual(agenda.items, []);
    await expect(`/tattoo/sessions/${existing.id}`, artist, 404, "PATCH", { notes: "Não altera" });
    await expect("/tattoo/sessions", artist, 409, "POST", session);
    const tattoo = await expect("/tattoo/sessions", artist, 201, "POST", { ...session, appointment_time: "11:00" });
    assert.ok((await expect(`/appointments?from=${sharedDate}&to=${sharedDate}`, piercer, 200))
      .some((item) => item.id === tattoo.id));
    await expect("/appointments", piercer, 409, "POST", { ...appointment, appointment_time: "11:30" });
    await expect(`/appointments/${existing.id}`, piercer, 409, "PATCH", {
      appointment_time: "11:45", reason: "Remarcação QA",
    });
    await expect(`/tattoo/sessions/${tattoo.id}`, artist, 409, "PATCH", { appointment_time: "10:59" });

    const service = await expect("/services", admin, 201, "POST", {
      name: "Perfuração compartilhada", duration_minutes: 30, price: 65, active_online_booking: true,
    });
    await expect(`/professionals/${piercerId}`, admin, 200, "PATCH", { whatsapp: "11988881111", service_ids: [service.id] });
    await expect("/availability/generate-weekly", admin, 201, "POST", {
      professional_id: piercerId, weekdays: [0, 1, 2, 3, 4, 5, 6], start_time: "10:30", end_time: "12:00", buffer_minutes: 0,
    });
    const selection = `service_id=${service.id}&professional_id=${piercerId}`;
    const slotsPath = `/booking/slots?${selection}&date=${sharedDate}`;
    const datesPath = `/booking/dates?${selection}&month=${sharedDate.slice(0, 7)}`;
    assert.deepEqual((await expect(slotsPath, undefined, 200, "GET", undefined, clinic.slug)).slots, []);
    assert.ok(!(await expect(datesPath, undefined, 200, "GET", undefined, clinic.slug)).dates.includes(sharedDate));
    const book = (day) => req("/booking/requests", {
      tenant: clinic.slug, method: "POST",
      body: {
        service_id: service.id, professional_id: piercerId, appointment_date: day, appointment_time: "11:00",
        full_name: "Cliente QA online", whatsapp: "11999998888", idempotency_key: `tattoo-race-${day}`,
      },
    });
    assert.equal((await book(sharedDate)).status, 409);
    await expect(`/tattoo/sessions/${tattoo.id}/cancel`, artist, 200, "POST", { resolution: "no_payment", reason: "QA" });
    assert.deepEqual((await expect(slotsPath, undefined, 200, "GET", undefined, clinic.slug)).slots.map((slot) => slot.time), ["11:00", "11:30"]);

    // A clínica liberou o horário, mas uma pendência de outro dia tira
    // somente a disponibilidade pública do profissional em atraso.
    await withTenantSchema(clinic.tenant.id, db => db.run(
      "UPDATE appointments SET appointment_date='2020-01-02',status='em_atendimento' WHERE id=?",
      [existing.id],
    ));
    try {
      assert.deepEqual((await expect(slotsPath, undefined, 200, "GET", undefined, clinic.slug)).slots, []);
      assert.deepEqual((await expect(datesPath, undefined, 200, "GET", undefined, clinic.slug)).dates, []);
      assert.equal((await book(sharedDate)).status, 409);
    } finally {
      await withTenantSchema(clinic.tenant.id, db => db.run(
        "UPDATE appointments SET appointment_date=?,status=?,started_at=NULL WHERE id=?",
        [sharedDate, existing.status, existing.id],
      ));
    }
    const raceDate = "2031-03-12";
    const racing = await Promise.all([
      book(raceDate),
      req("/tattoo/sessions", { token: artist, method: "POST", body: {
        ...session, appointment_date: raceDate, appointment_time: "11:00",
      } }),
    ]);
    assert.deepEqual(racing.map((result) => result.status).sort(), [201, 409], JSON.stringify(racing));
    await withTenantSchema(clinic.tenant.id, async (db) => {
      assert.equal((await db.get("SELECT count(*)::int AS count FROM appointments WHERE appointment_date=?", [raceDate])).count, 1);
    });
  } finally {
    await withTenantSchema(clinic.tenant.id, (db) => db.run("DELETE FROM catalog_settings WHERE key='agenda_shared_space'"));
  }
});

test("tatuador com pendência vencida só recebe nova sessão por exceção auditada", async () => {
  const client = await expect("/tattoo/clients", artist, 201, "POST", {
    full_name: "Cliente QA da exceção", phone: "11941114445",
  });
  const input = {
    client_id: client.id, project_name: "Exceção", procedure: "Tatuagem", description: "Sessão QA",
    appointment_date: "2031-03-18", appointment_time: "11:00", duration_minutes: 60, total_value: 100,
  };
  const started = await expect("/tattoo/sessions", artist, 201, "POST", input);
  await withTenantSchema(clinic.tenant.id, db => db.run(
    "UPDATE appointments SET appointment_date='2020-01-05',status='em_atendimento' WHERE id=?",
    [started.id],
  ));
  const path = "/tattoo/sessions?professional_id=" + artistId;
  const override = { ...input, schedule_override_reason: "Autorização para remarcação" };
  try {
    await expect(path, artist, 409, "POST", override);
    await expect(path, admin, 409, "POST", input);
    const created = await expect(path, admin, 201, "POST", override);
    await withTenantSchema(clinic.tenant.id, async db => {
      const entry = await db.get("SELECT * FROM audit_events WHERE action='schedule_override' AND entity_id=?", [String(created.id)]);
      assert.equal(entry.reason, override.schedule_override_reason);
      assert.equal(entry.metadata.professional_id, artistId);
      assert.deepEqual(entry.metadata.pending_ids, [started.id]);
      assert.ok(entry.actor_user_id && entry.created_at);
    });
    await expect(path, artist, 409, "POST", { ...override, appointment_time: "13:00" });
    await expect("/tattoo/sessions/"+created.id+"/cancel", artist, 200, "POST", {resolution:"no_payment",reason:"Teste"});
  } finally {
    await expect("/tattoo/sessions/"+started.id+"/cancel", artist, 200, "POST", {resolution:"no_payment",reason:"Teste"});
  }
});

test("conclui sem estoque e baixa o saldo em pagamentos parciais rastreáveis", async () => {
  const pathToSession="/tattoo/sessions/"+sessionId;
  await expect(pathToSession+"/complete",artist,409,"POST",{});
  const {item}=await expect(pathToSession+"/anamnesis",artist,201,"POST",{});
  const signedBody={
    ...item.draft,revision:item.revision,template_version:2,accepted:true,
    personal:{...item.draft.personal,full_name:"Cliente compartilhada",cpf:"11144477735",birth_date:"2010-12-31"},
    answers:item.draft.answers.map(answer=>({...answer,answer:false})),
    guardian:{name:"Pessoa Responsável",relationship:"Mãe",rg:"1234567",present:true},
    guardian_signature:[[[80,280],[480,755],[830,380]]],
    professional_signature:[[[60,210],[400,750],[800,350]]],
    signature:[[[50,200],[410,700],[850,300]]]
  };
  const sign="/tattoo/clients/"+clientId+"/anamneses/"+item.id+"/sign";
  for(const invalid of [{guardian:null},{guardian:{...signedBody.guardian,present:false}},{guardian_signature:[]},{professional_signature:[]}])
    await expect(sign,artist,400,"POST",{...signedBody,...invalid});
  const remote = "/public/tattoo-form";
  const share = pathToSession+"/share";
  const expired=await expect(share,artist,201,"POST",{});
  await withTenantSchema(clinic.tenant.id,db=>db.run("UPDATE tattoo_anamnesis_versions SET share_expires_at=now()-interval '1 minute' WHERE id=?",[item.id]));
  await expect(remote,null,404,"POST",{token:expired.token},clinic.slug);
  const old = await expect(share,artist,201,"POST",{});
  const {token} = await expect(share+"?professional_id="+artistId,admin,201,"POST",{});
  await expect(remote,null,404,"POST",{token:old.token},clinic.slug);
  await expect(remote,null,404,"POST",{token},otherClinic.slug);
  const blank = await expect(remote,null,200,"POST",{token},clinic.slug);
  assert.equal(blank.draft.personal.full_name,"");
  assert.equal(blank.draft.personal.cpf,"");
  assert.ok(blank.draft.answers.every(row=>row.answer===null));
  await expect(remote,null,400,"POST",{token,submission:{...signedBody,signature:[]}},clinic.slug);
  await expect(remote,null,200,"POST",{token,submission:signedBody},clinic.slug);
  await expect(remote,null,404,"POST",{token,submission:signedBody},clinic.slug);
  const formPath=sign.slice(0,-5);
  const firstSubmission=(await expect(formPath,artist,200)).item;
  await expect(formPath+"/return",colleague,404,"POST",{revision:firstSubmission.revision});
  await expect(formPath+"/return",artist,200,"POST",{revision:firstSubmission.revision});
  const second=await expect(share,artist,201,"POST",{});
  await expect(remote,null,200,"POST",{token:second.token,submission:signedBody},clinic.slug);
  const received=(await expect(formPath,artist,200)).item;
  assert.ok(received.remote_submission);
  await expect(pathToSession+"/complete",artist,409,"POST",{});
  const review = {...signedBody,revision:received.revision,personal:{full_name:"Alteração indevida"}};
  await expect(sign,artist,400,"POST",{...review,guardian_signature:[]});
  const final = (await expect(sign,artist,200,"POST",review)).item;
  assert.equal(final.snapshot.personal.full_name,signedBody.personal.full_name);
  assert.ok(final.snapshot.signatures.client.remote);
  assert.ok((await expect("/tattoo/anamneses",artist,200)).items.some(row=>row.id===received.id && row.signed_at));
  const execution = await expect(`/tattoo/sessions/${sessionId}/complete`, artist, 200, "POST", {

    amount: 150,
    method: "Dinheiro",
    executed_minutes: 155,
  });
  const record = await expect(`/service-executions/${execution.id}`, admin, 200);
  assert.equal(record.product_subtotal, 0);
  assert.ok(record.items.every((item) => item.item_type === "service"));
  const path = `/tattoo/sessions/${sessionId}/payments`;
  await expect(path, colleague, 404, "POST", { amount: 100, method: "Pix", key: "payment-colleague" });
  const first = { amount: 75, method: "Pix", key: "payment-first" };
  await expect(path, artist, 200, "POST", first);
  await expect(path, artist, 200, "POST", first);
  await expect(path, artist, 200, "POST", { amount: 125, method: "Dinheiro", key: "payment-second" });
  await expect(path, artist, 400, "POST", { amount: 1, method: "Pix", key: "payment-too-much" });
  const profile = await expect(`/tattoo/clients/${clientId}`, artist, 200);
  const completed = profile.sessions.find((item) => item.id === sessionId);
  assert.deepEqual(
    [completed.status, completed.tattoo_executed_minutes, completed.remaining_value],
    ["atendido", 155, 0],
  );
  assert.equal(profile.payments.length, 4);
  assert.equal(
    profile.payments.reduce((sum, item) => sum + item.amount, 0),
    450,
  );
  const finance = await expect(`/tattoo/finance?from=${localDate()}&to=${localDate()}`, artist, 200);
  assert.equal(finance.summary.received, 450);
  assert.equal((await expect("/tattoo/overview", artist, 200)).stats.revenue, 450);
});

test("mesclagem administrativa preserva projetos e vínculo do cliente", async () => {
  const target = await expect("/clients", admin, 201, "POST", {
    full_name: "Cadastro destino",
    whatsapp: "11911114444",
  });
  await expect(`/clients/${clientId}/merge`, admin, 200, "POST", {
    target_client_id: target.id,
    reason: "Consolidação do cadastro",
    confirmation: "MESCLAR CLIENTES",
  });
  const profile = await expect(`/tattoo/clients/${target.id}`, artist, 200);
  assert.equal(profile.projects[0].id, projectId);
  assert.equal(profile.sessions.length, 2);
});

test("calcula idade no aniversário, valida calendário e recusa data futura", () => {
  assert.equal(tattooAge("2000-12-03", "2026-12-02"), 25);
  assert.equal(tattooAge("2000-12-03", "2026-12-03"), 26);
  assert.equal(tattooAge("2001-02-29", "2026-12-03"), null);
  assert.equal(tattooAge("2026-12-04", "2026-12-03"), null);
});

test("rascunho, assinatura, histórico e PDF da tatuagem funcionam com acesso restrito", async () => {
  const data = { full_name: "Pessoa Teste Anamnese", cpf: "529.982.247-25", birth_date: "1990-12-03" };
  const byCpf = await expect("/tattoo/clients", artist, 201, "POST", data);
  const duplicate = await expect("/tattoo/clients", artist, 201, "POST", { ...data, full_name: "Nome Alternativo" });
  assert.equal(duplicate.id, byCpf.id);
  await expect("/tattoo/clients", artist, 400, "POST", { ...data, cpf: "111.111.111-11" });
  const base = `/tattoo/clients/${byCpf.id}/anamneses`;
  const list = await expect(base, artist, 200);
  assert.equal(list.template.questions.length, 19);
  assert.equal(list.items.length, 0);
  const { item } = await expect(base, artist, 201, "POST", {});
  assert.equal((await expect(base, artist, 201, "POST", {})).item.id, item.id);
  assert.equal(item.draft.personal.cpf, "52998224725");

  const path = `${base}/${item.id}`;
  const sign = `${path}/sign`;
  const saved = await expect(path, artist, 200, "PATCH", { ...item.draft, revision: item.revision });
  await expect(path, artist, 409, "PATCH", { ...item.draft, revision: item.revision });
  await expect(sign, artist, 400, "POST", { ...item.draft, revision: saved.item.revision, template_version: 1 });

  const complete = {
    ...saved.item.draft,
    revision: saved.item.revision,
    template_version: 2,
    personal: { ...saved.item.draft.personal, age: 999 },
    answers: saved.item.draft.answers.map((answer) => ({ ...answer, answer: answer.key === "allergies", detail: "" })),
    procedure: { region: "Antebraço", description: "Flores e linhas finas", value: "320,00" },
    accepted: false,
    image: { internal: true, publicity: false },
    professional_signature: [[[60, 210], [400, 750], [800, 350]]],
    signature: [[[50, 200], [410, 700], [850, 300]]],
  };
  await expect(sign, artist, 400, "POST", complete);
  complete.answers.find((answer) => answer.key === "allergies").detail = "Alergia declarada no teste.";
  await expect(sign, artist, 400, "POST", complete);
  complete.accepted = true;
  await expect(sign, artist, 400, "POST", { ...complete, personal: { ...complete.personal, cpf: "12345678900" } });
  await expect(sign, artist, 400, "POST", { ...complete, signature: [[[50, 50], [50, 50]]] });
  await expect(sign, artist, 409, "POST", { ...complete, template_version: 99 });
  await expect(sign, artist, 400, "POST", { ...complete, professional_signature: [] });
  const signed = (await expect(sign, artist, 200, "POST", complete)).item;
  assert.equal(signed.snapshot.age, tattooAge("1990-12-03"));
  assert.equal(signed.snapshot.personal.age, undefined);
  assert.equal(signed.snapshot.template.consent, list.template.consent);
  assert.equal(signed.snapshot.answers.find((answer) => answer.key === "allergies").detail, "Alergia declarada no teste.");
  assert.deepEqual(signed.snapshot.image, { publicity: false, internal: true });
  assert.deepEqual(signed.signature, complete.signature);
  assert.ok(signed.signed_at);
  await expect(path, artist, 409, "PATCH", { ...complete, revision: signed.revision });

  await withTenantSchema(clinic.tenant.id, async (db) => {
    await assert.rejects(db.run("UPDATE tattoo_anamnesis_versions SET draft='{}' WHERE id=?", [item.id]), { code: "23514" });
    await assert.rejects(db.run("DELETE FROM tattoo_anamnesis_versions WHERE id=?", [item.id]), { code: "23514" });
  });
  const next = (await expect(base, artist, 201, "POST", {})).item;
  assert.equal(next.version, 2);
  assert.equal(next.signed_at, null);
  assert.equal(next.draft.accepted, false);
  assert.equal(next.signature, null);
  assert.equal((await expect(base, artist, 200)).items.length, 2);
  assert.deepEqual((await expect(path, artist, 200)).item.snapshot, signed.snapshot);

  const pdf = await fetch(`${BASE}${path}/pdf`, { headers: { Authorization: `Bearer ${artist}` } });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.match(pdf.headers.get("cache-control"), /no-store/);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  await expect(`${base}/${next.id}/pdf`, artist, 409);
  await expect(`${path}/pdf`, colleague, 404);
  await expect(path, piercer, 403);
  await expect(`${path}?professional_id=${artistId}`, admin, 200);
  await expect(path, artist, 403, "GET", undefined, otherClinic.slug);
  await expect(path, null, 401, "GET", undefined, clinic.slug);
  const audit = await withTenantSchema(clinic.tenant.id, (db) => db.all(
    "SELECT action,after_data,metadata FROM audit_events WHERE entity_type='tattoo_anamnesis' AND entity_id=?",
    [String(item.id)],
  ));
  assert.ok(audit.some((event) => event.action === "anamnesis_export"));
  assert.ok(audit.every((event) => event.after_data === null && event.metadata === null));
});

test("idade segue aniversário e responsável admite CPF ou RG",async()=>{
  const {normalizeTattooAnamnesis,tattooAnamnesisTemplate}=await import("../src/services/tattooAnamnesis.js");
  const options={signing:true,today:"2026-12-16"};
  const form={personal:{full_name:"Nome Teste",cpf:"52998224725",birth_date:"2008-12-17",age:30},accepted:true,
    answers:tattooAnamnesisTemplate.questions.map(({key})=>({key,answer:false})),
    guardian:{name:"Nome Responsável",relationship:"Mãe",present:true,cpf:"11144477735"}};
  assert.equal(normalizeTattooAnamnesis(form,options).age,17);
  assert.equal(normalizeTattooAnamnesis({...form,personal:{...form.personal,birth_date:"2010-12-16"},guardian:{...form.guardian,cpf:"",rg:"1234567"}},options).age,16);
  assert.throws(()=>normalizeTattooAnamnesis({...form,guardian:{...form.guardian,cpf:""}},options),/CPF válido ou RG/);
  assert.throws(()=>normalizeTattooAnamnesis({...form,personal:{...form.personal,birth_date:""}},options),/nascimento/);
  assert.equal(normalizeTattooAnamnesis({...form,personal:{...form.personal,birth_date:"2008-12-16"}},options).guardian,null);
});
