import PDFDocument from "pdfkit";
import { recordAudit } from "./audit.js";
import { FinancialRuleError, parseMoneyInputCents } from "./finance.js";
import { validBookingDate } from "./publicBookingAvailability.js";
import { boundedText, positiveId } from "./tattoo.js";
import { parseTaxId } from "./taxId.js";
import { localDate } from "./utils.js";

const questions = [
  ["smoking", "É fumante?"],
  ["allergies", "Possui alergias?"],
  ["pregnancy", "Está gestante?"],
  ["hypertension", "Possui hipertensão?"],
  ["herpes", "Possui herpes?"],
  ["keloids", "Possui tendência a desenvolver queloides?"],
  ["diabetes", "Possui diabetes?"],
  ["hepatitis", "Possui hepatite?"],
  ["autoimmune", "Possui alguma doença autoimune?"],
  ["heart_disease", "Possui cardiopatia?"],
  ["anemia", "Possui anemia?"],
  ["depression", "Possui depressão?"],
  ["glaucoma", "Possui glaucoma?"],
  ["hiv", "É portador de HIV?"],
  ["skin_disease", "Possui alguma doença de pele?"],
  ["epilepsy", "Possui epilepsia?"],
  ["acne_medication", "Faz uso de medicamentos para acne?"],
  ["oncology", "Possui antecedentes oncológicos?"],
  ["other_health", "Possui algum outro problema de saúde não mencionado?"],
  ["medication", "Faz uso de medicamentos atualmente?"],
  ["other_condition", "Deseja informar alguma outra condição de saúde relevante?"],
].map(([key, label]) => ({ key, label }));

const templateText = {
  version: 1,
  questions,
  consent:
    "Declaro que as informações fornecidas nesta ficha são verdadeiras e completas. Estou ciente de que devo informar ao profissional qualquer condição de saúde, alergia, uso de medicamentos ou alteração que possa interferir na realização do procedimento.\n\n" +
    "Autorizo a realização do procedimento de tatuagem após receber as orientações pertinentes e esclarecer minhas dúvidas. Comprometo-me a seguir os cuidados recomendados após o procedimento.",
  acknowledgment: "Declaro que li, compreendi e concordo com as informações acima.",
  privacy:
    "O estabelecimento utiliza os dados desta ficha para avaliar o atendimento de tatuagem, registrar seu consentimento e manter seu histórico. As informações de saúde e a assinatura ficam disponíveis ao profissional autorizado. Fale com o estabelecimento para consultar seus dados ou exercer seus direitos de privacidade.",
  image: {
    internal: "Autorizo o registro fotográfico do procedimento para documentação interna.",
    publicity: "Autorizo a divulgação das fotografias em redes sociais e materiais publicitários.",
  },
};

export const tattooPersonalFields = {
  full_name: "Nome completo",
  cpf: "CPF",
  birth_date: "Data de nascimento",
  phone: "Telefone / WhatsApp",
  email: "E-mail",
  rg: "RG",
  postal_code: "CEP",
  address_line: "Logradouro",
  address_number: "Número",
  address_complement: "Complemento",
  neighborhood: "Bairro",
  city: "Cidade",
  state: "UF",
  source: "Como conheceu o profissional",
  source_detail: "Origem informada",
};

const sources = ["Instagram", "Facebook", "Indicação", "Outros"];
export const tattooProcedureFields = {
  region: "Local da tatuagem",
  description: "Descrição do trabalho",
  notes: "Observações",
  value: "Valor do procedimento",
};

export const tattooAnamnesisTemplate = {
  ...templateText,
  personalFields: Object.entries(tattooPersonalFields),
  procedureFields: Object.entries(tattooProcedureFields),
};

export function tattooAge(birth, today = localDate()) {
  if (!validBookingDate(birth) || birth > today || birth < "1900-01-01") return null;
  return Number(today.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(today.slice(5) < birth.slice(5));
}

function normalizeFields(fields, input, limit) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, label]) => [key, boundedText(input?.[key], label.toLowerCase(), { limit })]),
  );
}

export function normalizeTattooAnamnesis(body, { signing = false, today = localDate() } = {}) {
  const personal = normalizeFields(tattooPersonalFields, body?.personal, 220);
  const procedure = {
    ...normalizeFields(tattooProcedureFields, body?.procedure, 3000),
    value: boundedText(String(body?.procedure?.value ?? ""), "o valor", { limit: 24 }),
  };
  const submitted = Array.isArray(body?.answers) ? body.answers : [];
  const byKey = new Map(submitted.map((answer) => [answer?.key, answer]));
  if (submitted.length > questions.length || byKey.size !== submitted.length)
    throw new FinancialRuleError("Envie uma resposta por pergunta da avaliação de saúde.");
  const answers = questions.map(({ key, label }) => {
    const input = byKey.get(key);
    const answer = typeof input?.answer === "boolean" ? input.answer : null;
    const detail = answer ? boundedText(input?.detail, "o detalhamento de saúde", { limit: 1200 }) : "";
    if (signing && answer === null) throw new FinancialRuleError(`Responda: ${label}`);
    if (signing && answer && !detail) throw new FinancialRuleError(`Detalhe a resposta: ${label}`);
    return { key, label, answer, detail };
  });
  const accepted = body?.accepted === true;
  const image = { internal: body?.image?.internal === true, publicity: body?.image?.publicity === true };
  const age = tattooAge(personal.birth_date, today);
  if (!sources.includes(personal.source)) personal.source = "";
  if (personal.source !== "Outros") personal.source_detail = "";
  if (signing) {
    if (personal.full_name.split(/\s+/).length < 2) throw new FinancialRuleError("Informe o nome completo.");
    const cpf = parseTaxId(personal.cpf);
    if (!cpf.ok || cpf.type !== "CPF") throw new FinancialRuleError("Informe um CPF válido.");
    personal.cpf = cpf.value;
    if (age === null) throw new FinancialRuleError("Informe uma data de nascimento válida.");
    if (personal.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(personal.email))
      throw new FinancialRuleError("Informe um e-mail válido.");
    if (personal.source === "Outros" && !personal.source_detail)
      throw new FinancialRuleError("Informe como conheceu o profissional.");
    if (procedure.value !== "")
      procedure.value = (parseMoneyInputCents(procedure.value, "Valor do procedimento") / 100).toFixed(2);
    if (!accepted) throw new FinancialRuleError("Confirme que leu e aceitou a declaração.");
  }
  const guardian = age !== null && age < 18 ? {
    ...normalizeFields({name:"Nome do responsável",cpf:"CPF",rg:"RG",relationship:"Vínculo"}, body?.guardian, 160),
    present: body?.guardian?.present === true,
  } : null;
  if (signing && guardian) {
    if (guardian.name.split(/\s+/).length < 2 || !guardian.relationship || !guardian.present)
      throw new FinancialRuleError("Informe nome completo, vínculo e confirme a presença do responsável legal.");
    const document = parseTaxId(guardian.cpf);
    if (guardian.cpf ? !document.ok || document.type !== "CPF" || document.value === personal.cpf : !/\d{3}/.test(guardian.rg.replace(/\D/g,"")))
      throw new FinancialRuleError("Informe CPF válido ou RG do responsável.");
  }
  return { personal, age, answers, procedure, accepted, image, guardian };
}

export function validateTattooSignature(signature) {
  if (!Array.isArray(signature) || !signature.length || signature.length > 100)
    throw new FinancialRuleError("Desenhe e confirme a assinatura.");
  let pointCount = 0;
  let distance = 0;
  for (const stroke of signature) {
    if (!Array.isArray(stroke) || stroke.length < 2) throw new FinancialRuleError("Assinatura inválida.");
    pointCount += stroke.length;
    if (pointCount > 8000) throw new FinancialRuleError("Assinatura muito extensa. Limpe e desenhe novamente.");
    let previous = null;
    for (const point of stroke) {
      if (
        !Array.isArray(point) ||
        point.length !== 2 ||
        !point.every((value) => Number.isInteger(value) && value >= 0 && value <= 1000)
      )
        throw new FinancialRuleError("Assinatura inválida.");
      if (previous) distance += Math.hypot(point[0] - previous[0], point[1] - previous[1]);
      previous = point;
    }
  }
  if (distance < 25) throw new FinancialRuleError("Desenhe a assinatura no campo antes de confirmar.");
  return signature;
}

async function authorizedClient(db, professionalId, clientId, lock = false) {
  const client = await db.get(
    `SELECT c.* FROM tattoo_clients tc JOIN clients c ON c.id=tc.client_id
     WHERE tc.professional_id=? AND c.id=? AND c.deleted_at IS NULL AND c.anonymized_at IS NULL
     ${lock ? "FOR UPDATE OF c" : ""}`,
    [professionalId, positiveId(clientId)],
  );
  if (!client) throw new FinancialRuleError("Cliente não encontrado.", 404);
  return client;
}

const clientTree = `WITH RECURSIVE linked_clients(id) AS (
  SELECT id FROM clients WHERE id=?
  UNION SELECT c.id FROM clients c JOIN linked_clients l ON c.merged_into_client_id=l.id
)`;

function audit(db, req, id, action) {
  return recordAudit(db, { req, module: "tattoo", action, entityType: "tattoo_anamnesis", entityId: id });
}

export async function listTattooAnamneses(db, professionalId, clientId, appointmentId = null) {
  const client = await authorizedClient(db, professionalId, clientId);
  return db.all(
    `${clientTree} SELECT id, client_id, appointment_id, version, signed_at, updated_at
     FROM tattoo_anamnesis_versions WHERE client_id IN (SELECT id FROM linked_clients) AND professional_id=?
     ${appointmentId === null ? "" : "AND appointment_id=?"}
     AND (client_id=? OR signed_at IS NOT NULL) ORDER BY id DESC`,
    appointmentId === null
      ? [client.id, professionalId, client.id]
      : [client.id, professionalId, appointmentId, client.id],
  );
}

async function findVersion(db, professionalId, clientId, id, lock = false) {
  const row = await db.get(
    `${clientTree} SELECT * FROM tattoo_anamnesis_versions WHERE id=? AND professional_id=?
     AND client_id IN (SELECT id FROM linked_clients) AND (client_id=? OR signed_at IS NOT NULL)
     ${lock ? "FOR UPDATE" : ""}`,
    [clientId, positiveId(id), professionalId, clientId],
  );
  if (!row) throw new FinancialRuleError("Ficha não encontrada.", 404);
  return row;
}

export async function readTattooAnamnesis(db, req, professionalId, clientId, id, action = "anamnesis_view") {
  const client = await authorizedClient(db, professionalId, clientId);
  const row = await findVersion(db, professionalId, client.id, id);
  await audit(db, req, row.id, action);
  return row;
}

export async function newTattooAnamnesis(db, req, professional, clientId, appointment = null) {
  return db.transaction(async (tx) => {
    const client = await authorizedClient(tx, professional.id, clientId, true);
    const appointmentId = appointment?.id ?? 0;
    const existing = await tx.get(
      `SELECT * FROM tattoo_anamnesis_versions WHERE client_id=? AND professional_id=?
       AND COALESCE(appointment_id,0)=? AND signed_at IS NULL`,
      [client.id, professional.id, appointmentId],
    );
    if (existing) {
      await audit(tx, req, existing.id, "anamnesis_view");
      return existing;
    }
    const version = await tx.get(
      `${clientTree} SELECT COALESCE(MAX(version),0)+1 AS next FROM tattoo_anamnesis_versions
       WHERE client_id IN (SELECT id FROM linked_clients) AND professional_id=?`,
      [client.id, professional.id],
    );
    const previous = await tx.get(
      `${clientTree} SELECT snapshot FROM tattoo_anamnesis_versions
       WHERE client_id IN (SELECT id FROM linked_clients) AND professional_id=? AND signed_at IS NOT NULL
       ORDER BY signed_at DESC,id DESC LIMIT 1`,
      [client.id, professional.id],
    );
    const personal = {
      ...previous?.snapshot?.personal,
      ...Object.fromEntries(
        Object.keys(tattooPersonalFields)
          .filter((key) => client[key])
          .map((key) => [key, client[key]]),
      ),
      phone: client.whatsapp || client.phone || previous?.snapshot?.personal.phone,
      cpf: client.cpf || client.tax_id || previous?.snapshot?.personal.cpf,
    };
    const procedure = appointment
      ? { region: appointment.piercing_region, description: appointment.description, value: appointment.total_value }
      : {};
    const row = await tx.get(
      `INSERT INTO tattoo_anamnesis_versions (client_id, professional_id, appointment_id, version, draft)
       VALUES (?,?,?,?,?) RETURNING *`,
      [
        client.id,
        professional.id,
        appointment?.id ?? null,
        version.next,
        normalizeTattooAnamnesis({ personal, procedure, answers: previous?.snapshot?.answers }),
      ],
    );
    await audit(tx, req, row.id, "anamnesis_draft_create");
    return row;
  });
}

export async function saveTattooAnamnesis(db, req, professional, clientId, id, signing = false) {
  return db.transaction(async (tx) => {
    const client = await authorizedClient(tx, professional.id, clientId, true);
    const row = await findVersion(tx, professional.id, client.id, id, true);
    if (row.signed_at) throw new FinancialRuleError("A ficha já foi assinada. Crie uma nova versão.", 409);
    if (req.body?.revision !== row.revision)
      throw new FinancialRuleError("Esta ficha foi atualizada em outra tela. Reabra o rascunho.", 409);
    const form = normalizeTattooAnamnesis(req.body, { signing });
    let updated;
    if (signing) {
      if (req.body?.template_version !== tattooAnamnesisTemplate.version)
        throw new FinancialRuleError("O modelo foi atualizado. Reabra a ficha antes de assinar.", 409);
      const signature = validateTattooSignature(req.body?.signature);
      if (!req.body.professional_signature?.length) throw new FinancialRuleError("Assinatura do profissional obrigatória.");
      const professionalSignature = validateTattooSignature(req.body.professional_signature);
      const guardianSignature = form.guardian ? validateTattooSignature(req.body.guardian_signature) : null;
      if (JSON.stringify(signature) === JSON.stringify(professionalSignature) ||
          (guardianSignature && [signature, professionalSignature].some(value => JSON.stringify(value) === JSON.stringify(guardianSignature))))
        throw new FinancialRuleError("Colete cada assinatura separadamente.");
      if(client.birth_date && String(client.birth_date).slice(0,10)!==form.personal.birth_date)
        throw new FinancialRuleError("A data de nascimento diverge do cadastro. Confira os dados antes de assinar.",409);
      const cpf = form.personal.cpf;
      const registered = parseTaxId(client.cpf || client.tax_id);
      if (registered.ok && registered.value !== cpf)
        throw new FinancialRuleError("O CPF informado é diferente do cadastro deste cliente.", 409);
      await tx.get("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", [`tattoo-cpf:${req.tenant.id}:${cpf}`]);
      const duplicate = await tx.get(
        `${clientTree}
         SELECT 1 FROM clients WHERE deleted_at IS NULL AND id<>?
           AND (regexp_replace(COALESCE(cpf,''),'[^0-9]','','g')=? OR regexp_replace(COALESCE(tax_id,''),'[^0-9]','','g')=?)
         UNION ALL SELECT 1 FROM tattoo_anamnesis_versions WHERE signed_at IS NOT NULL
           AND client_id NOT IN (SELECT id FROM linked_clients) AND snapshot->'personal'->>'cpf'=?
         LIMIT 1`,
        [client.id, client.id, cpf, cpf, cpf],
      );
      if (duplicate)
        throw new FinancialRuleError("O CPF já está associado a outro cliente neste estabelecimento.", 409);
      const signedAt = new Date().toISOString();
      const snapshot = {
        ...form,
        template: tattooAnamnesisTemplate,
        establishment: req.tenant.name,
        professional: { id: professional.id, name: professional.name, user_id: req.user.id },
        professional_signature: professionalSignature,
        guardian_signature: guardianSignature,
        client_id: client.id,
        appointment_id: row.appointment_id,
        version: row.version,
        signed_at: signedAt,
        signatures: {
          client:{name:form.personal.full_name,signed_at:signedAt},
          professional:{name:professional.name,user_id:req.user.id,signed_at:signedAt},
          guardian:form.guardian ? {name:form.guardian.name,signed_at:signedAt} : null,
        },
      };
      updated = await tx.get(
        `UPDATE tattoo_anamnesis_versions SET draft='{}', snapshot=?, signature=?, signed_at=?,
          revision=revision+1, updated_at=now() WHERE id=? RETURNING *`,
        [snapshot, JSON.stringify(signature), signedAt, row.id],
      );
    } else {
      updated = await tx.get(
        `UPDATE tattoo_anamnesis_versions SET draft=?, revision=revision+1, updated_at=now()
         WHERE id=? RETURNING *`,
        [form, row.id],
      );
    }
    await audit(tx, req, row.id, signing ? "anamnesis_sign" : "anamnesis_draft_save");
    return updated;
  });
}

const formattedDateTime = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});

export function writeTattooAnamnesisPdf(res, row) {
  const { snapshot: form, signature } = row;
  const doc = new PDFDocument({
    size: "A4",
    margin: 48,
    bufferPages: true,
    info: { Title: "Ficha de anamnese de tatuagem" },
  });
  doc.pipe(res);
  doc.fillColor("#1c1c1c");
  const heading = (label) => {
    if (doc.y > 725) doc.addPage();
    doc.moveDown(0.65).font("Helvetica-Bold").fontSize(13).fillColor("#795d34").text(label);
    doc.moveDown(0.35).font("Helvetica").fontSize(10).fillColor("#1c1c1c");
  };
  const field = (label, value) => {
    const separator = /[?.!]$/.test(label) ? "  " : ": ";
    doc.text(`${label}${separator}${value || "—"}`, { paragraphGap: 4, lineGap: 2 });
  };
  doc.font("Helvetica-Bold").fontSize(22).text("Ficha de anamnese de tatuagem");
  doc.moveDown(0.4).font("Helvetica").fontSize(11).text(`${form.establishment} · Versão ${form.version}`);
  heading("Identificação");
  for (const [key, label] of Array.isArray(form.template.personalFields)
    ? form.template.personalFields
    : Object.entries(tattooPersonalFields)) {
    const value = form.personal[key];
    if (!value) continue;
    if (key === "cpf") field(label, value.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4"));
    else if (key === "birth_date") field(label, value.split("-").reverse().join("/"));
    else field(label, value);
  }
  field("Idade na assinatura", String(form.age));
  heading("Avaliação de saúde");
  for (const answer of form.answers) {
    field(answer.label, (answer.answer ? "Sim" : "Não") + (answer.detail ? ` — ${answer.detail}` : ""));
  }
  heading("Procedimento");
  field("Profissional responsável", form.professional.name);
  if (form.appointment_id) field("Sessão", `#${form.appointment_id}`);
  for (const [key, label] of Array.isArray(form.template.procedureFields)
    ? form.template.procedureFields
    : Object.entries(tattooProcedureFields)) {
    if (form.procedure[key])
      field(label, key === "value" ? `R$ ${form.procedure[key].replace(".", ",")}` : form.procedure[key]);
  }
  if (
    doc.y + doc.heightOfString(form.template.consent + "\n" + form.template.privacy) + 70 >
    doc.page.height - doc.page.margins.bottom
  )
    doc.addPage();
  heading("Declaração e consentimento");
  doc.text(form.template.consent, { lineGap: 2, paragraphGap: 5 });
  field("Aceite", form.template.acknowledgment);
  doc.text(form.template.privacy, { lineGap: 2, paragraphGap: 5 });
  heading("Autorizações de imagem");
  for (const [key, label] of Object.entries(form.template.image)) field(label, form.image[key] ? "Sim" : "Não");
  for (const [title, name, strokes] of [
    ["Cliente", form.personal.full_name, signature],
    ["Responsável legal", form.guardian?.name, form.guardian_signature],
    ["Profissional", form.professional.name, form.professional_signature],
  ]) {
  if (!strokes) continue;
  if (doc.y > 520) doc.addPage();
  heading("Assinatura • " + title);
  if (strokes === form.guardian_signature) field("Responsável presente", [form.guardian.relationship,form.guardian.cpf || form.guardian.rg].join(" • "));
  const x = doc.x;
  const y = doc.y + 4;
  doc.rect(x, y, 264, 100).lineWidth(0.6).strokeColor("#d8c3a5").stroke();
  doc.lineWidth(1.25).strokeColor("#1c1c1c").lineCap("round").lineJoin("round");
  for (const stroke of strokes) {
    const [[startX, startY], ...points] = stroke;
    doc.moveTo(x + startX * 0.264, y + startY * 0.1);
    for (const [pointX, pointY] of points) doc.lineTo(x + pointX * 0.264, y + pointY * 0.1);
    doc.stroke();
  }
  doc.y = y + 112;
  field(title, name);
  field("Data e horário", formattedDateTime.format(new Date(form.signed_at)));
  }
  const { start, count } = doc.bufferedPageRange();
  for (let index = start; index < start + count; index++) {
    doc.switchToPage(index);
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font("Helvetica").fontSize(8).fillColor("#695845");
    doc.text(
      `Versão ${form.version}  ·  Página ${index + 1} de ${count}`,
      doc.page.margins.left,
      doc.page.height - 29,
      { width: doc.page.width - 96, align: "right", lineBreak: false },
    );
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
}
