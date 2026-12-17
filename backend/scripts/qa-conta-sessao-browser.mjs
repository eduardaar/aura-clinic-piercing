// Rodar com test:isolated e Vite na porta 5297 com proxy para a API de teste.
import { test } from "node:test";
const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const host = "http://127.0.0.1:5297";
const assert = (await import("node:assert/strict")).default;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/aura_qa_\d+_\d+$/);
assert.match(process.env.TEST_API_URL || "", /^http:\/\/localhost:\d+\/api$/);
let browser, page, mobile, email, password, uid;
const by = (role, name) => page.getByRole(role, { name, exact: typeof name === "string" }).first(),
  click = (name) => by("button", name).click(),
  field = (name) => page.getByLabel(name, { exact: typeof name === "string" }).first(),
  fill = (name, s) => field(name).fill(s),
  sel = async (name, option) => {
    await by("combobox", name).click();
    await by("option", option).click();
  },
  go = (path) => page.goto(host + path),
  tab = (name) => by("tab", name).click();
const shot = async (name) => {
  await wait(250);
  if (process.env.QA_SCREENSHOTS)
    await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/" + (mobile ? "mobile-" : "web-") + name + ".png" });
  const w = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
  console.log(name, w);
  assert.ok(w[1] <= w[0] + 1, name + " com rolagem horizontal");
};
async function start(small) {
  mobile = small;
  uid = Date.now().toString(36);
  email = "teste." + uid + "@aura.example";
  password = "Teste!" + uid + "721";
  browser = await (mobile ? webkit : chromium).launch({
    executablePath: mobile ? process.env.WEBKIT_BIN : process.env.CHROMIUM_BIN,
  });
  page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
    hasTouch: true,
    isMobile: mobile,
  });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) console.log("HTTP", r.status(), new URL(r.url()).pathname);
  });
  await page.route("**/*", (r) => (new URL(r.request().url()).origin === host ? r.continue() : r.abort()));
}
async function signup() {
  await go("/cadastro");
  await page.locator("#au-a-name").fill("Estudio QA " + uid);
  await page.locator("#au-a-admin-email").fill(email);
  for (const id of ["password", "password-confirmation"]) await page.locator("#au-a-admin-" + id).fill(password);
  await click("Continuar");
  await by("radio", /Studio/i).click();
  await page.getByRole("checkbox").first().click();
  await shot("planos");
  await click("Criar conta");
  await page.waitForURL("**/app/onboarding", { timeout: 20000 });
  await by("button", "Cadastrar profissionais").waitFor();
  await shot("onboarding");
}
const errors = [];
for (const small of [false, true])
  test("Da conta Studio à quitação da sessão em " + (small ? "WebKit móvel" : "Chromium"), async () => {
    try {
      await start(small);
      await signup();
      await click("Cadastrar profissionais");
      await click("Novo profissional");
      await fill("Nome", "Artista QA");
      await sel("Categoria profissional", "Tatuador");
      await click("Salvar profissional");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.getByText("Artista QA", { exact: true }).first().waitFor();
      await shot("profissional");
      assert.ok((await page.locator("body").innerText()).includes("Tatuador"));
      await go("/app/tatuagem");
      await tab("Clientes");
      await click("Adicionar cliente");
      await fill("Telefone com DDD", "11999997777");
      await click("Buscar cliente");
      await fill("Nome completo", "Cliente Teste");
      await fill("E-mail", "cliente@aura.example");
      await fill("Data de nascimento", "1990-12-20");
      await fill("Observações do cliente", "Teste inicial");
      await shot("cliente");
      await click("Salvar");
      await click("Nova sessão");
      await fill("Nome do projeto", "Floral");
      await fill("Horário", "15:00");
      await fill("Região do corpo", "Braço");
      await fill("Descrição do trabalho", "Primeira sessão");
      await fill(/Valor combinado/, "200");
      await fill(/Sinal já recebido/, "50");
      await shot("agendar");
      await click("Salvar");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await tab("Painel");
      await click(/Agendada · Alterar/);
      await click("Iniciar sessão");
      await click(/Aguardando finalização · Alterar/);
      await click("Anamnese do Cliente");
      await click("Preenchimento no estúdio");
      assert.equal(await field("Nome completo").inputValue(), "Cliente Teste");
      const next = () => click("Avançar");
      await fill("CPF", "52998224725");
      await shot("anamnese");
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
      await page.locator("canvas.tattoo-signature-pad").first().waitFor();
      for (const [i, canvas] of (await page.locator("canvas.tattoo-signature-pad").all()).entries()) {
        await canvas.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await wait(200);
        const r = await canvas.boundingBox();
        await page.mouse.move(r.x + 25 + i * 45, r.y + 45);
        await page.mouse.down();
        await page.mouse.move(r.x + 130, r.y + 111, { steps: 10 });
        await page.mouse.up();
      }
      await page.locator(".tattoo-anamnesis").getByRole("checkbox").first().click();
      await click("Assinar e finalizar");
      await click("Visualizar PDF");
      await page.getByText("Abrir PDF para impressão").waitFor();
      await shot("pdf");
      await go("/app/tatuagem");
      await click(/Aguardando finalização · Alterar/);
      await click("Concluir sessão");
      await fill(/Valor recebido agora/, "100");
      await shot("finalizar");
      await click("Concluir sessão");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await tab("Financeiro");
      await page.getByText(/Recebido no período.*150,00/).waitFor();
      await shot("parcial");
      await click(/Cliente Teste.*Floral/);
      await click("Registrar recebimento");
      await sel("Forma de pagamento", "Dinheiro");
      await click("Registrar recebimento");
      await page.getByText(/Recebido no período.*200,00/).waitFor();
      await shot("quitado");
      await go("/app/financeiro");
      await page
        .getByText(/200,00/)
        .first()
        .waitFor();
      await shot("financeiro");
      const summary = await page.locator("body").innerText();
      assert.match(summary, /Em aberto\s+R\$\s*0,00/);
      assert.match(summary, /Recebido no período\s+R\$\s*200,00/);
      assert.equal((summary.match(/\bPago\b/g) || []).length, 3);
      if (mobile) {
        for (const width of [320, 360, 375, 390, 430, 461, 768]) {
          await page.setViewportSize({ width, height: 844 });
          await wait(180);
          const ok = await page
            .locator(".topbar")
            .evaluate(
              (el) =>
                document.documentElement.scrollWidth <= innerWidth + 1 &&
                Array.from(el.querySelectorAll(".topbar-trial-compact,.topbar-trial-full,.user-chip")).every(
                  (e) => e.getBoundingClientRect().right <= innerWidth + 1 && e.scrollWidth <= e.clientWidth + 1,
                ),
            );
          assert.ok(ok, "Cabeçalho em " + width);
        }
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await click("Abrir menu da conta");
      await page.getByText("Meu plano", { exact: true }).last().click();
      await page.getByText("Pagamento online indisponível").first().waitFor();
      assert.match(await page.locator("body").innerText(), /Seu plano atual\s+Studio/);
      await shot("plano");
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
    }
  });
