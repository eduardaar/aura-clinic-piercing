// Execute pelo test:isolated com o Vite local apontando para a porta de teste.
// O Playwright é opcional e pode vir de uma instalação externa.
const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
import { test } from "node:test";
import assert from "node:assert/strict";
import { req, createTenant, loginTenant } from "../tests/helpers.mjs";
import { withTenantSchema } from "../src/db/tenantSession.js";
const host = "http://127.0.0.1:5297";
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/aura_qa_\d+_\d+$/);
assert.match(process.env.TEST_API_URL || "", /^http:\/\/localhost:\d+\/api$/);

test("Interface e API em banco temporário", { timeout: 90_000 }, async () => {
  const clinic = await createTenant("tattoo-web");
  const admin = await loginTenant(clinic.slug, clinic.adminEmail, clinic.adminPassword);
  const api = async (path, body, method = body ? "POST" : "GET") => {
    const response = await req(path, { body, method, tenant: clinic.slug, token: admin.token });
    assert.ok(response.status < 300, path + " " + response.status + " " + response.json?.error);
    return response.json;
  };
  await api("/subscription", { plan_code: "studio" }, "PATCH");
  const pro = await api("/professionals", { name: "Tatuador QA", professional_category: "tattoo" });
  const path = (part) => "/tattoo/" + part + "?professional_id=" + pro.id;
  const client = await api(path("clients"), { phone: "11911113333", full_name: "Pessoa Teste" });
  const session = await api(path("sessions"), {
    client_id: client.id,
    project_name: "Floral",
    procedure: "Tatuagem",
    description: "Primeira sessão",
    piercing_region: "Antebraço",
    appointment_date: new Date().toLocaleDateString("sv-SE", { timeZone: "America/Bahia" }),
    appointment_time: "15:00",
    duration_minutes: 60,
    total_value: 100,
  });
  const link = await api(path("sessions/" + session.id + "/share"), {});
  const product = await api("/jewelry", {
    name: "Argola QA",
    category: "Argolas",
    sale_value: 100,
    can_sell: true,
    can_publish: true,
    can_use_in_service: true,
    is_catalog_active: true,
    is_published: true,
    virtual_store_active: true,
    photo_url: "https://cdn.example.test/joia.png",
    variants: [
      { variation_name: "Dourada", color: "Dourado", quantity: 12, sale_value: 100, price_manually_overridden: 1 },
    ],
  });
  const banner = (title, sort_order) => ({
    title,
    sort_order,
    is_active: true,
    image_url: "https://cdn.example.test/desktop.png",
    mobile_image_url: "https://cdn.example.test/mobile.png",
    button_link: "/catalogo?category=labret",
    button_text: "Ver oferta",
  });
  const draft = await api(
    "/catalog-customization",
    {
      expected_draft_version: 0,
      settings: { whatsapp_phone: "71999999999" },
      banners: [banner("Primeiro", 1), banner("Segundo", 2), { ...banner("Oculto", 3), is_active: false }],
      catalogSections: [{ section_key: "hero-1", section_type: "hero", is_active: true, sort_order: 1 }],
    },
    "PATCH",
  );
  await api("/catalog-customization/publish", { expected_draft_version: draft.version.draft });
  for (const engine of [webkit, chromium]) {
    const mobile = engine === webkit;
    const browser = await engine.launch({ executablePath: mobile ? process.env.WEBKIT_BIN : process.env.CHROMIUM_BIN });
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 870 },
      isMobile: mobile,
      hasTouch: true,
    });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (res) => {
      if (res.status() >= 400) console.log("HTTP", res.status(), new URL(res.url()).pathname);
    });
    await page.route("**/*", (r) =>
      new URL(r.request().url()).origin === host && !r.request().url().endsWith("/logo-qa.png")
        ? r.continue()
        : r.fulfill({
            contentType: "image/png",
            body: Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
              "base64",
            ),
          }),
    );
    const visit = (url) => page.goto(host + url + "?t=" + clinic.slug);
    const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
    const next = () => click("Avançar");
    const sign = async (sel, start) => {
      const canvas = page.locator(sel).first();
      await canvas.scrollIntoViewIfNeeded();
      const r = await canvas.boundingBox();
      if (start === 25) {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x ? [{ x, y }] : [] });
        await touch("touchStart", r.x + 20, r.y + 41);
        await touch("touchMove", r.x + 90, r.y + 98);
        await touch("touchMove", r.x + 135, r.y + 64);
        await touch("touchEnd");
        return;
      }
      await page.mouse.move(r.x + start, r.y + 45);
      await page.mouse.down();
      await page.mouse.move(r.x + 130, r.y + 104, { steps: 9 });
      await page.mouse.up();
    };
    try {
      await visit("/catalogo");
      const hero = page.locator(".public-banner__image,.boutique-hero-media img").first();
      await hero.waitFor();
      assert.ok((await hero.evaluate((el) => el.currentSrc)).endsWith(mobile ? "mobile.png" : "desktop.png"));
      assert.ok(["cover", "contain"].includes(await hero.evaluate((el) => getComputedStyle(el).objectFit)));
      assert.equal(await page.getByText("Oculto", { exact: true }).count(), 0);
      if (process.env.QA_SCREENSHOTS)
        await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/banners-" + (mobile ? "celular" : "desktop") + ".png" });
      await click("Próximo banner");
      await page.getByText("Segundo", { exact: true }).first().waitFor();
      const href = await page.getByText("Ver oferta", { exact: true }).first().getAttribute("href");
      assert.ok(href.includes("category=labret") && href.includes(clinic.slug));
      await hero.evaluate((el) => el.decode());
      assert.ok(
        await hero.evaluate((el) => el.naturalWidth > 0 && el.getBoundingClientRect().width <= window.innerWidth + 1),
      );
      console.log("Banner e navegação", engine.name());
      await visit("/catalogo/produto/" + product.id);
      await click("Adicionar 1 ao carrinho");
      assert.match(await page.locator(".catalog-cart article img").first().getAttribute("src"), /joia.png/);
      await page.locator(".cart-quantity button").last().click();
      await page
        .getByText(/Subtotal.*200,00/)
        .first()
        .waitFor();
      const checkout = page.locator("a.whatsapp-checkout").first();
      const wa = new URL(await checkout.getAttribute("href"));
      assert.match(wa.searchParams.get("text"), /Argola/i);
      assert.match(wa.searchParams.get("text"), /Valor unitário: .*100,00/);
      assert.match(wa.searchParams.get("text"), /Subtotal: .*200,00/);
      assert.equal(wa.pathname, "/5571999999999");
      assert.match(wa.searchParams.get("text"), /Quantidade: 2/);
      assert.match(wa.searchParams.get("text"), /Total do pedido: .*200,00/);
      if (process.env.QA_SCREENSHOTS)
        await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/cart-" + engine.name() + ".png" });
      const over = await page
        .locator(".catalog-cart .catalog-drawer")
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      assert.ok(over <= 1, "overflow cart " + over);
      await page.locator(".cart-quantity button").first().click();
      await click("Remover");
      assert.equal(await checkout.count(), 0);
      console.log("Carrinho e WhatsApp", engine.name());
      assert.deepEqual(errors, []);
      await page.goto(host + "/ficha-tatuagem?t=" + clinic.slug + "#" + link.token);
      await page.getByLabel("Nome completo", { exact: false }).first().fill("Pessoa Teste");
      if (mobile) {
        if (process.env.QA_SCREENSHOTS) await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/remote.png" });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        continue;
      }
      await page.getByLabel("CPF").first().fill("52998224725");
      await page.locator("input[type=date]").first().fill("1990-12-20");
      await next();
      for (let i = 0; i < 3; i++) {
        const fields = page.locator(".tattoo-health-question");
        await fields.first().waitFor();
        for (const field of await fields.all()) await field.getByText("Não", { exact: true }).click();
        if (!i) {
          await fields.first().getByText("Sim", { exact: true }).click();
          await page.locator(".tattoo-risk").waitFor();
        }
        await next();
      }
      await next();
      await page.getByRole("checkbox").first().click();
      await next();
      await sign(".tattoo-signature-pad", 25);
      await page.getByRole("checkbox").first().click();
      await click("Assinar e enviar");
      await page.getByText("Ficha enviada").waitFor();
      console.log("remote ok");
      await page.evaluate((admin) => localStorage.setItem("aura-session", JSON.stringify(admin)), admin);
      await visit("/app/tatuagem");
      await page.getByRole("tab", { name: "Ficha de anamnese" }).click();
      await click("Continuar");
      for (let i = 0; i < 6; i++) await next();
      await sign(".tattoo-signature-pad", 45);
      await page.getByRole("checkbox").first().click();
      await click("Assinar e finalizar");
      await click("Visualizar PDF");
      await page.getByText("Abrir PDF para impressão").waitFor();
      console.log("admin review PDF ok");
      await visit("/app/tatuagem");
      await page.getByText("Gestão de tatuagem").waitFor();
      await click("Nova ficha de anamnese");
      const sessionPicker = page.getByRole("dialog", { name: "Escolher sessão para a ficha" });
      const sessionOption = sessionPicker.getByRole("button", { name: /Pessoa Teste.*Floral/ });
      await sessionOption.waitFor();
      assert.equal(await sessionOption.count(), 1);
      await sessionOption.click();
      await click("Preenchimento no estúdio");
      const initialForm = page.getByRole("dialog", { name: "Anamnese do Cliente" });
      await initialForm.getByLabel("E-mail", { exact: true }).fill("rascunho@example.test");
      const savedDraft = page.waitForResponse((response) =>
        response.request().method() === "PATCH" && /\/anamneses\/\d+/.test(response.url()),
      );
      await click("Salvar rascunho");
      assert.ok((await savedDraft).ok());
      await initialForm.getByRole("button", { name: "Fechar", exact: true }).click();
      await initialForm.waitFor({ state: "hidden" });
      await page
        .locator(".tattoo-today")
        .getByText(/Alterar/)
        .first()
        .waitFor();
      if (process.env.QA_SCREENSHOTS) await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/painel.png" });
      await page
        .locator(".tattoo-today")
        .getByText(/Alterar/)
        .first()
        .click();
      await page.setViewportSize({ width: 1024, height: 768 });
      await click("Anamnese do Cliente");
      await click("Preenchimento no estúdio");
      const studio = page.locator(".tattoo-anamnesis-studio");
      const archive = studio.getByRole("complementary", { name: "Fichas arquivadas" });
      await archive.getByText("Assinada", { exact: true }).first().waitFor();
      await studio.getByText("Ficha de anamnese · Tatuagem", { exact: true }).waitFor();
      assert.equal(await studio.getByLabel("E-mail", { exact: true }).inputValue(), "rascunho@example.test");
      const studioLayout = () => studio.evaluate((element) => {
        const form = element.querySelector(".tattoo-anamnesis-main").getBoundingClientRect();
        const archive = element.querySelector(".tattoo-anamnesis-archive").getBoundingClientRect();
        return { sideBySide: form.right <= archive.left + 1, overflow: element.scrollWidth - element.clientWidth };
      });
      assert.deepEqual(await studioLayout(), { sideBySide: true, overflow: 0 });
      if (process.env.QA_SCREENSHOTS)
        await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/ficha-tablet.png" });
      await page.setViewportSize({ width: 390, height: 844 });
      assert.deepEqual(await studioLayout(), { sideBySide: false, overflow: 0 });
      if (process.env.QA_SCREENSHOTS)
        await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/ficha-celular.png" });
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.getByLabel("Nome completo", { exact: false }).first().fill("Pessoa Teste");
      await page.getByLabel("CPF").first().fill("52998224725");
      await page.locator("input[type=date]").last().fill("1990-12-20");
      await next();
      for (let i = 0; i < 3; i++) {
        const fields = page.locator(".tattoo-health-question");
        await fields.first().waitFor();
        const before = await fields.first().locator("legend").innerText();
        for (const field of await fields.all()) await field.getByText("Não", { exact: true }).click();
        await next();
        await page.waitForFunction(
          (before) => document.querySelector(".tattoo-health-question legend")?.innerText !== before,
          before,
        );
      }
      await next();
      await page.locator(".tattoo-anamnesis").getByRole("checkbox").first().click();
      await next();
      await sign("canvas.tattoo-signature-pad[aria-label*='profissional']", 44);
      await sign("canvas.tattoo-signature-pad[aria-label*='cliente']", 25);
      await page.locator(".tattoo-anamnesis").getByRole("checkbox").first().click();
      await click("Assinar e finalizar");
      await click("Visualizar PDF");
      await page.getByText("Abrir PDF para impressão").waitFor();
      console.log("tablet ok");
      await page.setViewportSize({ width: 1366, height: 870 });
      for (const tab of ["Clientes", "Ficha de anamnese"]) {
        await visit("/app/tatuagem");
        await page.getByRole("tab", { name: tab, exact: true }).click();
        if (tab === "Clientes") {
          await page
            .getByRole("button", { name: /Pessoa Teste/ })
            .first()
            .click();
          await click("Consultar fichas");
          await click("Consultar");
        } else await click("Visualizar e imprimir");
        await click("Visualizar PDF");
        await page.getByText("Abrir PDF para impressão").waitFor();
      }
      console.log("Histórico e impressão nas duas abas");
      const offer = await api("/promotions", {
        name: "Oferta QA",
        discount_type: "percent",
        discount_value: 20,
        status: "active",
        product_ids: String(product.id),
        visible_in_catalog: 1,
      });
      await visit("/app/catalogo");
      await click("Banners");
      await page.getByText("Banner principal e carrossel", { exact: true }).waitFor();
      await visit("/app/catalogo/banners");
      await page.getByText("Banner principal e carrossel", { exact: true }).waitFor();
      await page.getByText(/Computador · 1600 × 500 px/).first().waitFor();
      await page.getByText(/Celular · 960 × 1200 px/).first().waitFor();
      await click("Novo banner");
      assert.equal(await page.getByText("Destino do banner", { exact: true }).count(), 4);
      const bannerEditor = page.locator(".custom-list article").last();
      await bannerEditor.getByLabel("Título", { exact: true }).fill("Destaque QA editado");
      await bannerEditor.getByRole("combobox", { name: "Destino do banner" }).click();
      await page
        .getByRole("option", { name: /Promoção · / })
        .first()
        .click();
      assert.equal(await bannerEditor.getByLabel("Link do botão").inputValue(), "/catalogo?promotion=" + offer.id);
      await bannerEditor.getByRole("combobox", { name: "Destino do banner" }).click();
      await page.getByRole("option", { name: "WhatsApp", exact: true }).click();
      const file = {
        name: "teste.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
          "base64",
        ),
      };
      for (const input of await bannerEditor.locator("input[type=file]").all()) {
        await input.setInputFiles(file);
        await click("Confirmar edição");
        await page.getByRole("button", { name: "Confirmar edição" }).waitFor({ state: "hidden" });
      }
      assert.equal(await bannerEditor.locator(".image-upload-preview img").count(), 2);
      const saved = page.waitForResponse(
        (r) => r.request().method() === "PATCH" && r.url().includes("catalog-customization"),
      );
      await click("Salvar rascunho");
      assert.ok((await saved).ok());
      const stored = (await api("/catalog-customization")).banners.at(-1);
      assert.ok(stored.image_url.includes("/uploads/") && stored.mobile_image_url.includes("/uploads/"));
      assert.deepEqual(errors, []);
      assert.equal(stored.button_link, "https://wa.me/5571999999999");
      assert.equal(stored.title, "Destaque QA editado");
      assert.ok(!(await req("/catalog", { tenant: clinic.slug })).json.banners.some((banner) => banner.title === stored.title));
      await click("Abrir prévia");
      await page.getByRole("dialog", { name: "Prévia do catálogo" }).waitFor();
      await page.keyboard.press("Escape");
      await click("Publicar");
      await click("Publicar agora");
      await page.getByText("Catálogo publicado.", { exact: true }).first().waitFor();
      const visible = (await req("/catalog", { tenant: clinic.slug })).json.banners;
      assert.equal(visible.length, 3);
      assert.ok(visible.some((b) => b.image_url === stored.image_url && b.button_link === stored.button_link));
      await bannerEditor.getByRole("button", { name: "Excluir banner", exact: true }).click();
      const deleteBanner = page.getByRole("dialog", { name: "Confirmar exclusão" });
      await deleteBanner.getByLabel("Digite SIM para confirmar").fill("SIM");
      await deleteBanner.getByRole("button", { name: "Excluir", exact: true }).click();
      await deleteBanner.waitFor({ state: "hidden" });
      const republished = page.waitForResponse((response) =>
        response.request().method() === "POST" && response.url().endsWith("/catalog-customization/publish"),
      );
      await click("Publicar");
      await click("Publicar agora");
      assert.ok((await republished).ok());
      assert.ok(!(await req("/catalog", { tenant: clinic.slug })).json.banners.some((banner) => banner.title === stored.title));
      console.log("admin banner ok");

      const artistCredentials = { email: "tatuador-qa@example.test", password: "SenhaTattooTeste123" };
      await api("/users", { ...artistCredentials, name: "Tatuador QA", role: "tattoo", professional_id: pro.id });
      const artist = await loginTenant(clinic.slug, artistCredentials.email, artistCredentials.password);
      await page.evaluate((session) => localStorage.setItem("aura-session", JSON.stringify(session)), artist);
      await visit("/app/tatuagem");
      await page.getByRole("tab", { name: "Ficha de anamnese" }).click();
      await click("Visualizar e imprimir");
      const artistForm = page.getByRole("dialog", { name: "Anamnese do Cliente" });
      await artistForm.getByRole("complementary", { name: "Fichas arquivadas" }).getByText("Assinada").first().waitFor();
      await click("Visualizar PDF");
      await artistForm.getByText("Abrir PDF para impressão").waitFor();
      assert.deepEqual(errors, []);
      console.log("Ficha arquivada e PDF no perfil de tatuador");

      await page.evaluate((session) => localStorage.setItem("aura-session", JSON.stringify(session)), admin);
      const piercing = await api("/services", { name: "Perfuração QA", category: "Perfuração", duration_minutes: 30, price: 65 });
      const piercer = await api("/professionals", { name: "Profissional de perfuração QA", service_ids: [piercing.id] });
      const piercingAppointment = await api("/appointments", {
        full_name: "Cliente de perfuração QA",
        whatsapp: "11911118888",
        professional_id: piercer.id,
        service_id: piercing.id,
        procedure: piercing.name,
        piercing_region: "Hélix",
        appointment_date: new Date(Date.now() + 7 * 86400000).toLocaleDateString("sv-SE", { timeZone: "America/Bahia" }),
        appointment_time: "10:00",
        status: "confirmado",
      });
      await page.goto(host + "/app/agenda?t=" + clinic.slug + "&appointment=" + piercingAppointment.id);
      const review = page.getByRole("checkbox", { name: /Revisei e confirmo os indicadores/ });
      await review.waitFor();
      assert.equal(await review.isDisabled(), true);
      await click("Registrar indicador");
      const indicatorDialog = page.getByRole("dialog", { name: "Registrar indicador de biossegurança" });
      await indicatorDialog.getByLabel("Identificação/ciclo").fill("Ciclo de esterilização QA");
      await indicatorDialog.getByRole("combobox", { name: "Resultado" }).click();
      await page.getByRole("option", { name: "Aprovado", exact: true }).click();
      await indicatorDialog.getByRole("button", { name: "Registrar indicador", exact: true }).click();
      await indicatorDialog.waitFor({ state: "hidden" });
      await page.getByText("Indicador químico registrado.", { exact: true }).waitFor();
      assert.equal(await review.isDisabled(), true);
      await click("Registrar indicador");
      await indicatorDialog.getByRole("combobox", { name: "Classificação do indicador" }).click();
      await page.getByRole("option", { name: "Biológico", exact: true }).click();
      await indicatorDialog.getByLabel("Identificação/ciclo").fill("Registro biológico QA");
      await indicatorDialog.getByRole("combobox", { name: "Resultado" }).click();
      await page.getByRole("option", { name: "Aprovado", exact: true }).click();
      await indicatorDialog.getByRole("button", { name: "Registrar indicador", exact: true }).click();
      await indicatorDialog.waitFor({ state: "hidden" });
      await review.click();
      if (process.env.QA_SCREENSHOTS) {
        await review.scrollIntoViewIfNeeded();
        await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/indicadores-perfuracao.png" });
      }
      const completed = page.waitForResponse((response) =>
        response.request().method() === "POST" && response.url().endsWith(`/appointments/${piercingAppointment.id}/complete`),
      );
      await click("Revisar e finalizar");
      assert.ok((await completed).ok());
      const [closed] = await api(`/appointments?id=${piercingAppointment.id}`);
      assert.equal(closed.status, "atendido");
      assert.deepEqual(errors, []);
      console.log("Indicadores químico e biológico registrados e conferidos pela interface");

      await api("/availability/generate-weekly", {
        professional_id: piercer.id, weekdays: [0, 1, 2, 3, 4, 5, 6], start_time: "10:00", end_time: "17:00",
        buffer_minutes: 0,
      });
      const requestedDate = new Date(Date.now() + 8 * 86400000).toLocaleDateString("sv-SE", { timeZone: "America/Bahia" });
      const schedule = {
        full_name: "Solicitação online QA", whatsapp: "11911116666", professional_id: piercer.id,
        service_id: piercing.id, procedure: piercing.name, piercing_region: "Hélix", appointment_date: requestedDate,
      };
      const overdue = await api("/appointments", { ...schedule, appointment_time: "10:00" });
      const request = await api("/appointments", { ...schedule, appointment_time: "11:00", status: "awaiting_whatsapp_confirmation" });
      const oldDate = new Date(Date.now() - 2 * 86400000).toLocaleDateString("sv-SE", { timeZone: "America/Bahia" });
      await withTenantSchema(clinic.tenant.id, (db) =>
        db.run("UPDATE appointments SET status='em_atendimento', appointment_date=? WHERE id=?", [oldDate, overdue.id]),
      );
      await visit("/app/agenda");
      await click("Mais opções");
      await page.getByRole("menuitem", { name: "Solicitações online", exact: true }).click();
      const requestRow = page.locator(".appointment-list article").filter({ hasText: "Solicitação online QA" });
      const confirmBooking = requestRow.getByRole("button", { name: "Confirmar após receber WhatsApp" });
      await confirmBooking.click();
      await requestRow.getByLabel("Motivo da liberação administrativa").fill("Liberação no cenário de QA");
      const authorized = page.waitForResponse((response) =>
        response.request().method() === "PATCH" && response.url().endsWith(`/appointments/${request.id}`),
      );
      await confirmBooking.click();
      const confirmation = await authorized;
      assert.ok(confirmation.ok(), `Confirmação administrativa HTTP ${confirmation.status()}`);
      await requestRow.waitFor({ state: "hidden" });
      const exception = await withTenantSchema(clinic.tenant.id, async (db) => ({
        audit: await db.get("SELECT actor_user_id,created_at,reason,metadata FROM audit_events WHERE action='schedule_override' AND entity_id=?", [String(request.id)]),
        pending: await db.get("SELECT status FROM appointments WHERE id=?", [overdue.id]),
      }));
      assert.ok(exception.audit.actor_user_id && exception.audit.created_at);
      assert.equal(exception.audit.reason, "Liberação no cenário de QA");
      assert.deepEqual(exception.audit.metadata.pending_ids, [overdue.id]);
      assert.equal(exception.pending.status, "em_atendimento");
      assert.deepEqual(errors, []);
      console.log("Exceção administrativa motivada pela tela de solicitações, com auditoria");
    } finally {
      await browser.close();
    }
  }
});
