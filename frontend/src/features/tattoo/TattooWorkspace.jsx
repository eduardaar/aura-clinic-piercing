import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { CrudHeader, Modal } from "../../components/common/Crud";
import { Button, Input, Select, StatusBadge, Tabs } from "../../components/common/Ui";
import { apiFetch, useApiInvalidate, useFetch } from "../../lib/api";
import { buildCalendar, dateKey, movePeriod } from "../../lib/calendarUtils";
import { formatDate } from "../../lib/utils";
import { DailyAgenda, GoogleLikeCalendar } from "../agenda/Agenda";
import { currency, statusClass } from "../shared/helpers";
import { BlockDialog, ClientDialog, HoursDialog, SessionActionDialog, SessionDialog } from "./TattooDialogs";
import { TattooAnamnesis } from "./TattooAnamnesis";
import "./tattoo.css";

const CLOSED = new Set(["atendido", "cancelado", "nao_compareceu"]);
const statusNames = {
  atendido: "Concluída",
  cancelado: "Cancelada",
  nao_compareceu: "Não compareceu",
  confirmado: "Agendada", em_atendimento:"Aguardando finalização",
};

function todayKey() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

function isoDay(value) {
  return new Date(`${value}T12:00:00`);
}

function ResultState({ query }) {
  if (query.error)
    return (
      <p className="form-error" role="alert">
        {query.error}
      </p>
    );
  return query.loading ? <p role="status">Carregando…</p> : null;
}

function SharedAppointment({ item, showDate = false }) {
  return (
    <>
      <strong>{item.professional_name} · Espaço ocupado</strong>
      <small>{showDate && `${formatDate(item.appointment_date)} · `}{item.appointment_time.slice(0, 5)}–{item.end_time.slice(0, 5)}</small>
    </>
  );
}

function SessionList({ items, onSelect, empty = "Nenhuma sessão neste período." }) {
  if (!items?.length) return <p className="field-hint">{empty}</p>;
  return (
    <ul className="tattoo-list">
      {items.map((item) => (
        <li key={item.id}>
          {item.shared ? (
            <span className="tattoo-shared-appointment"><SharedAppointment item={item} showDate /></span>
          ) : (
            <>
              <Button variant="ghost" onClick={() => onSelect(item)}>
                <strong>{item.client_name}</strong> · {item.project_name}
                <small>{formatDate(item.appointment_date)} às {item.appointment_time}</small>
              </Button>
              <StatusBadge status={statusNames[item.status] || item.status} />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function PaymentsList({ items }) {
  if (!items?.length) return <p className="field-hint">Nenhum recebimento registrado.</p>;
  return (
    <ul className="tattoo-list">
      {items.map((item) => (
        <li key={item.receipt_id}>
          <span>
            <strong>{item.client_name}</strong>
            <small>
              {formatDate(String(item.paid_at).slice(0, 10))} · {item.method}
              {item.payment_type === "sinal" ? " · Sinal" : ""}
            </small>
          </span>
          <strong>{currency.format(item.amount)}</strong>
        </li>
      ))}
    </ul>
  );
}

export function TattooWorkspace({ user }) {
  const administrator = user?.role === "admin";
  const professionals = useFetch(administrator ? "/professionals?limit=100&category=tattoo" : null);
  const options = (professionals.data?.items || []).filter((item) => item.professional_category === "tattoo");
  const [professional, setProfessional] = useState(administrator?new URLSearchParams(location.search).get("professional_id")||"": "");
  return (
    <section className="stack tattoo-workspace">
      <CrudHeader title="Tatuagem" />
      {administrator && (
        <div className="panel">
          <ResultState query={professionals} />
          <Select label="Tatuador" value={professional} onChange={setProfessional}>
            <option value="">Selecione o profissional</option>
            {options.map((item) => (
              <option key={item.id} value={String(item.id)}>
                {item.name}
                {Number(item.active) ? "" : " (inativo)"}
              </option>
            ))}
          </Select>
          {!professionals.loading && !professionals.error && !options.length && (
            <p className="field-hint">
              Cadastre um tatuador em Agenda → Mais opções → Configurações da Agenda → Profissionais.
            </p>
          )}
        </div>
      )}
      {(!administrator || professional) && <TattooPanels key={professional || user.id} professional={professional} />}
    </section>
  );
}

function TattooPanels({ professional }) {
  const [tab, setTab] = useState(new URLSearchParams(location.search).has("pending")?"agenda":"inicio");
  const [mode, setMode] = useState("diario");
  const [date, setDate] = useState(() => isoDay(todayKey()));
  const [dialog, setDialog] = useState(null);
  const [selected, setSelected] = useState(null);
  const [clientId, setClientId] = useState("");
  const [clientSearch, setClientSearch] = useState("");
  const [sessionSearch, setSessionSearch] = useState("");
  const [sessionClientId, setSessionClientId] = useState("");
  const [after, setAfter] = useState("");
  const [offset, setOffset] = useState(0);
  const [from, setFrom] = useState(() => `${todayKey().slice(0, 7)}-01`);
  const [to, setTo] = useState(todayKey);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const invalidate = useApiInvalidate();

  function path(resource, params = {}) {
    const query = new URLSearchParams(professional ? { ...params, professional_id: professional } : params);
    return `/tattoo${resource}${query.size ? `?${query}` : ""}`;
  }

  async function request(resource, method, data) {
    const response = await apiFetch(path(resource), {
      method,
      headers: { "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Não foi possível salvar.");
    return payload;
  }

  const overview = useFetch(tab === "inicio" ? path("/overview") : null);
  const period = buildCalendar([], mode, date);
  const agenda = useFetch(
    tab === "agenda" || tab==="inicio" || dialog?.type === "hours"
      ? path("/agenda", { from: period.days[0].key, to: period.days.at(-1).key })
      : null,
    { refetchInterval: tab === "agenda" ? 30_000 : undefined },
  );
  const clients = useFetch(tab === "clientes" && !clientId ? path("/clients", { q: clientSearch, after }) : null);
  const client = useFetch(tab === "clientes" && clientId ? path(`/clients/${clientId}`) : null);
  const sessionClients = useFetch(
    dialog?.type === "session" && !dialog.item ? path("/clients", { q: sessionSearch }) : null,
  );
  const sessionClient = useFetch(
    dialog?.type === "session" && !dialog.item && sessionClientId ? path(`/clients/${sessionClientId}`) : null,
  );
  const finance = useFetch(
    tab === "financeiro" && from && to ? path("/finance", { from, to, offset: String(offset) }) : null,
  );
  const agendaItems = [
    ...(agenda.data?.items || []),
    ...(agenda.data?.shared_items || []).map((item) => ({ ...item, shared: true })),
  ].sort((a, b) => a.appointment_date.localeCompare(b.appointment_date) ||
    a.appointment_time.localeCompare(b.appointment_time));
  const nextCalendar = buildCalendar(agendaItems, mode, date);

  function refresh() {
    invalidate("/tattoo/overview", "/tattoo/agenda", "/tattoo/clients", "/tattoo/finance", "/tattoo/sessions", "/appointments");
  }

  function openSession(defaults = {}) {
    if(agenda.data?.reviews?.some(row=>row.overdue)){
      setPanel("agenda");
      setError("Existem atendimentos anteriores pendentes de finalização.");
      return;
    }
    setSessionSearch("");
    setSessionClientId(String(defaults.client_id || ""));
    setDialog({ type: "session", defaults: { appointment_date: dateKey(date), ...defaults } });
  }

  function setPanel(next) {
    setTab(next);
    setSelected(null);
    setError("");
  }

  function saveDialog() {
    refresh();
    setDialog(null);
    setSelected(null);
  }

  async function quickAction(resource, method) {
    setBusy(true);
    setError("");
    try {
      await request(resource, method);
      refresh();
    } catch (failure) {
      setError(failure.message || "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  }

  const selectSession = (item) => {
    setSelected(item);
    setError("");
  };
  const renderEvent = (item) => item.shared ? (
    <div key={item.id} className="calendar-event tattoo-shared-appointment" onClick={(event) => event.stopPropagation()}>
      <SharedAppointment item={item} />
    </div>
  ) : (
    <button
      type="button"
      key={item.id}
      className={`calendar-event ${statusClass[item.status] || ""}`}
      onClick={(event) => {
        event.stopPropagation();
        selectSession(item);
      }}
    >
      <strong>
        {item.appointment_time} · {item.client_name}
      </strong>
      <span>{item.professional_name} · {item.project_name} · {item.procedure} · {item.end_time} · {item.duration_minutes/60} h {item.status==="atendido"?"· Finalizado":""}</span>
    </button>
  );
  const stats = overview.data?.stats;
  const clientProfile = client.data?.client;

  return (
    <Tabs value={tab} onValueChange={setPanel}>
      <Tabs.List aria-label="Área de tatuagem">
        <Tabs.Trigger value="inicio">Painel</Tabs.Trigger>
        <Tabs.Trigger value="agenda">Agenda</Tabs.Trigger>
        <Tabs.Trigger value="clientes">Clientes</Tabs.Trigger>
        <Tabs.Trigger value="financeiro">Financeiro</Tabs.Trigger>
      </Tabs.List>

      <Tabs.Content value="inicio" className="stack">
        <ResultState query={overview} />
        {stats && (
          <>
            <div className="tattoo-metrics">
              <div className="panel">
                <span>Sessões hoje</span>
                <strong>{overview.data.today.length}</strong>
              </div>
              <div className="panel">
                <span>Clientes vinculados</span>
                <strong>{stats.clients}</strong>
              </div>
              <div className="panel">
                <span>Concluídas no mês</span>
                <strong>{stats.completed}</strong>
              </div>
              <div className="panel">
                <span>Recebido no mês</span>
                <strong>{currency.format(stats.revenue)}</strong>
              </div>
              <div className="panel">
                <span>Em aberto</span>
                <strong>{currency.format(stats.outstanding)}</strong>
              </div>
            </div>
            <div className="tattoo-columns">
              <section className="panel">
                <h2>Hoje</h2>
                <SessionList items={overview.data.today} onSelect={selectSession} />
              </section>
              <section className="panel">
                <h2>Próximas sessões</h2>
                <SessionList items={overview.data.upcoming} onSelect={selectSession} />
              </section>
              <section className="panel">
                <h2>Próximos horários livres de 1h</h2>
                {overview.data.slots.length ? (
                  <ul className="tattoo-list">
                    {overview.data.slots.map((slot) => (
                      <li key={`${slot.date} ${slot.time}`}>
                        <Button
                          variant="ghost"
                          onClick={() => openSession({ appointment_date: slot.date, appointment_time: slot.time })}
                        >
                          {formatDate(slot.date)} · {slot.time}–{slot.end_time}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="field-hint">Confira seus horários de trabalho na Agenda.</p>
                )}
              </section>
            </div>
          </>
        )}
      </Tabs.Content>

      <Tabs.Content value="agenda" className="stack">
        <div className="panel stack">
          <CrudHeader
            title="Agenda"
            actionLabel="Nova sessão"
            onAction={() => openSession()}
            actions={[
              { label: "Bloquear horário", onClick: () => setDialog({ type: "block" }) },
              { label: "Horários de trabalho", onClick: () => setDialog({ type: "hours" }) },
            ]}
          />
          <div className="tattoo-inline">
            <Button
              variant="secondary"
              aria-label="Período anterior"
              onClick={() => setDate(movePeriod(date, mode, -1))}
            >
              <ChevronLeft size={18} />
            </Button>
            <Button variant="secondary" aria-label="Próximo período" onClick={() => setDate(movePeriod(date, mode, 1))}>
              <ChevronRight size={18} />
            </Button>
            <Button variant="ghost" onClick={() => setDate(isoDay(todayKey()))}>
              Hoje
            </Button>
            <strong>{nextCalendar.title}</strong>
            <Select label="Visão" value={mode} onChange={setMode}>
              <option value="diario">Diária</option>
              <option value="semanal">Semanal</option>
              <option value="mensal">Mensal</option>
            </Select>
          </div>
          <ResultState query={agenda} />
          {agenda.data?.pending?.map(row=><Button key={row.id} variant="secondary" onClick={()=>selectSession(row)}>{row.client_name} · {formatDate(row.appointment_date)} · {agenda.data.reviews.some(r=>r.id===row.id && r.overdue)?"Atrasado — ultrapassou 24 horas":"Aguardando finalização"}</Button>)}
          {agenda.data?.items &&
            (mode === "diario" ? (
              <DailyAgenda day={nextCalendar.days[0]} renderEvent={renderEvent} onEmptySlot={openSession} />
            ) : (
              <>
                <div className="tattoo-calendar">
                  <GoogleLikeCalendar
                    days={nextCalendar.days}
                    mode={mode}
                    renderEvent={renderEvent}
                    onEmptySlot={openSession}
                  />
                </div>
                <div className="tattoo-mobile-calendar">
                  <SessionList items={agendaItems} onSelect={selectSession} />
                </div>
              </>
            ))}
        </div>
        <div className="panel">
          <h2>Horários bloqueados</h2>
          {agenda.data?.blocks?.length ? (
            <ul className="tattoo-list">
              {agenda.data.blocks.map((block) => (
                <li key={block.id}>
                  <span>
                    <strong>{block.reason}</strong>
                    <small>
                      {formatDate(block.start_datetime.slice(0, 10))} · {block.start_datetime.slice(11, 16)}–
                      {block.end_datetime.slice(11, 16)}
                    </small>
                  </span>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm("Remover este bloqueio da agenda?"))
                        void quickAction(`/blocks/${block.id}`, "DELETE");
                    }}
                  >
                    Remover
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="field-hint">Nenhum bloqueio neste período.</p>
          )}
        </div>
      </Tabs.Content>

      <Tabs.Content value="clientes" className="stack">
        {clientId ? (
          <div className="panel stack">
            <Button variant="secondary" onClick={() => setClientId("")}>
              Voltar à lista
            </Button>
            <ResultState query={client} />
            {clientProfile && (
              <>
                <CrudHeader
                  title={clientProfile.full_name}
                  actionLabel="Nova sessão"
                  onAction={() => openSession({ client_id: clientProfile.id })}
                  actions={[
                    {
                      label: "Editar observações",
                      onClick: () => setDialog({ type: "client", client: clientProfile }),
                    },
                  ]}
                />
                <p>
                  {[
                    clientProfile.whatsapp,
                    clientProfile.email,
                    clientProfile.birth_date && formatDate(clientProfile.birth_date),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {clientProfile.notes && <p className="tattoo-notes">{clientProfile.notes}</p>}
                {!professional && (
                  <section className="stack">
                    <h2>Anamnese</h2>
                    <Button variant="secondary" onClick={() => setDialog({ type: "anamnesis", clientId: clientProfile.id })}>
                      Consultar fichas
                    </Button>
                  </section>
                )}
                <h2>Projetos e sessões</h2>
                {client.data.projects.length ? (
                  client.data.projects.map((project) => (
                    <section key={project.id}>
                      <h3>{project.name}</h3>
                      <SessionList
                        items={client.data.sessions.filter((item) => item.tattoo_project_id === project.id)}
                        onSelect={selectSession}
                      />
                    </section>
                  ))
                ) : (
                  <p className="field-hint">Este cliente ainda não tem projetos.</p>
                )}
                <h2>Recebimentos</h2>
                <PaymentsList items={client.data.payments} />
              </>
            )}
          </div>
        ) : (
          <div className="panel stack">
            <CrudHeader
              title="Clientes"
              actionLabel="Adicionar cliente"
              onAction={() => setDialog({ type: "client" })}
            />
            <Input
              label="Buscar por nome ou telefone"
              value={clientSearch}
              onChange={(value) => {
                setClientSearch(value);
                setAfter("");
              }}
            />
            <ResultState query={clients} />
            {clients.data?.items?.length ? (
              <ul className="tattoo-list">
                {clients.data.items.map((item) => (
                  <li key={item.id}>
                    <Button variant="ghost" onClick={() => setClientId(String(item.id))}>
                      <strong>{item.full_name}</strong>
                      <small>{item.whatsapp}</small>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              !clients.loading && !clients.error && <p className="field-hint">Nenhum cliente encontrado.</p>
            )}
            <div className="tattoo-inline">
              {after && (
                <Button variant="secondary" onClick={() => setAfter("")}>
                  Voltar ao início
                </Button>
              )}
              {clients.data?.next && (
                <Button variant="secondary" onClick={() => setAfter(String(clients.data.next))}>
                  Mais clientes
                </Button>
              )}
            </div>
          </div>
        )}
      </Tabs.Content>

      <Tabs.Content value="financeiro" className="stack">
        <section className="panel stack">
          <h2>Recebimentos e valores em aberto</h2>
          <div className="tattoo-inline">
            <Input
              label="De"
              type="date"
              value={from}
              onChange={(value) => {
                setFrom(value);
                setOffset(0);
              }}
            />
            <Input
              label="Até"
              type="date"
              value={to}
              onChange={(value) => {
                setTo(value);
                setOffset(0);
              }}
            />
          </div>
          {from && to && <ResultState query={finance} />}
          {finance.data?.summary && (
            <>
              <p>
                Recebido no período <strong>{currency.format(finance.data.summary.received)}</strong>
              </p>
              <PaymentsList items={finance.data.items} />
              <div className="tattoo-inline">
                {offset > 0 && (
                  <Button variant="secondary" onClick={() => setOffset(Math.max(0, offset - 50))}>
                    Voltar
                  </Button>
                )}
                {finance.data.next && (
                  <Button variant="secondary" onClick={() => setOffset(finance.data.next)}>
                    Mais recebimentos
                  </Button>
                )}
              </div>
              <h3>Sessões com saldo</h3>
              <SessionList
                items={finance.data.pending}
                onSelect={selectSession}
                empty="Nenhuma sessão com saldo no período."
              />
            </>
          )}
        </section>
      </Tabs.Content>

      {selected && !dialog && (
        <Modal open title={selected.client_name} confirmClose={false} onClose={() => setSelected(null)}>
          <div className="stack">
            <div>
              <strong>{selected.project_name}</strong> · {selected.procedure} ·{" "}
              {statusNames[selected.status] || selected.status}
            </div>
            <p>
              {formatDate(selected.appointment_date)} às {selected.appointment_time} · {selected.duration_minutes} min
              {selected.piercing_region ? ` · ${selected.piercing_region}` : ""}
            </p>
            {selected.tattoo_executed_minutes && <p>Tempo de execução {selected.tattoo_executed_minutes} min</p>}
            <p className="tattoo-notes">{selected.description}</p>
            {selected.notes && <p className="tattoo-notes">{selected.notes}</p>}
            <p>
              Combinado {currency.format(selected.total_value)} · Sinal {currency.format(selected.deposit_value)} ·
              Saldo {currency.format(selected.remaining_value)}
            </p>
            <div className="tattoo-inline">
              {!CLOSED.has(selected.status) && (
                <>
                  {selected.status!=="em_atendimento" && <Button onClick={async()=>{await quickAction("/sessions/"+selected.id+"/start","POST");setSelected(null);}}>Iniciar sessão</Button>}
                  <Button onClick={() => setDialog({ type: "session", item: selected, defaults: {} })}>Editar</Button>
                  {!Number(selected.deposit_value) && Number(selected.remaining_value) > 0 && (
                    <Button variant="secondary" onClick={() => setDialog({ type: "deposit" })}>
                      Registrar sinal
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => setDialog({ type: "complete" })}>
                    Concluir sessão
                  </Button>
                  <Button variant="secondary" onClick={() => setDialog({ type: "cancel" })}>
                    Cancelar sessão
                  </Button>
                </>
              )}
              {selected.status === "atendido" && Number(selected.remaining_value) > 0 && (
                <Button onClick={() => setDialog({ type: "payments" })}>Registrar recebimento</Button>
              )}
              {!professional && <Button variant="secondary" onClick={() =>
                setDialog({ type: "anamnesis", clientId: selected.client_id, appointmentId: selected.id })}>
                Anamnese do Cliente
              </Button>}
            </div>
          </div>
        </Modal>
      )}

      {dialog?.type === "client" && (
        <ClientDialog
          client={dialog.client}
          request={request}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            saveDialog();
            setTab("clientes");
            setClientId(String(id));
          }}
        />
      )}
      {dialog?.type === "session" && (
        <SessionDialog appointments={agendaItems}
          item={dialog.item}
          defaults={dialog.defaults}
          request={request}
          clients={sessionClients.data?.items || []}
          onSearch={setSessionSearch}
          selectedClient={sessionClient.data?.client}
          clientProjects={sessionClient.data?.projects || []}
          onClient={setSessionClientId}
          onClose={() => setDialog(null)}
          onSaved={saveDialog}
        />
      )}
      {dialog?.type === "hours" && !agenda.loading && (
        <HoursDialog
          hours={agenda.data?.hours || []}
          request={request}
          onClose={() => setDialog(null)}
          onSaved={saveDialog}
        />
      )}
      {dialog?.type === "block" && (
        <BlockDialog date={dateKey(date)} request={request} onClose={() => setDialog(null)} onSaved={saveDialog} />
      )}
      {["deposit", "complete", "payments", "cancel"].includes(dialog?.type) && selected && (
        <SessionActionDialog
          item={selected}
          type={dialog.type}
          request={request}
          onClose={() => setDialog(null)}
          onSaved={saveDialog}
        />
      )}
      {dialog?.type === "anamnesis" && (
        <TattooAnamnesis clientId={dialog.clientId} appointmentId={dialog.appointmentId}
          request={request} getPdf={(resource) => apiFetch(path(resource))}
          onClose={() => setDialog(null)} />
      )}
      {dialog?.type !== "anamnesis" && error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Tabs>
  );
}
