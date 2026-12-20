import assert from "node:assert/strict";
import { test } from "node:test";
import { createTenant, deleteTenant, loginTenant, platformLogin, req } from "./helpers.mjs";
import { withTenantSchema } from "../src/db/tenantSession.js";
import { isPerforation } from "../src/config/procedureType.js";
import { localDate } from "../src/services/utils.js";

const services = [
  ["Anodização de joias", "Piercing"],
  ["Atualização (troca) de joia", "Piercing"],
  ["Avaliação de piercing ou projeto", "Avaliação", true],
  ["Colocação de joia adquirida na Aura Clinic", "Piercing", true],
  ["Consulta e avaliação de piercing", "Piercing"],
  ["Consultoria para montagem de orelha (Ear Styling)", "Piercing"],
  ["Curso Individual de Body Piercing", "Piercing"],
  ["Laserterapia (1 sessão)", "Piercing"],
  ["Limpeza profissional de joias", "Piercing"],
  ["Mentoria para Piercers", "Piercing", true],
  ["Pacote de 4 sessões de laserterapia", "Piercing"],
  ["Perfuração com joia em titânio grau implante", "Piercing", false, true],
  ["Piercing Dental (Tooth Gem)", "Outro"],
  ["Remoção de joias difíceis", "Piercing"],
  ["Remoção microdermal", "Piercing"],
  ["Retorno", "Piercing"],
  ["Tratamento de granuloma", "Piercing"],
];

test("o tipo de perfuração explícito prevalece e a categoria comercial não classifica procedimentos", () => {
  assert.equal(isPerforation("Procedimento com nome comercial", true), true);
  assert.equal(isPerforation("Perfuração com joia em titânio grau implante", false), false);
  assert.equal(isPerforation("Piercing Dental (Tooth Gem)"), false);
});

test("os 17 serviços da Aura Clinic finalizam de acordo com o tipo, inclusive os cadastros desativados após agendar", async () => {
  const platform = await platformLogin();
  const clinic = await createTenant("qa-aura-biosseguranca");
  try {
    const { token } = await loginTenant(clinic.slug, clinic.adminEmail, clinic.adminPassword);
    const api = (path, method = "GET", body) => req(path, { token, tenant: clinic.slug, method, body });
    const professional = await api("/professionals", "POST", { name: "Profissional de biossegurança QA" });
    assert.equal(professional.status, 201, JSON.stringify(professional.json));
    const futureDate = localDate(new Date(Date.now() + 7 * 86400000));
    for (const [index, [name, category, deactivate, perforation]] of services.entries()) {
      const createdService = await api("/services", "POST", { name, category, duration_minutes: 30, price: 60, deposit_value: 0 });
      assert.equal(createdService.status, 201, JSON.stringify(createdService.json));
      const appointment = await api("/appointments", "POST", {
        full_name: "Cliente de biossegurança QA",
        whatsapp: "11987651234",
        professional_id: professional.json.id,
        service_id: createdService.json.id,
        procedure: name,
        piercing_region: "Região QA",
        appointment_date: futureDate,
        appointment_time: `${String(8 + Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`,
        duration_minutes: 30,
        status: "confirmado",
      });
      assert.equal(appointment.status, 201, `${name}: ${JSON.stringify(appointment.json)}`);
      if (deactivate) {
        const inactive = await api(`/services/${createdService.json.id}`, "PATCH", { is_active: false });
        assert.equal(inactive.status, 200, JSON.stringify(inactive.json));
      }
      const path = `/appointments/${appointment.json.id}`;
      const panel = path + "/chemical-indicators";
      const complete = () => api(path + "/complete", "POST", { payments: [] });
      const review = await api(panel);
      assert.equal(review.json.requires_indicators, Boolean(perforation), name);
      if (!perforation) {
        const completed = await complete();
        assert.equal(completed.status, 200, `${name}: ${JSON.stringify(completed.json)}`);
        assert.equal(completed.json.status, "atendido");
        assert.equal((await api(panel)).json.indicators.length, 0, name);
        continue;
      }
      const register = (indicator_kind, result = "aprovado") => api(panel, "POST", {
        indicator_kind, result, identification: "Registro QA",
      });
      const closeConfirmed = () => api(path + "/complete", "POST", { indicator_confirmed: true, payments: [] });
      const assertBlocked = async (responsePromise) => {
        const response = await responsePromise;
        assert.equal(response.status, 400, JSON.stringify(response.json));
        assert.match(response.json.error, /indicadores químico e biológico/);
      };
      await assertBlocked(closeConfirmed());
      assert.equal((await register("unknown")).status, 400);
      const rejected = await register("biological", "reprovado");
      assert.equal(rejected.status, 201);
      await assertBlocked(closeConfirmed());
      const chemical = await register("chemical");
      assert.equal(chemical.status, 201);
      assert.deepEqual(chemical.json.review_indicator_ids, []);
      await assertBlocked(closeConfirmed());
      const biological = await register("biological");
      assert.equal(biological.status, 201);
      await assertBlocked(closeConfirmed());
      assert.equal((await api(`${panel}/${rejected.json.indicator.id}/void`, "POST", { reason: "Registro de QA corrigido" })).status, 200);
      const ids = [chemical.json.indicator.id, biological.json.indicator.id];
      assert.deepEqual((await api(panel)).json.review_indicator_ids, ids);
      await assertBlocked(complete());
      const completed = await closeConfirmed();
      assert.equal(completed.status, 200, JSON.stringify(completed.json));
      const audit = await withTenantSchema(clinic.tenant.id, (db) =>
        db.get("SELECT created_at, actor_user_id, metadata FROM audit_events WHERE action='chemical_indicator_review' AND entity_id=?",
          [String(appointment.json.id)]));
      assert.ok(audit.created_at && audit.actor_user_id);
      assert.deepEqual(audit.metadata.indicators, ids);
      assert.equal(audit.metadata.professional_id, professional.json.id);
    }
  } finally {
    await deleteTenant(platform, clinic.tenant.id, clinic.slug);
  }
});
