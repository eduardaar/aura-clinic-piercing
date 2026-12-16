import { useId, useState } from "react";
import { Modal } from "../../components/common/Crud";
import { Button, Checkbox, Input, Select, Textarea } from "../../components/common/Ui";
import { appointmentWindow,occupiedWarning } from "../../lib/calendarUtils";
import { formatDate } from "../../lib/utils";
import { currency } from "../shared/helpers";
import { cpfMask } from "./TattooAnamnesis";

export const paymentOptions = ["Pix", "Dinheiro", "Cartão de débito", "Cartão de crédito", "Transferência"];

function PaymentMethod({ value, onChange, label = "Forma de pagamento", required = true }) {
  return (
    <Select label={label} value={value} onChange={onChange} required={required}>
      {paymentOptions.map((method) => (
        <option key={method} value={method}>
          {method}
        </option>
      ))}
    </Select>
  );
}

function TattooModal({ title, onClose, onSave, children, submitLabel = "Salvar" }) {
  const formId = useId();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave();
    } catch (failure) {
      setError(failure.message || "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={title}
      formId={formId}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy ? "Salvando…" : submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} className="stack" onSubmit={submit}>
        {children}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

export function ClientDialog({ client, request, onClose, onSaved }) {
  const [form, setForm] = useState({
    phone: client?.whatsapp || "",
    cpf: "",
    full_name: "",
    email: "",
    birth_date: "",
    notes: client?.notes || "",
  });
  const [match, setMatch] = useState(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");
  const [looking, setLooking] = useState(false);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  async function lookup() {
    setLooking(true);
    setError("");
    try {
      const result = await request("/clients/lookup", "POST", { phone: form.phone, cpf: form.cpf });
      setMatch(result.client);
      setChecked(true);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLooking(false);
    }
  }

  return (
    <TattooModal
      title={client ? "Observações do cliente" : "Vincular ou cadastrar cliente"}
      onClose={onClose}
      onSave={async () => {
        if (!client && !checked) {
          throw new Error("Busque pelo CPF ou telefone antes de salvar.");
        }
        const result = client
          ? await request(`/clients/${client.id}`, "PATCH", { notes: form.notes })
          : await request("/clients", "POST", form);
        onSaved(client?.id || result.id);
      }}
    >
      {!client && (
        <>
          <div className="tattoo-inline">
            <Input
              label="Telefone com DDD"
              type="tel"
              value={form.phone}
              disabled={looking}
              onChange={(value) => {
                set("phone", value);
                setChecked(false);
                setMatch(null);
              }}
            />
            <Input label="CPF" inputMode="numeric" value={form.cpf} disabled={looking} onChange={(value) => {
              set("cpf", cpfMask(value));
              setChecked(false);
              setMatch(null);
            }} />
            <Button type="button" variant="secondary" disabled={looking || (!form.phone && !form.cpf)} onClick={lookup}>
              {looking ? "Buscando…" : "Buscar cliente"}
            </Button>
          </div>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          {checked &&
            (match ? (
              <p role="status">
                Cadastro encontrado. Você pode vincular <strong>{match.full_name}</strong>.
              </p>
            ) : (
              <div className="form-grid">
                <Input
                  label="Nome completo"
                  value={form.full_name}
                  maxLength={180}
                  required
                  onChange={(value) => set("full_name", value)}
                />
                <Input label="E-mail" type="email" value={form.email} onChange={(value) => set("email", value)} />
                <Input
                  label="Data de nascimento"
                  type="date"
                  value={form.birth_date}
                  onChange={(value) => set("birth_date", value)}
                />
              </div>
            ))}
        </>
      )}
      {(client || checked) && (
        <Textarea
          label="Observações do cliente"
          value={form.notes}
          maxLength={4000}
          onChange={(value) => set("notes", value)}
        />
      )}
    </TattooModal>
  );
}

export function SessionDialog({
  appointments=[],
  item,
  defaults,
  clients,
  selectedClient,
  clientProjects,
  onClient,
  onSearch,
  request,
  onClose,
  onSaved,
}) {
  const [form, setForm] = useState({
    client_id: String(defaults.client_id || ""),
    project_id: "",
    project_name: "",
    procedure: item?.procedure || "Tatuagem",
    description: item?.description || "",
    piercing_region: item?.piercing_region || "",
    notes: item?.notes || "",
    appointment_date: item?.appointment_date || defaults.appointment_date,
    appointment_time: item?.appointment_time || defaults.appointment_time || "10:00",
    duration_minutes: String(item?.duration_minutes || 60),
    total_value: item?.total_value ?? "",
    deposit_value: "",
    deposit_method: "Pix",
  });
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const windowInfo=appointmentWindow(form.appointment_date,form.appointment_time,form.duration_minutes,appointments,item?.id);
  const choices =
    selectedClient && !clients.some((client) => client.id === selectedClient.id)
      ? [selectedClient, ...clients]
      : clients;

  return (
    <TattooModal
      title={item ? "Editar sessão" : "Nova sessão"}
      onClose={onClose}
      onSave={async () => {
        if(windowInfo.conflict) throw new Error(occupiedWarning);
        await request(item ? `/sessions/${item.id}` : "/sessions", item ? "PATCH" : "POST", form);
        onSaved();
      }}
    >
      {!item && (
        <>
          <Input label="Buscar cliente vinculado" onChange={onSearch} />
          <Select
            label="Cliente"
            value={form.client_id}
            required
            onChange={(value) => {
              setForm((current) => ({ ...current, client_id: value, project_id: "" }));
              onClient(value);
            }}
          >
            <option value="">Selecione um cliente</option>
            {choices.map((client) => (
              <option key={client.id} value={String(client.id)}>
                {client.full_name}
              </option>
            ))}
          </Select>
          <Select label="Projeto" value={form.project_id} onChange={(value) => set("project_id", value)}>
            <option value="">Criar um projeto</option>
            {clientProjects.map((project) => (
              <option key={project.id} value={String(project.id)}>
                {project.name}
              </option>
            ))}
          </Select>
          {!form.project_id && (
            <Input
              label="Nome do projeto"
              value={form.project_name}
              maxLength={160}
              required
              onChange={(value) => set("project_name", value)}
            />
          )}
        </>
      )}
      <div className="form-grid">
        <Input
          label="Data"
          type="date"
          value={form.appointment_date}
          required
          onChange={(value) => set("appointment_date", value)}
        />
        <Input
          label="Horário"
          type="time"
          value={form.appointment_time}
          required
          onChange={(value) => set("appointment_time", value)}
        />
        <Input
          label="Duração (horas)"
          type="number"
          min={Number(form.duration_minutes)%30 ? 0.01 : 0.5} step={Number(form.duration_minutes)%30 ? "any" : 0.5}
          max={24}
          value={form.duration_minutes ? Number(form.duration_minutes)/60 : ""}
          required
          onChange={(value) => set("duration_minutes", Math.round(Number(value)*60))}
        />
        <small>{windowInfo.label}</small>
        {windowInfo.conflict && <p className="form-error">{occupiedWarning}</p>}
        <Input
          label="Tipo de serviço"
          value={form.procedure}
          maxLength={120}
          required
          onChange={(value) => set("procedure", value)}
        />
        <Input
          label="Região do corpo"
          value={form.piercing_region}
          maxLength={120}
          onChange={(value) => set("piercing_region", value)}
        />
        <Input
          label="Valor combinado (R$)"
          type="number"
          min={0}
          step="0.01"
          value={form.total_value}
          required
          onChange={(value) => set("total_value", value)}
        />
        {!item && (
          <>
            <Input
              label="Sinal já recebido (R$)"
              type="number"
              min={0}
              step="0.01"
              value={form.deposit_value}
              onChange={(value) => set("deposit_value", value)}
            />
            {Number(form.deposit_value) > 0 && (
              <PaymentMethod value={form.deposit_method} onChange={(value) => set("deposit_method", value)} />
            )}
          </>
        )}
      </div>
      {!item && (
        <p className="field-hint">
          Saldo previsto {currency.format(Math.max(0, Number(form.total_value) - Number(form.deposit_value)))}
        </p>
      )}
      <Textarea
        label="Descrição do trabalho"
        value={form.description}
        maxLength={4000}
        required
        onChange={(value) => set("description", value)}
      />
      <Textarea
        label="Observações da sessão"
        value={form.notes}
        maxLength={4000}
        onChange={(value) => set("notes", value)}
      />
    </TattooModal>
  );
}

const actionLabels = {
  deposit: "Registrar sinal",
  complete: "Concluir sessão",
  payments: "Registrar recebimento",
  cancel: "Cancelar sessão",
};

export function SessionActionDialog({ type, item, request, onClose, onSaved }) {
  const [form, setForm] = useState({
    amount: type === "payments" ? item.remaining_value : "",
    method: "Pix",
    indicator:"",indicator_confirmed:false,
    executed_minutes: item.duration_minutes,
    resolution: Number(item.deposit_value) > 0 && item.deposit_status === "pago" ? "retain_deposit" : "no_payment",
    refund_method: "Pix",
    reason: "",
    key: crypto.randomUUID(),
  });
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  return (
    <TattooModal
      title={actionLabels[type]}
      submitLabel={type === "cancel" ? "Confirmar cancelamento" : actionLabels[type]}
      onClose={onClose}
      onSave={async () => {
        await request(`/sessions/${item.id}/${type}`, "POST", form);
        onSaved();
      }}
    >
      <p>
        <strong>{item.client_name}</strong> · {formatDate(item.appointment_date)} às {item.appointment_time} ·{" "}
        {item.project_name}
      </p>
      {type === "cancel" ? (
        <>
          {form.resolution !== "no_payment" && (
            <Select label="Destino do sinal" value={form.resolution} onChange={(value) => set("resolution", value)}>
              <option value="retain_deposit">Reter sinal recebido</option>
              <option value="manual_refund">Registrar reembolso já feito</option>
            </Select>
          )}
          {form.resolution === "manual_refund" && (
            <PaymentMethod
              label="Forma do reembolso"
              value={form.refund_method}
              onChange={(value) => set("refund_method", value)}
            />
          )}
          <Textarea
            label="Motivo do cancelamento"
            value={form.reason}
            maxLength={500}
            required
            onChange={(value) => set("reason", value)}
          />
        </>
      ) : (
        <>
          <p className="field-hint">Saldo da sessão {currency.format(item.remaining_value)}</p>
          {type==="complete" && <>
            <Input label="Identificação do indicador químico" required value={form.indicator} onChange={v=>set("indicator",v)}/>
            <Checkbox checked={form.indicator_confirmed} onChange={v=>set("indicator_confirmed",v)} label="Revisei e confirmo o indicador químico aprovado."/>
          </>}
          {type === "complete" && (
            <Input
              label="Tempo de execução (horas)"
              type="number"
              min={0.01} step="any"
              max={24}
              value={Number(form.executed_minutes)/60 || ""}
              required
              onChange={(value) => set("executed_minutes", Math.round(Number(value)*60))}
            />
          )}
          <Input
            label={type === "complete" ? "Valor recebido agora (opcional)" : "Valor recebido (R$)"}
            type="number"
            min={type === "complete" ? 0 : 0.01}
            max={item.remaining_value}
            step="0.01"
            value={form.amount}
            required={type !== "complete"}
            onChange={(value) => set("amount", value)}
          />
          {Number(form.amount) > 0 && <PaymentMethod value={form.method} onChange={(value) => set("method", value)} />}
          {type === "complete" && (
            <p className="field-hint">O saldo que ficar em aberto poderá ser recebido depois no Financeiro.</p>
          )}
        </>
      )}
    </TattooModal>
  );
}

export function HoursDialog({ hours, request, onClose, onSaved }) {
  const active = hours.filter((item) => Number(item.is_active));
  const [weekdays, setWeekdays] = useState(active.map((item) => Number(item.weekday)));
  const [start, setStart] = useState(active[0]?.start_time?.slice(0, 5) || "09:00");
  const [end, setEnd] = useState(active[0]?.end_time?.slice(0, 5) || "18:00");
  return (
    <TattooModal
      title="Horários de trabalho"
      onClose={onClose}
      onSave={async () => {
        await request("/hours", "PUT", { weekdays, start, end });
        onSaved();
      }}
    >
      <div className="tattoo-weekdays">
        {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((day, index) => (
          <Checkbox
            key={day}
            label={day}
            checked={weekdays.includes(index)}
            onChange={(checked) =>
              setWeekdays((current) => (checked ? [...current, index] : current.filter((value) => value !== index)))
            }
          />
        ))}
      </div>
      <div className="form-grid">
        <Input label="Início" type="time" value={start} onChange={setStart} required />
        <Input label="Fim" type="time" value={end} onChange={setEnd} required />
      </div>
      <p className="field-hint">O intervalo vale para todos os dias marcados. Use bloqueios para pausas ou exceções.</p>
    </TattooModal>
  );
}

export function BlockDialog({ date, request, onClose, onSaved }) {
  const [form, setForm] = useState({ date, start: "13:00", end: "14:00", reason: "" });
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  return (
    <TattooModal
      title="Bloquear horário"
      onClose={onClose}
      onSave={async () => {
        await request("/blocks", "POST", form);
        onSaved();
      }}
    >
      <div className="form-grid">
        <Input label="Data" type="date" value={form.date} required onChange={(value) => set("date", value)} />
        <Input label="Início" type="time" value={form.start} required onChange={(value) => set("start", value)} />
        <Input label="Fim" type="time" value={form.end} required onChange={(value) => set("end", value)} />
      </div>
      <Input label="Motivo" value={form.reason} maxLength={200} required onChange={(value) => set("reason", value)} />
    </TattooModal>
  );
}
