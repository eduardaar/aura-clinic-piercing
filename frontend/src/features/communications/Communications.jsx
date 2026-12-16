import { useEffect, useMemo, useRef, useState } from "react";
import { MessageCircle, Play, Save, Sparkles } from "lucide-react";
import { apiFetch, useFetch } from "../../lib/api";
import { asArray } from "../../lib/utils";
import { Button, Checkbox, Input, Metric, Select, StatusBadge, Tabs, Textarea } from "../../components/common/Ui";
import { RowActions } from "../../components/common/Crud";
import { DataView } from "../../components/common/DataView";
import { CollapsibleIndicators } from "../../components/common/CollapsibleIndicators";

// Opções vindas das próprias notificações: nenhum filtro oferecido devolve
// lista vazia.
const distinctOptions = (rows, pick) => [...new Set(rows.map(pick).filter(Boolean))].sort();

const formatDateTime = (value) => (value ? new Date(value).toLocaleString("pt-BR") : "—");

const communicationCategories = [
  { key: "agenda", label: "Agenda", description: "Confirmações e lembretes de atendimentos." },
  { key: "postcare", label: "Pós-atendimento", description: "Acompanhamento e retorno após o procedimento." },
  { key: "relationship", label: "Relacionamento", description: "Mensagens gerais para manter contato com clientes." }
];

function categoryFor(item) {
  const content = `${item.name || ""} ${item.template_key || ""}`.toLowerCase();
  if (/(pós|pos|follow|retorno|cicatriz)/.test(content)) return "postcare";
  if (/(agend|confirm|lembret)/.test(content)) return "agenda";
  return "relationship";
}

function CommunicationCategory({ category, children }) {
  return (
    <section className="communication-category">
      <div className="communication-category-heading">
        <div>
          <h3>{category.label}</h3>
          <span>{category.description}</span>
        </div>
      </div>
      {children}
    </section>
  );
}

async function request(path, options = {}) {
  const response = await apiFetch(path, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "Não foi possível concluir a operação.");
  return payload;
}

export function Communications({ initialTab = "service" }) {
  const templatesRequest = useFetch("/communication-templates");
  const rulesRequest = useFetch("/automation-rules");
  const notificationsRequest = useFetch("/notifications",{refetchInterval:30000});
  const aiStatusRequest = useFetch("/ai-assistant/status");
  const creditsRequest = useFetch("/communication-credits");
  const [templates, setTemplates] = useState([]);
  const [rules, setRules] = useState([]);
  const dirtyTemplates = useRef(new Map());
  const dirtyRules = useRef(new Map());
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const [tab, setTab] = useState(initialTab);
  const [assistantTask, setAssistantTask] = useState("draft_message");
  const [assistantInput, setAssistantInput] = useState("");
  const [assistantOutput, setAssistantOutput] = useState("");
  const [assistantError, setAssistantError] = useState("");

  useEffect(() => setTemplates(asArray(templatesRequest.data?.templates).map((item) => dirtyTemplates.current.get(item.id) || item)), [templatesRequest.data]);
  useEffect(() => setRules(asArray(rulesRequest.data).map((item) => dirtyRules.current.get(item.id) || item)), [rulesRequest.data]);
  useEffect(() => setTab(initialTab), [initialTab]);

  const variables = asArray(templatesRequest.data?.variables);
  const notifications = asArray(notificationsRequest.data);
  const ready = useMemo(() => notifications.filter((item) => item.status === "ready"), [notifications]);
  const activeRules = rules.filter((rule) => Number(rule.is_active));
  const activeTemplates = templates.filter((template) => Number(template.is_active));
  const communicationCredits = creditsRequest.data?.balance?.available || {};
  const creditProducts = asArray(creditsRequest.data?.products);
  const categorizedRules = useMemo(() => communicationCategories.map((category) => ({
    ...category,
    items: rules.filter((rule) => categoryFor(rule) === category.key)
  })), [rules]);
  const categorizedTemplates = useMemo(() => communicationCategories.map((category) => ({
    ...category,
    items: templates.filter((template) => categoryFor(template) === category.key)
  })), [templates]);

  function updateTemplate(id, field, value) {
    setTemplates((items) => items.map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, [field]: value };
      dirtyTemplates.current.set(id, next);
      return next;
    }));
  }

  function updateRule(id, field, value) {
    setRules((items) => items.map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, [field]: value };
      dirtyRules.current.set(id, next);
      return next;
    }));
  }

  function updateRuleTiming(rule, field, value) {
    updateRule(rule.id, field === "direction" ? "timing_direction" : "timing_minutes", value);
  }

  async function saveTemplate(template) {
    setBusy(`template-${template.id}`);
    setFeedback("");
    try {
      await request(`/communication-templates/${template.id}`, { method: "PATCH", body: JSON.stringify(template) });
      setFeedback("Modelo salvo.");
      if (dirtyTemplates.current.get(template.id) === template) dirtyTemplates.current.delete(template.id);
      templatesRequest.refresh();
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy("");
    }
  }

  async function saveRule(rule) {
    const direction = rule.timing_direction ?? (Number(rule.offset_minutes) < 0 ? "before" : "after");
    const minutes = rule.timing_minutes ?? Math.abs(Number(rule.offset_minutes || 0));
    if (minutes === "" || !Number.isInteger(Number(minutes)) || Number(minutes) < 0) {
      setFeedback("Informe um intervalo inteiro de minutos maior ou igual a zero.");
      return;
    }
    const { timing_direction: _direction, timing_minutes: _minutes, ...payload } = rule;
    payload.offset_minutes = direction === "before" ? -Number(minutes) : Number(minutes);
    setBusy(`rule-${rule.id}`);
    setFeedback("");
    try {
      await request(`/automation-rules/${rule.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      setFeedback("Automação atualizada.");
      if (dirtyRules.current.get(rule.id) === rule) dirtyRules.current.delete(rule.id);
      rulesRequest.refresh();
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy("");
    }
  }

  async function processQueue() {
    setBusy("process");
    setFeedback("");
    try {
      const result = await request("/automations/process", { method: "POST", body: JSON.stringify({ limit: 100 }) });
      setFeedback(`${result.ready} mensagem(ns) processada(s). Confira o status de cada envio.`);
      notificationsRequest.refresh();
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy("");
    }
  }

  async function askAssistant() {
    const input = assistantInput.trim();
    if (!input) {
      setAssistantError("Descreva o que você precisa para o assistente preparar.");
      return;
    }
    setBusy("assistant");
    setAssistantError("");
    setAssistantOutput("");
    try {
      const result = await request("/ai-assistant", {
        method: "POST",
        body: JSON.stringify({ task: assistantTask, input: { context: input } })
      });
      setAssistantOutput(result.output || "O assistente não retornou um texto.");
    } catch (error) {
      setAssistantError(error.message);
    } finally {
      setBusy("");
    }
  }

  async function requestTopup(product) {
    setBusy(`topup-${product.key}`);
    setFeedback("");
    try {
      const result = await request("/communication-credits/purchase", {
        method: "POST",
        body: JSON.stringify({ product_key: product.key })
      });
      setFeedback(result.checkout?.message || "Solicitação de recarga criada.");
      creditsRequest.refresh();
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="stack communications-page">
      <CollapsibleIndicators screenId="communications">
        <div className="metric-grid">
          <Metric label="Prontas para envio" value={ready.length} />
          <Metric label="Automações ativas" value={`${activeRules.length}/${rules.length}`} />
          <Metric label="Modelos ativos" value={`${activeTemplates.length}/${templates.length}`} />
          <Metric label="Mensagens registradas" value={notifications.length} />
        </div>
      </CollapsibleIndicators>
      <section className="panel communications-intro">
        <div>
          <span className="section-eyebrow">Relacionamento com clientes</span>
          <h2><MessageCircle size={18} /> Comunicações</h2>
          <p>Organize mensagens operacionais: acompanhe a fila, configure lembretes e mantenha textos aprovados para o WhatsApp.</p>
        </div>
      </section>

      <div className="communications-navigation"><Tabs value={tab} onValueChange={setTab}>
        <Tabs.List className="communication-tabs" aria-label="Áreas de comunicação">
        <Tabs.Trigger value="service">
          <strong>Atendimento</strong>
          <span>Fila e histórico de mensagens</span>
        </Tabs.Trigger>
        <Tabs.Trigger value="automation">
          <strong>Automações</strong>
          <span>Regras de lembretes e retornos</span>
        </Tabs.Trigger>
        <Tabs.Trigger value="templates">
          <strong>Modelos</strong>
          <span>Textos reutilizáveis por contexto</span>
        </Tabs.Trigger>
        <Tabs.Trigger value="assistant">
          <strong>Assistente IA</strong>
          <span>Ajuda para redigir e resumir</span>
        </Tabs.Trigger>
        </Tabs.List>
      </Tabs></div>

      {feedback && <p className="form-message">{feedback}</p>}

      {tab === "service" && <section className="communication-tab-panel">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h2>Fila de atendimento</h2>
              <span>Prepare as mensagens e abra o WhatsApp para concluir cada contato.</span>
            </div>
            <Button disabled={busy === "process"} onClick={processQueue}>
              <Play size={16} /> {busy === "process" ? "Processando…" : "Processar fila"}
            </Button>
          </div>
        </section>

        <section className="panel communication-credits">
          <div className="panel-heading"><div><h2>Saldo de comunicação</h2><span>Franquia do plano e recargas são separadas por canal. O saldo mensal vale para a competência atual.</span></div></div>
          <div className="communication-credit-balance">
            <article><span>WhatsApp oficial</span><strong>{Number(communicationCredits.whatsapp || 0)}</strong><small>mensagens disponíveis</small></article>
            <article><span>E-mail</span><strong>{Number(communicationCredits.email || 0)}</strong><small>envios disponíveis</small></article>
            <article><span>Assistente IA</span><strong>{Number(communicationCredits.ai || 0)}</strong><small>tarefas disponíveis</small></article>
          </div>
          <div className="communication-topups">
            <div><h3>Recargas avulsas</h3><span>Solicite créditos extras; eles só entram após a confirmação do pagamento.</span></div>
            <div className="communication-topup-actions">
              {creditProducts.map((product) => <Button key={product.key} variant="secondary" disabled={busy === `topup-${product.key}`} onClick={() => requestTopup(product)}>{busy === `topup-${product.key}` ? "Solicitando…" : `${product.name} · ${(Number(product.price_cents || 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`}</Button>)}
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading"><div><h2>Fila e histórico</h2><span>Mensagens não são marcadas como enviadas sem integração oficial.</span></div></div>
          {/* GET /notifications já limita a 100 registros e ordena por criação
              desc, então a fila cabe em memória: DataView em modo cliente. */}
          <DataView
            rows={notifications}
            loading={!notificationsRequest.data}
            error={notificationsRequest.data?.error || ""}
            searchPlaceholder="Buscar por destino, mensagem ou status"
            filters={[
              {
                key: "status",
                label: "Status",
                type: "select",
                options: distinctOptions(notifications, (item) => item.status)
              }
            ]}
            columns={[
              {
                key: "status",
                label: "Status",
                render: (item) => <><StatusBadge status={item.status}>{({pending:"Agendada",processing:"Processando",ready:"Aguardando envio manual",sent:"Enviada",failed:"Falha",cancelled:"Cancelada"})[item.status] || item.status}</StatusBadge>{item.last_error && <small>{item.last_error}</small>}</>
              },
              { key: "destination", label: "Destino", render: (item) => item.destination || "—" },
              {key:"channel",label:"Canal"},
              {key:"professional_name",label:"Profissional"},
              { key: "message", label: "Mensagem" },
              {
                key: "scheduled_at",
                label: "Agendamento",
                value: (item) => String(item.scheduled_at || ""),
                render: (item) => formatDateTime(item.scheduled_at)
              },
              {
                key: "created_at",
                label: "Criado em",
                value: (item) => String(item.created_at || ""),
                render: (item) => formatDateTime(item.created_at)
              }
            ]}
            actions={(item) => (item.whatsapp_link
              ? <RowActions actions={[{ label: "Abrir WhatsApp", href: item.whatsapp_link, target: "_blank", rel: "noreferrer", primary: true }]} />
              : "—")}
            empty="Nenhuma comunicação registrada."
            emptyFiltered="Nenhuma comunicação corresponde à busca ou aos filtros."
          />
        </section>
      </section>}

      {tab === "automation" && <section className="communication-tab-panel">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h2>Configuração das automações</h2>
              <span>Defina quando cada mensagem entra na fila. Valores “antes” usam o horário do agendamento como referência.</span>
            </div>
            <StatusBadge tone={activeRules.length ? "ok" : "warn"}>{activeRules.length} de {rules.length} ativas</StatusBadge>
          </div>
          {categorizedRules.map((category) => category.items.length > 0 && (
            <CommunicationCategory category={category} key={category.key}>
              <div className="cards-grid communication-rule-grid">
                {category.items.map((rule) => (
                  <article className="detail-card communication-rule-card" key={rule.id}>
                    <header className="communication-rule-heading">
                      <div><strong>{rule.name}</strong><small>{rule.template_name || rule.template_key}</small></div>
                      <StatusBadge tone={Number(rule.is_active) ? "ok" : "neutral"}>{Number(rule.is_active) ? "Ativa" : "Inativa"}</StatusBadge>
                    </header>
                    <Input label="Nome" value={rule.name || ""} onChange={(value) => updateRule(rule.id, "name", value)} />
                    <div className="communication-rule-timing">
                      <Select label="Quando enviar" value={rule.timing_direction ?? (Number(rule.offset_minutes || 0) < 0 ? "before" : "after")} onChange={(value) => updateRuleTiming(rule, "direction", value)}>
                        <option value="before">Antes do atendimento</option>
                        <option value="after">Depois do evento</option>
                      </Select>
                      <Input label="Intervalo em minutos" type="number" min="0" value={rule.timing_minutes ?? Math.abs(Number(rule.offset_minutes || 0))} onChange={(value) => updateRuleTiming(rule, "minutes", value)} />
                    </div>
                    <Select label="Canal da automação" value={rule.channel} onChange={value=>updateRule(rule.id,"channel",value)}>
                      <option value="whatsapp">WhatsApp</option><option value="email">E-mail</option>
                    </Select>
                    <Select label="Modelo da automação" value={rule.template_key} onChange={value=>updateRule(rule.id,"template_key",value)}>
                      {templates.filter(t=>Number(t.is_active) || t.template_key===rule.template_key).map(t=><option key={t.template_key} value={t.template_key}>{t.name}{Number(t.is_active)?"":" (inativo)"}</option>)}
                    </Select>
                    <Checkbox label="Automação ativa" checked={Boolean(Number(rule.is_active))} onChange={(value) => updateRule(rule.id, "is_active", value ? 1 : 0)} />
                    <div className="communication-rule-footer"><small>{rule.run_count || 0} execução(ões) registrada(s)</small><Button variant="secondary" disabled={busy === `rule-${rule.id}`} onClick={() => saveRule(rule)}>
                      <Save size={15} /> Salvar automação
                    </Button></div>
                  </article>
                ))}
              </div>
            </CommunicationCategory>
          ))}
        </section>
      </section>}

      {tab === "templates" && <section className="communication-tab-panel">
        <section className="panel">
          <div className="panel-heading"><div><h2>Modelos de mensagem</h2><span>Variáveis: {variables.map((item) => `{{${item}}}`).join(", ")}</span></div></div>
          {categorizedTemplates.map((category) => category.items.length > 0 && (
            <CommunicationCategory category={category} key={category.key}>
              <div className="cards-grid">
                {category.items.map((template) => (
                  <article className="detail-card" key={template.id}>
                    <Input label="Nome" value={template.name || ""} onChange={(value) => updateTemplate(template.id, "name", value)} />
                    <Select label="Canal padrão" value={template.channel} onChange={value=>updateTemplate(template.id,"channel",value)}>
                      <option value="whatsapp">WhatsApp</option><option value="email">E-mail</option>
                    </Select>
                    <Input label="Assunto do e-mail" value={template.subject || ""} onChange={value=>updateTemplate(template.id,"subject",value)}/>
                    <Textarea label="Mensagem" rows={7} value={template.body || ""} onChange={(value) => updateTemplate(template.id, "body", value)} />
                    <Checkbox label="Modelo ativo" checked={Boolean(Number(template.is_active))} onChange={(value) => updateTemplate(template.id, "is_active", value ? 1 : 0)} />
                    <Button variant="secondary" disabled={busy === `template-${template.id}`} onClick={() => saveTemplate(template)}>
                      <Save size={15} /> Salvar modelo
                    </Button>
                  </article>
                ))}
              </div>
            </CommunicationCategory>
          ))}
        </section>
      </section>}

      {tab === "assistant" && <section className="communication-tab-panel">
        <section className="panel assistant-panel">
          <div className="panel-heading">
            <div>
              <h2><Sparkles size={18} /> Assistente virtual</h2>
              <span>Use para preparar mensagens e resumir informações. Revise o resultado antes de enviar.</span>
            </div>
            <StatusBadge tone={aiStatusRequest.data?.enabled ? "ok" : "warn"}>
              {aiStatusRequest.data?.enabled ? `Conectado · ${aiStatusRequest.data.provider || "IA"}` : "Aguardando configuração"}
            </StatusBadge>
          </div>
          <div className="assistant-workspace">
            <div className="assistant-form">
              <Select label="O que você quer fazer?" value={assistantTask} onChange={setAssistantTask}>
                <option value="draft_message">Redigir mensagem para cliente</option>
                <option value="summarize_client">Resumir informações do cliente</option>
                <option value="suggest_reply">Sugerir resposta a uma mensagem</option>
              </Select>
              <Textarea
                label="Contexto"
                rows={8}
                value={assistantInput}
                onChange={setAssistantInput}
              />
              <small>Não informe senhas, documentos ou dados sensíveis além do necessário para a tarefa.</small>
              <Button disabled={busy === "assistant" || !aiStatusRequest.data?.enabled} onClick={askAssistant}>
                <Sparkles size={16} /> {busy === "assistant" ? "Preparando…" : "Gerar sugestão"}
              </Button>
              {assistantError && <p className="form-error">{assistantError}</p>}
              {!aiStatusRequest.data?.enabled && <p className="field-optional">O administrador precisa configurar uma chave OpenAI ou Gemini no ambiente seguro do servidor.</p>}
            </div>
            <div className="assistant-result" aria-live="polite">
              <span className="catalog-link-label">Sugestão do assistente</span>
              {assistantOutput ? <p>{assistantOutput}</p> : <p className="field-optional">A resposta aparecerá aqui. Ela não é enviada automaticamente.</p>}
            </div>
          </div>
        </section>
      </section>}
    </div>
  );
}
