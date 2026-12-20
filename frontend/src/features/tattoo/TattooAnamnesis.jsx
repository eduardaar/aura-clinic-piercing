import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Share2, ShieldCheck, Tablet } from "lucide-react";
import { publicApiFetch } from "../../lib/api";
import { publicLinkForTenant } from "../../lib/publicRoutes";
import { Modal } from "../../components/common/Crud";
import { Button, Checkbox, Input, Select, Textarea } from "../../components/common/Ui";
import { formatDate } from "../../lib/utils";
import "./tattoo-anamnesis.css";

const questionsPerPage = 7;
const steps = ["Identificação", "Avaliação de saúde", "Procedimento", "Consentimento", "Assinatura"];
const personalFields = {
  full_name: "Nome completo",
  birth_date: "Data de nascimento",
  email: "E-mail",
  phone: "Telefone / WhatsApp",
  address_line: "Logradouro",
  address_number: "Número",
  address_complement: "Complemento",
  postal_code: "CEP",
  neighborhood: "Bairro",
  city: "Cidade",
  state: "UF",
  rg: "RG",
  cpf: "CPF",
  source: "Como nos conheceu?",
  source_detail: "Especifique a origem",
};
const procedureFields = {
  date: "Data do procedimento",
  region: "Local da tatuagem",
  description: "Descrição do trabalho",
  notes: "Observações",
  value: "Valor do procedimento",
};
const dateTime = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

export function cpfMask(value = "") {
  const digits = String(value).replace(/\D/g, "").slice(0, 11);
  return (
    [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6, 9)].filter(Boolean).join(".") +
    (digits.length > 9 ? `-${digits.slice(9)}` : "")
  );
}

function cpfIsValid(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  return [9, 10].every((length) => {
    const sum = [...digits.slice(0, length)].reduce(
      (total, digit, index) => total + Number(digit) * (length + 1 - index),
      0,
    );
    return ((sum * 10) % 11) % 10 === Number(digits[length]);
  });
}

function ageFor(birth) {
  const current = today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth) || birth > current || birth < "1900-01-01") return null;
  const date = new Date(`${birth}T12:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== birth) return null;
  return Number(current.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(current.slice(5) < birth.slice(5));
}

function personalError(personal) {
  if (personal.full_name.trim().split(/\s+/).length < 2) return "Informe o nome completo.";
  if (!cpfIsValid(personal.cpf)) return "Informe um CPF válido.";
  if (ageFor(personal.birth_date) === null) return "Informe uma data de nascimento válida.";
  if (personal.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(personal.email.trim())) return "Informe um e-mail válido.";
  if (personal.source === "Outros" && !personal.source_detail.trim())
    return "Especifique como conheceu o profissional.";
  return "";
}

function SignaturePad({ signer = "cliente", strokes, onChange = (_strokes) => {}, readOnly = false }) {
  const [active, setActive] = useState(null);
  const drawing = useRef(null);
  const canvas = useRef(null);

  useEffect(() => {
    if (readOnly || !canvas.current) return;
    const ctx = canvas.current.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, 1200, 400);
    ctx.strokeStyle = "#1c1c1c";
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const line of active ? [...strokes, active] : strokes) {
      ctx.beginPath();
      for (const [x, y] of line) ctx.lineTo(x * 1.2, y * 0.4);
      ctx.stroke();
    }
  }, [active, strokes, readOnly]);

  function point(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const scale = (value, start, width) => Math.max(0, Math.min(1000, Math.round(((value - start) / width) * 1000)));
    return [scale(event.clientX, rect.left, rect.width), scale(event.clientY, rect.top, rect.height)];
  }

  function start(event) {
    if (readOnly || drawing.current || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = { id: event.pointerId, points: [point(event)] };
    setActive(drawing.current.points);
  }

  function move(event) {
    if (drawing.current?.id !== event.pointerId || drawing.current.points.length >= 500) return;
    const next = point(event);
    const previous = drawing.current.points.at(-1);
    if (Math.hypot(next[0] - previous[0], next[1] - previous[1]) < 2) return;
    drawing.current.points = [...drawing.current.points, next];
    setActive(drawing.current.points);
  }

  function end(event) {
    if (drawing.current?.id !== event.pointerId) return;
    const { points } = drawing.current;
    drawing.current = null;
    setActive(null);
    if (event.type === "pointerup" && points.length > 1) onChange([...strokes, points]);
  }

  return (
    <div className="stack">
      {!readOnly ? (
        <canvas
          ref={canvas}
          width={1200}
          height={400}
          aria-label={"Assinatura do " + signer}
          className="tattoo-signature-pad"
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
        />
      ) : (
        <svg
          className={`tattoo-signature-pad ${readOnly ? "is-readonly" : ""}`}
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          role="img"
          aria-label={"Assinatura do " + signer}
        >
          {[...strokes, ...(active ? [active] : [])].map((line, index) => (
            <polyline
              key={
                // biome-ignore lint/suspicious/noArrayIndexKey: strokes append in drawing order and clear together.
                index
              }
              points={line.map((p) => p.join(",")).join(" ")}
              fill="none"
              stroke="#1C1C1C"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </svg>
      )}
      {!readOnly && (
        <Button type="button" variant="secondary" disabled={!strokes.length} onClick={() => onChange([])}>
          Limpar assinatura
        </Button>
      )}
    </div>
  );
}

function FormStep({
  remote,
  received,
  step,
  form,
  setForm,
  template,
  professional,
  signature,
  extra,
  setExtra,
  setSignature,
  confirmed,
  setConfirmed,
  healthPage,
}) {
  const set = (group, key, value) => setForm((state) => ({ ...state, [group]: { ...state[group], [key]: value } }));
  if (step === 0)
    return (
      <div className="tattoo-anamnesis-fields tattoo-personal-fields">
        {Object.entries(personalFields)
          .filter(([key]) => key !== "source_detail" || form.personal.source === "Outros")
          .map(([key, label]) =>
            key === "source" ? (
              <Select
                key={key}
                label={label}
                value={form.personal.source}
                onChange={(value) => set("personal", key, value)}
              >
                <option value="">Selecione</option>
                {["Instagram", "Facebook", "Indicação", "Outros"].map((source) => (
                  <option key={source}>{source}</option>
                ))}
              </Select>
            ) : (
              <Input
                key={key}
                label={label}
                fieldClassName={key === "address_line" ? "tattoo-address-line" : undefined}
                type={{ birth_date: "date", phone: "tel", email: "email" }[key] || "text"}
                inputMode={key === "cpf" || key === "postal_code" ? "numeric" : undefined}
                max={key === "birth_date" ? today() : undefined}
                min={key === "birth_date" ? "1900-01-01" : undefined}
                required={["full_name", "cpf", "birth_date", "source_detail"].includes(key)}
                value={key === "cpf" ? cpfMask(form.personal[key]) : form.personal[key]}
                onChange={(value) => set("personal", key, key === "cpf" ? cpfMask(value) : value)}
              />
            ),
          )}
        <Input label="Idade calculada" value={ageFor(form.personal.birth_date) ?? ""} readOnly />
      </div>
    );
  if (step === 1)
    return (
      <div className="stack">
        <p className="field-hint">
          Perguntas {healthPage * questionsPerPage + 1} a{" "}
          {Math.min((healthPage + 1) * questionsPerPage, form.answers.length)} de {form.answers.length}
        </p>
        <div className="tattoo-health-questions">
          {form.answers
            .slice(healthPage * questionsPerPage, (healthPage + 1) * questionsPerPage)
            .map((answer, index) => (
              <fieldset key={answer.key} className="tattoo-health-question">
                <legend>
                  {healthPage * questionsPerPage + index + 1}. {answer.label}
                </legend>
                <div className="tattoo-health-options">
                  {[true, false].map((value) => (
                    <Button
                      key={String(value)}
                      type="button"
                      variant="secondary"
                      aria-pressed={answer.answer === value}
                      onClick={() =>
                        setForm((state) => ({
                          ...state,
                          answers: state.answers.map((item) =>
                            item.key === answer.key
                              ? { ...item, answer: value, detail: value ? item.detail : "" }
                              : item,
                          ),
                        }))
                      }
                    >
                      {value ? "Sim" : "Não"}
                    </Button>
                  ))}
                </div>
                {answer.answer === true && (
                  <Textarea
                    label={`Detalhamento — ${answer.label}`}
                    required={answer.key === "other_health"}
                    maxLength={answer.key === "other_health" ? 4000 : 1200}
                    value={answer.detail}
                    onChange={(detail) =>
                      setForm((state) => ({
                        ...state,
                        answers: state.answers.map((item) => (item.key === answer.key ? { ...item, detail } : item)),
                      }))
                    }
                  />
                )}
              </fieldset>
            ))}
        </div>
      </div>
    );
  if (step === 2)
    return (
      <div className="tattoo-anamnesis-fields">
        <Input
          type="date"
          label={procedureFields.date}
          value={form.procedure.date || ""}
          onChange={(v) => set("procedure", "date", v)}
        />
        <Input label="Profissional responsável" value={professional} readOnly />
        <Input
          label={procedureFields.region}
          maxLength={150}
          value={form.procedure.region}
          onChange={(v) => set("procedure", "region", v)}
        />
        <Textarea
          label={procedureFields.description}
          maxLength={3000}
          value={form.procedure.description}
          onChange={(v) => set("procedure", "description", v)}
        />
        <Textarea
          label={procedureFields.notes}
          maxLength={3000}
          value={form.procedure.notes}
          onChange={(v) => set("procedure", "notes", v)}
        />
        <Input
          label="Valor do procedimento (R$)"
          inputMode="decimal"
          value={form.procedure.value}
          onChange={(v) => set("procedure", "value", v)}
        />
      </div>
    );
  if (step === 3)
    return (
      <div className="stack">
        <div className="tattoo-consent">
          <p>{template.consent}</p>
          <strong>{template.imageNotice}</strong>
          <p className="field-hint">{template.privacy}</p>
        </div>
        <Checkbox
          className="tattoo-consent-option"
          checked={form.accepted}
          onChange={(accepted) => setForm((state) => ({ ...state, accepted }))}
          label={template.acknowledgment}
        />
        <h3>Autorizações opcionais de imagem</h3>
        {Object.entries(template.image).map(([key, label]) => (
          <Checkbox
            className="tattoo-consent-option"
            key={key}
            checked={form.image[key]}
            onChange={(value) => set("image", key, value)}
            label={label}
          />
        ))}
      </div>
    );
  return (
    <div className="stack">
      {ageFor(form.personal.birth_date) < 18 && (
        <>
          <h3>Responsável legal</h3>
          {Object.entries({
            name: "Nome completo do responsável",
            cpf: "CPF do responsável",
            rg: "RG do responsável (alternativa ao CPF)",
            relationship: "Vínculo com o menor",
          }).map(([key, label]) => (
            <Input
              key={key}
              label={label}
              readOnly={received}
              value={form.guardian?.[key] || ""}
              onChange={(value) => set("guardian", key, value)}
            />
          ))}
          {remote ? (
            <p>O responsável deverá comparecer ao estúdio para assinar.</p>
          ) : (
            <>
              <Checkbox
                checked={!!form.guardian?.present}
                onChange={(v) => set("guardian", "present", v)}
                label="Confirmo que o responsável legal está presente no estabelecimento durante o atendimento."
              />
              <strong>Assinatura do responsável legal</strong>
              <SignaturePad
                signer="responsável legal"
                strokes={extra.guardian_signature}
                onChange={(v) => setExtra({ ...extra, guardian_signature: v })}
              />
            </>
          )}
        </>
      )}
      {!remote && (
        <>
          <strong>Assinatura do profissional • {professional.name || professional}</strong>
          <SignaturePad
            signer="profissional"
            strokes={extra.professional_signature}
            onChange={(v) => setExtra({ ...extra, professional_signature: v })}
          />
        </>
      )}
      <strong>Assinatura do cliente • {form.personal.full_name}</strong>
      <SignaturePad
        strokes={signature}
        readOnly={received}
        onChange={(value) => {
          setSignature(value);
          setConfirmed(false);
        }}
      />
      <Checkbox
        className="tattoo-consent-option"
        disabled={!signature.length}
        checked={confirmed}
        onChange={setConfirmed}
        label={
          received
            ? "Conferi os dados e a assinatura recebida do cliente."
            : `Confirmo esta assinatura e a finalização da ficha de ${form.personal.full_name}.`
        }
      />
    </div>
  );
}

function SignedForm({ item, getPdf }) {
  const [pdfUrl, setPdfUrl] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const data = item.snapshot;
  const identification = Array.isArray(data.template.personalFields)
    ? data.template.personalFields
    : Object.entries(personalFields);
  const procedure = Array.isArray(data.template.procedureFields)
    ? data.template.procedureFields
    : Object.entries(procedureFields);
  useEffect(
    () => () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    },
    [pdfUrl],
  );

  async function preview() {
    setWorking(true);
    setError("");
    try {
      const response = await getPdf();
      if (!response.ok) throw new Error((await response.json()).error || "Não foi possível gerar o PDF.");
      setPdfUrl(URL.createObjectURL(await response.blob()));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <article className="stack tattoo-anamnesis-print">
      <p>
        {data.establishment} · Versão {item.version} · {dateTime.format(new Date(item.signed_at))}
      </p>
      <div className="tattoo-anamnesis-fields">
        {identification
          .filter(([key]) => data.personal[key])
          .map(([key, label]) => (
            <div key={key}>
              <strong>{label}</strong>
              <div>
                {key === "cpf"
                  ? cpfMask(data.personal[key])
                  : key === "birth_date"
                    ? formatDate(data.personal[key])
                    : data.personal[key]}
              </div>
            </div>
          ))}
        <div>
          <strong>Idade na assinatura</strong>
          <div>{data.age}</div>
        </div>
      </div>
      <h3>Avaliação de saúde</h3>
      <ul className="tattoo-anamnesis-answers">
        {data.answers.map(({ key, label, answer, detail }) => (
          <li key={key}>
            <strong>{label}</strong> {answer ? "Sim" : "Não"}
            {detail && <div>{detail}</div>}
          </li>
        ))}
      </ul>
      <h3>Procedimento</h3>
      <p>
        {data.professional.name}
        {data.appointment_id ? ` · Sessão #${data.appointment_id}` : ""}
      </p>
      {procedure
        .filter(([key]) => data.procedure[key])
        .map(([key, label]) => (
          <div key={key}>
            <strong>{label}</strong>
            <div>{key === "value" ? `R$ ${data.procedure[key].replace(".", ",")}` : data.procedure[key]}</div>
          </div>
        ))}
      <h3>Consentimento</h3>
      <div className="tattoo-consent">
        <p>{data.template.consent}</p>
        <strong>{data.template.imageNotice}</strong>
        <strong>{data.template.acknowledgment}</strong>
        <p className="field-hint">{data.template.privacy}</p>
      </div>
      {Object.entries(data.template.image).map(([key, label]) => (
        <p key={key}>
          {label} <strong>{data.image[key] ? "Sim" : "Não"}</strong>
        </p>
      ))}
      <h3>Assinatura</h3>
      {data.signatures?.client?.remote && (
        <p>Cliente · assinatura remota em {dateTime.format(new Date(data.signatures.client.signed_at))}</p>
      )}
      <SignaturePad strokes={item.signature} readOnly />
      {data.guardian && (
        <>
          <strong>
            Responsável presente • {data.guardian.name} • {data.guardian.relationship} •{" "}
            {data.guardian.cpf || data.guardian.rg}
          </strong>
          <SignaturePad signer="responsável legal" strokes={data.guardian_signature} readOnly />
        </>
      )}
      {data.professional_signature && (
        <>
          <strong>Profissional • {data.professional.name}</strong>
          <SignaturePad signer="profissional" strokes={data.professional_signature} readOnly />
        </>
      )}
      <div className="tattoo-anamnesis-actions">
        {!pdfUrl && (
          <Button variant="secondary" disabled={working} onClick={preview}>
            {working ? "Preparando…" : "Visualizar PDF"}
          </Button>
        )}
        {pdfUrl && (
          <>
            <a className="secondary-button" href={pdfUrl} target="_blank" rel="noreferrer">
              Abrir PDF para impressão
            </a>
            <a className="secondary-button" href={pdfUrl} download={`anamnese-tatuagem-${item.id}.pdf`}>
              Baixar PDF
            </a>
          </>
        )}
      </div>
      {pdfUrl && <iframe className="tattoo-pdf-preview" src={pdfUrl} title="Prévia do PDF da anamnese" />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

export function TattooAnamnesis({
  clientId,
  appointmentId,
  request,
  getPdf,
  onClose,
  initialId = null,
  remote = false,
}) {
  const base = `/clients/${clientId}/anamneses`;
  const historyPath = appointmentId ? `/sessions/${appointmentId}/anamnesis` : base;
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const [history, setHistory] = useState(null);
  const [clientArchive, setClientArchive] = useState(null);
  const [archiveUnavailable, setArchiveUnavailable] = useState(false);
  const [item, setItem] = useState(null);
  const [form, setForm] = useState(null);
  const [step, setStep] = useState(0);
  const [healthPage, setHealthPage] = useState(0);
  const [extra, setExtra] = useState({ guardian_signature: [], professional_signature: [] });
  const [signature, setSignature] = useState([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const received = Boolean(item?.remote_submission);
  const dirty = Boolean(
    form &&
      (JSON.stringify(item.draft) !== JSON.stringify(form) ||
        (!received && signature.length) ||
        extra.professional_signature.length ||
        extra.guardian_signature.length),
  );
  const archived = (clientArchive ?? history?.items ?? []).filter((row) => row.signed_at);
  const pending = (history?.items ?? []).filter((row) => !row.signed_at);
  const select = useCallback((row) => {
    setLink("");
    setExtra({ guardian_signature: [], professional_signature: [] });
    setItem(row);
    setForm(row.signed_at ? null : row.draft);
    setStep(0);
    setHealthPage(0);
    setSignature(row.remote_submission?.signature || []);
    setConfirmed(false);
  }, []);

  const headings = useRef(null);
  const requestRef = useRef(request);
  requestRef.current = request;

  useEffect(() => {
    let mounted = true;
    async function load() {
      const data = await requestRef.current(historyPath, "GET");
      if (!mounted) return;
      setHistory(data);
      if (remote) select({ id: 1, draft: data.draft });
      else if (initialId) {
        const result = await requestRef.current(base + "/" + initialId, "GET");
        if (mounted) select(result.item);
      }
    }
    load().catch((failure) => {
      if (mounted) setError(failure.message);
    });
    return () => {
      mounted = false;
    };
  }, [historyPath, base, initialId, remote, select]);

  useEffect(() => {
    if (remote || !appointmentId) return;
    let mounted = true;
    requestRef.current(base, "GET")
      .then(({ items }) => {
        if (!mounted) return;
        setClientArchive(items);
        setArchiveUnavailable(false);
      })
      .catch(() => {
        if (mounted) setArchiveUnavailable(true);
      });
    return () => {
      mounted = false;
    };
  }, [base, appointmentId, remote, item?.signed_at]);

  const focusKey = item && !item.signed_at ? `${item.id}-${step}-${healthPage}` : null;
  useEffect(() => {
    if (focusKey) headings.current?.focus();
  }, [focusKey]);

  async function run(action) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  function create() {
    return run(async () => select((await request(historyPath, "POST", {})).item));
  }

  function open(id) {
    if (dirty && !window.confirm("Sair da ficha e descartar as alterações não salvas?")) return;
    return run(async () => select((await request(`${base}/${id}`, "GET")).item));
  }

  function backToHistory() {
    return run(async () => {
      if (!received && form && JSON.stringify(item.draft) !== JSON.stringify(form))
        await request(`${base}/${item.id}`, "PATCH", { ...form, revision: item.revision });
      setHistory(await request(historyPath, "GET"));
      setItem(null);
      setForm(null);
      setSignature([]);
    });
  }

  function save({ advance = false, sign = false } = {}) {
    return run(async () => {
      const healthOffset = sign ? 0 : healthPage * questionsPerPage;
      const healthRows = sign ? form.answers : form.answers.slice(healthOffset, healthOffset + questionsPerPage);
      const firstUnanswered = healthRows.findIndex(
        ({ key, answer, detail }) => answer === null || (key === "other_health" && answer && !detail.trim()),
      );
      const validation = [
        () => personalError(form.personal),
        () => (firstUnanswered >= 0 ? healthRows[firstUnanswered].label : ""),
        () =>
          form.procedure.value && !/^\d+(?:[.,]\d{1,2})?$/.test(form.procedure.value.trim())
            ? "Informe um valor válido."
            : "",
        () => (form.accepted ? "" : "Confirme que leu e aceitou a declaração."),
        () => {
          if (!remote && !extra.professional_signature.length) return "Colete a assinatura do profissional.";
          if (
            ageFor(form.personal.birth_date) < 18 &&
            ((!remote && (!extra.guardian_signature.length || !form.guardian?.present)) ||
              !form.guardian?.relationship?.trim() ||
              !form.guardian.name?.trim() ||
              !(form.guardian.cpf || form.guardian.rg))
          )
            return "Informe os dados do responsável, confirme a presença e colete a assinatura.";
          return confirmed && signature.length ? "" : "Desenhe e confirme a assinatura.";
        },
      ];
      const indices = sign ? [0, 1, 2, 3, 4] : advance ? [step] : [];
      for (const index of indices) {
        const message = validation[index]();
        if (message) {
          setStep(index);
          if (index === 1) setHealthPage(Math.floor((healthOffset + firstUnanswered) / questionsPerPage));
          throw new Error(index === 1 ? `Responda e detalhe quando necessário: ${message}` : message);
        }
      }
      const body = { ...form, revision: item.revision };
      if (remote && sign) {
        await request("", "POST", { ...body, signature, template_version: history.template.version });
        setSent(true);
        setForm(null);
        setSignature([]);
        setItem(null);
        return;
      }
      const result =
        (remote || received) && !sign
          ? { item: { ...item, draft: form } }
          : sign
            ? await request(`${base}/${item.id}/sign`, "POST", {
                ...body,
                ...extra,
                signature,
                template_version: history.template.version,
              })
            : await request(`${base}/${item.id}`, "PATCH", body);
      setItem(result.item);
      setForm(sign ? null : result.item.draft);
      if (sign) {
        setHistory((current) => ({
          ...current,
          items: [result.item, ...current.items.filter((row) => row.id !== result.item.id)],
        }));
      }
      if (advance) {
        if (step === 1 && (healthPage + 1) * questionsPerPage < form.answers.length) setHealthPage(healthPage + 1);
        else setStep(step + 1);
      }
    });
  }

  function returnForCorrection() {
    if (
      !window.confirm("Arquivar a resposta recebida e liberar novo preenchimento? Será necessário assinar novamente.")
    )
      return;
    run(async () => {
      await request(base + "/" + item.id + "/return", "POST", { revision: item.revision });
      setHistory(await request(historyPath, "GET"));
      setItem(null);
      setForm(null);
      setSignature([]);
    });
  }

  async function makeLink() {
    await run(async () => {
      const data = await request("/sessions/" + appointmentId + "/share", "POST", {});
      const url = publicLinkForTenant("/ficha-tatuagem", data.tenant) + "#" + data.token;
      setLink(url);
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
      } catch {
        setCopied(false);
      }
      setHistory(await request(historyPath, "GET"));
    });
  }
  if (sent)
    return (
      <main className="tattoo-remote panel">
        <h1>Ficha enviada</h1>
        <p>O profissional fará a conferência e a assinatura no estúdio. Pode fechar esta página.</p>
      </main>
    );
  const Container = remote ? RemoteContainer : Modal;
  return (
    <Container
      open
      title="Anamnese do Cliente"
      subtitle={!remote && history ? [history.establishment, history.professional].filter(Boolean).join(" · ") : undefined}
      size="workspace"
      confirmClose={Boolean(form)}
      dirty={dirty}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className={`tattoo-anamnesis${remote ? "" : " tattoo-anamnesis-studio"}`}>
        <div className="tattoo-anamnesis-main stack">
          {remote && history && (
            <p>
              {history.establishment} · {history.professional}
            </p>
          )}
          {!remote && !item && history && (
            <>
              {appointmentId && (
                <section className="tattoo-anamnesis-modes" aria-label="Preenchimento da ficha">
                  <div className="tattoo-anamnesis-mode-options">
                    <Button variant="secondary" disabled={busy} onClick={create}>
                      <Tablet size={16} aria-hidden="true" /> Preenchimento no estúdio
                    </Button>
                    <Button variant="secondary" disabled={busy} onClick={makeLink}>
                      <Share2 size={16} aria-hidden="true" /> Compartilhar link para o cliente
                    </Button>
                  </div>
                  <small>Uso único por 24 horas. Gerar outro link ou salvar no estúdio invalida o anterior.</small>
                  {link && (
                    <label>
                      {copied ? "Link copiado" : "Copie o link"}
                      <input readOnly value={link} onFocus={(event) => event.target.select()} />
                    </label>
                  )}
                </section>
              )}
              <div className="tattoo-anamnesis-actions">
                <h2>Histórico de fichas</h2>
                {!appointmentId && (
                  <Button disabled={busy} onClick={create}>
                    Nova versão avulsa
                  </Button>
                )}
              </div>
              {pending.length ? (
                <ul className="tattoo-list" aria-label="Fichas">
                  {pending.map((row) => (
                    <li key={row.id}>
                      <div>
                        <strong>Versão {row.version}</strong>
                        <div>
                          {row.received ? "Recebida · aguarda conferência" : "Pendente"} ·{" "}
                          {dateTime.format(new Date(row.updated_at))}
                          {row.appointment_id ? ` · Sessão #${row.appointment_id}` : ""}
                        </div>
                      </div>
                      <Button variant="secondary" disabled={busy} onClick={() => open(row.id)}>
                        Continuar
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="field-hint">Nenhuma ficha pendente para {appointmentId ? "esta sessão" : "este cliente"}.</p>
              )}
            </>
          )}
          {!item && !history && !error && <p role="status">Carregando anamnese…</p>}
          {item?.signed_at && (
            <>
              <Button variant="secondary" onClick={backToHistory}>
                Voltar ao histórico
              </Button>
              <SignedForm key={item.id} item={item} getPdf={() => getPdf(`${base}/${item.id}/pdf`)} />
            </>
          )}
          {form && (
            <section className="tattoo-anamnesis-sheet stack">
              {!remote && (
                <div className="tattoo-anamnesis-document-title">
                  <span>{history.establishment}</span>
                  <p>Ficha de anamnese · Tatuagem</p>
                </div>
              )}
              <div className="tattoo-anamnesis-progress" aria-label={`Etapa ${step + 1} de 5`}>
                {steps.map((label, index) => (
                  <span key={label} aria-current={step === index ? "step" : undefined} title={label}>
                    {index + 1}
                    <small>{label}</small>
                  </span>
                ))}
              </div>
              <h2 className="tattoo-anamnesis-section-title" ref={headings} tabIndex={-1}>
                {steps[step]}
              </h2>
              {received && (
                <Button variant="secondary" disabled={busy} onClick={returnForCorrection}>
                  Solicitar novo preenchimento
                </Button>
              )}
              {received && (
                <p>
                  Ficha recebida em {dateTime.format(new Date(item.remote_submission.signed_at))}. Confira as respostas
                  antes de assinar.
                </p>
              )}
              {step > 0 && form.answers.some((row) => row.answer) && (
                <div role="alert" className="tattoo-risk">
                  <strong>Atenção antes do procedimento</strong>
                  <p>
                    {form.answers
                      .filter((row) => row.answer)
                      .map((row) => row.label)
                      .join(" · ")}
                  </p>
                  Revise com o profissional os cuidados necessários.
                </div>
              )}
              <fieldset className="tattoo-step" disabled={received && step < 4}>
                <FormStep
                  remote={remote}
                  received={received}
                  step={step}
                  form={form}
                  setForm={setForm}
                  template={history.template}
                  professional={history.professional}
                  extra={extra}
                  setExtra={setExtra}
                  signature={signature}
                  setSignature={setSignature}
                  confirmed={confirmed}
                  setConfirmed={setConfirmed}
                  healthPage={healthPage}
                />
              </fieldset>
              <div className="tattoo-anamnesis-actions">
                <Button
                  variant="secondary"
                  disabled={busy || (remote && !step)}
                  onClick={() => {
                    if (!step) {
                      backToHistory();
                      return;
                    }
                    setError("");
                    if (step === 1 && healthPage > 0) setHealthPage(healthPage - 1);
                    else {
                      if (step === 4) {
                        if (!received) setSignature([]);
                        setConfirmed(false);
                        setExtra({ professional_signature: [], guardian_signature: [] });
                      }
                      setStep(step - 1);
                    }
                  }}
                >
                  {step ? "Voltar" : "Histórico"}
                </Button>
                {!remote && !received && (
                  <Button variant="secondary" disabled={busy} onClick={() => save()}>
                    Salvar rascunho
                  </Button>
                )}
                {step < 4 ? (
                  <Button disabled={busy} onClick={() => save({ advance: true })}>
                    Avançar
                  </Button>
                ) : (
                  <Button disabled={busy || !confirmed} onClick={() => save({ sign: true })}>
                    {remote ? "Assinar e enviar" : "Assinar e finalizar"}
                  </Button>
                )}
              </div>
            </section>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
        {!remote && history && (
          <aside className="tattoo-anamnesis-archive" aria-label="Fichas arquivadas">
            <div className="tattoo-anamnesis-archive-heading">
              <h2>Fichas arquivadas ({archived.length})</h2>
              <ShieldCheck size={18} aria-hidden="true" />
            </div>
            {archiveUnavailable && <p role="status">Não foi possível carregar todo o histórico do cliente.</p>}
            {archived.length ? (
              <ul>
                {archived.map((row) => (
                  <li key={row.id}>
                    <div className="tattoo-anamnesis-archive-heading">
                      <strong>Versão {row.version}</strong>
                      <span>Assinada</span>
                    </div>
                    <small>{dateTime.format(new Date(row.signed_at))}</small>
                    <small>{row.appointment_id ? `Sessão #${row.appointment_id}` : "Ficha avulsa"}</small>
                    <Button
                      variant="ghost"
                      disabled={busy || row.id === item?.id}
                      onClick={() => open(row.id)}
                    >
                      <FileText size={14} aria-hidden="true" /> Consultar
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="field-hint">Nenhuma ficha assinada.</p>
            )}
          </aside>
        )}
      </div>
    </Container>
  );
}

function RemoteContainer({ children }) {
  return (
    <main className="panel tattoo-remote">
      <h1>Ficha de anamnese</h1>
      {children}
    </main>
  );
}

export function RemoteTattooForm() {
  const [token] = useState(() => window.location.hash.slice(1));
  async function request(_path, _method, submission) {
    const result = await publicApiFetch("/public/tattoo-form", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, submission }),
    });
    const data = await result.json();
    if (!result.ok) throw new Error(data.error || "Não foi possível acessar a ficha.");
    return data;
  }
  return (
    <TattooAnamnesis remote clientId={null} appointmentId={null} request={request} getPdf={null} onClose={() => {}} />
  );
}
