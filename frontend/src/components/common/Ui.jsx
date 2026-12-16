import React from "react";
import * as AccordionPrimitive from "@radix-ui/react-accordion";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import * as SelectPrimitive from "@radix-ui/react-select";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { ArrowUpDown, BadgeCheck, Banknote, Check, ChevronDown, CircleDollarSign, Clock3, CreditCard, FileChartColumn, ListFilter, Receipt, Tag } from "lucide-react";
import { API_ORIGIN, apiFetch } from "../../lib/api";
import { smartSearchMatches } from "../../lib/smartSearch";
import { discountFromPercent } from "../../lib/operationTotals";
import "./financial-summary.css";

/**
 * `<img>` que sabe buscar arquivo protegido: caminho `/api/private-files/…` vai
 * pelo `apiFetch` (com token) e vira object URL; qualquer outro caminho é usado
 * direto. Renderiza `null` enquanto não há URL.
 * @param {{ src?: string, alt?: string } & React.ImgHTMLAttributes<HTMLImageElement>} props
 */
export function SecureImage({ src, alt, ...props }) {
  const [url, setUrl] = React.useState("");
  React.useEffect(() => {
    let active = true;
    let objectUrl = "";
    if (!src) { setUrl(""); return undefined; }
    if (!String(src).startsWith("/api/private-files/")) {
      setUrl(String(src).startsWith("http") ? src : `${API_ORIGIN}${src}`);
      return undefined;
    }
    apiFetch(String(src).replace(/^\/api/, ""))
      .then((response) => (response.ok ? response.blob() : Promise.reject()))
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob);
        if (active) setUrl(objectUrl);
      })
      .catch(() => active && setUrl(""));
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);
  return url ? <img src={url} alt={alt} {...props} /> : null;
}

/**
 * @param {{ label: React.ReactNode, value: React.ReactNode }} props
 */
export function Metric({ label, value }) {
  return (
    <article className="metric-card">
      <ListFilter size={20} />
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Resumo financeiro da operação (agendamento e venda).
//
// Só EXIBE o que recebe em `summary` (o cálculo é de lib/operationTotals.js ou
// do backend). A equação segue a conta de verdade:
//   Bruto − Descontos ± Ajustes = Líquido;  Líquido − Pago = Restante;  Saldo final.
// Props novas são opcionais: sem elas (vendas, telas antigas) o resumo continua
// somente leitura e o card "Ajustes" não aparece.
// ---------------------------------------------------------------------------

const FINANCIAL_STATUS_LABELS = {
  pending: "Pendente", pendente: "Pendente",
  nao_pago: "Não pago",
  partial: "Parcial", parcial: "Parcial",
  paid: "Pago", pago: "Pago",
  liquidado: "Quitado",
  overpaid: "Excedente", excedente: "Excedente",
  canceled: "Cancelado", cancelado: "Cancelado"
};
const FINANCIAL_STATUS_TONE = {
  paid: "ok", pago: "ok", liquidado: "ok",
  overpaid: "warn", excedente: "warn",
  canceled: "danger", cancelado: "danger"
};

const formatMoney = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Primeiro valor presente (não nulo nem vazio) entre os nomes aceitos. */
function pickSummaryValue(summary, keys) {
  for (const key of keys) {
    const value = summary[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

/**
 * Texto digitado → centavos; "" vale 0; `null` quando não é número.
 * Mais de duas casas devolve `NaN`: o backend recusa, e arredondar em
 * silêncio gravaria um valor diferente do que a pessoa vê no campo.
 */
function parseMoneyInput(text) {
  const raw = String(text ?? "").trim().replace(",", ".");
  if (!raw) return 0;
  const number = Number(raw);
  if (!Number.isFinite(number)) return null;
  const cents = number * 100;
  return Math.abs(cents - Math.round(cents)) > 1e-6 ? Number.NaN : Math.round(cents);
}

const moneyInputText = (value) => (Number(value || 0) > 0 ? (Math.round(Number(value) * 100) / 100).toFixed(2) : "");

/**
 * Card da equação. Componente de topo (e não função criada no render) para o
 * campo de desconto não ser remontado — e perder o foco — a cada tecla.
 * @param {{ icon: React.ElementType, label: React.ReactNode, value: React.ReactNode, operator?: string, variant?: string, children?: React.ReactNode }} props
 */
function FinancialFlowCard({ icon: Icon, label, value, operator, variant = "", children }) {
  return (
    <article className={`financial-flow__card${variant ? ` ${variant}` : ""}`}>
      <span className="financial-flow__label">
        {operator && (
          <span className="financial-flow__operator" aria-hidden="true">{operator}</span>
        )}
        <Icon size={18} aria-hidden="true" />
        {label}
      </span>
      <strong className="financial-flow__value">{value}</strong>
      {children}
    </article>
  );
}

/**
 * Campo monetário do desconto manual, com atalho em % e validação de teto.
 * Mantém o texto digitado localmente ("10," ou "10.5" não podem virar número
 * a cada tecla) e só reescreve o campo quando o valor muda por fora.
 * @param {{ value: number, percentBase: number, max?: number, onChange: (value: number) => void }} props
 */
function FinancialDiscountField({ value, percentBase, max, onChange }) {
  const errorId = React.useId();
  const [text, setText] = React.useState(() => moneyInputText(value));
  const [percent, setPercent] = React.useState("");
  const lastSentCents = React.useRef(Math.round(Number(value || 0) * 100));

  const maxCents = Number.isFinite(Number(max)) && max !== null && max !== undefined ? Math.max(0, Math.round(Number(max) * 100)) : null;

  React.useEffect(() => {
    const cents = Math.round(Number(value || 0) * 100);
    // Eco do que foi enviado — inclusive já limitado ao teto pelo cálculo
    // (lib/operationTotals devolve o manual efetivo): não reescreve o campo,
    // senão o valor digitado acima do teto sumiria junto com o aviso.
    const echo = cents === lastSentCents.current || (maxCents !== null && lastSentCents.current > maxCents && cents === maxCents);
    if (echo) return;
    lastSentCents.current = cents;
    setText(moneyInputText(value));
    setPercent("");
  }, [value, maxCents]);

  const send = (cents) => {
    lastSentCents.current = cents;
    onChange(cents / 100);
  };
  const handleValue = (nextText) => {
    setText(nextText);
    setPercent("");
    const cents = parseMoneyInput(nextText);
    if (cents !== null && Number.isFinite(cents) && cents >= 0) send(cents);
  };
  const handlePercent = (nextPercent) => {
    setPercent(nextPercent);
    const cents = Math.round(discountFromPercent(percentBase, nextPercent) * 100);
    setText(moneyInputText(cents / 100));
    send(cents);
  };

  const cents = parseMoneyInput(text);
  const error = cents === null
    ? "Informe um valor válido."
    : Number.isNaN(cents)
      ? "Use no máximo duas casas decimais."
      : cents < 0
        ? "O desconto não pode ser negativo."
        : maxCents !== null && cents > maxCents
          ? `O desconto não pode ser maior que ${formatMoney(maxCents / 100)}.`
          : "";

  return (
    <div className="financial-discount-field">
      <div className="financial-discount-field__inputs">
        <Input
          label="Desconto (R$)"
          type="number"
          inputMode="decimal"
          min="0"
          step="0.01"
          placeholder="0,00"
          value={text}
          onChange={handleValue}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? errorId : undefined}
          fieldClassName="financial-discount-field__money"
        />
        <Input
          label="Atalho %"
          type="number"
          inputMode="decimal"
          min="0"
          max="100"
          step="0.01"
          placeholder="%"
          value={percent}
          onChange={handlePercent}
          title="Converte o percentual em reais sobre o valor bruto menos o cupom"
          fieldClassName="financial-discount-field__percent"
        />
      </div>
      {error && (
        <small id={errorId} className="financial-discount-field__error" role="alert">{error}</small>
      )}
    </div>
  );
}

/**
 * @typedef {object} FinancialSummaryProps
 * @property {Record<string, any>} [summary] Totais já calculados. Aceita os nomes
 *   de `calculateOperationTotals` e os alternativos legados (`gross_total`,
 *   `discount_value`…). Opcionais: `adjustmentTotal` (assinado; mostra o card
 *   "Ajustes"), `couponDiscount` e `manualDiscount` (detalhamento do desconto).
 * @property {boolean} [discountEditable] Transforma o card "Descontos" em campo.
 * @property {(value: number) => void} [onDiscountChange] Recebe o desconto MANUAL em reais.
 * @property {string} [discountReason]
 * @property {(text: string) => void} [onDiscountReasonChange] Mostra o campo de motivo.
 * @property {number} [discountMax] Teto do desconto manual (padrão: bruto − cupom).
 */

/** @param {FinancialSummaryProps} props */
export function FinancialSummary({ summary = {}, discountEditable = false, onDiscountChange, discountReason, onDiscountReasonChange, discountMax }) {
  const gross = Number(summary.grossTotal ?? summary.gross_total ?? summary.total_bruto ?? 0);
  const discount = Number(summary.discountTotal ?? summary.discount_value ?? summary.discount ?? 0);
  const net = Number(summary.netTotal ?? summary.net_total ?? summary.total_liquido ?? 0);
  const deposit = Number(summary.depositPaid ?? summary.deposit_value ?? summary.sinal ?? 0);
  const otherPayments = Number(summary.otherPayments ?? summary.other_payments ?? 0);
  const totalPaid = Number(summary.totalPaid ?? summary.total_paid ?? 0);
  const outstanding = Number(summary.outstandingBalance ?? summary.outstanding_balance ?? 0);
  const overpayment = Number(summary.overpaymentAmount ?? summary.overpayment_amount ?? 0);
  const status = String(summary.paymentStatus ?? summary.status ?? "pendente").toLowerCase();
  const couponCode = summary.couponCode ?? summary.coupon_code;
  const couponPercent = Number(summary.couponPercent ?? summary.coupon_percent ?? 0);

  const adjustmentRaw = pickSummaryValue(summary, ["adjustmentTotal", "adjustment_total"]);
  const showAdjustments = adjustmentRaw !== undefined;
  const adjustment = Number(adjustmentRaw || 0);
  const couponRaw = pickSummaryValue(summary, ["couponDiscount", "coupon_discount"]);
  const manualRaw = pickSummaryValue(summary, ["manualDiscount", "manual_discount", "manual_discount_value"]);
  const couponDiscount = Math.max(0, Number(couponRaw ?? 0));
  const manualDiscount = manualRaw !== undefined ? Math.max(0, Number(manualRaw)) : Math.max(0, Math.round((discount - couponDiscount) * 100) / 100);
  // Sem o detalhamento, o cupom é o desconto inteiro (comportamento antigo).
  const couponShown = couponRaw !== undefined ? couponDiscount : discount;
  const editable = Boolean(discountEditable && onDiscountChange);
  const percentBase = Math.max(0, Math.round((gross - couponDiscount) * 100) / 100);
  const maxDiscount = discountMax ?? percentBase;

  const tone = FINANCIAL_STATUS_TONE[status] || "info";
  const adjustmentLabel = adjustment > 0 ? `+ ${formatMoney(adjustment)}` : adjustment < 0 ? `− ${formatMoney(Math.abs(adjustment))}` : formatMoney(0);
  const breakdown = [
    couponDiscount > 0 && { key: "coupon", label: couponCode ? `Cupom ${couponCode}` : "Cupom/promoção", value: couponDiscount },
    !editable && manualRaw !== undefined && manualDiscount > 0 && { key: "manual", label: "Desconto manual", value: manualDiscount }
  ].filter(Boolean);

  return (
    <section className="soft-card financial-summary" aria-label="Resumo financeiro">
      <div className="financial-summary-header"><strong><FileChartColumn size={22} aria-hidden="true" />Resumo financeiro</strong><span className={`status-badge tone-${tone}`}>{FINANCIAL_STATUS_LABELS[status] || status}</span></div>
      <div className="financial-flow" role="group" aria-label={`Composição do valor: bruto menos descontos${showAdjustments ? ", mais ou menos ajustes" : ""}, igual ao líquido; líquido menos o pago, igual ao restante`}>
        <FinancialFlowCard icon={Receipt} label="Valor bruto" value={formatMoney(gross)} />
        <FinancialFlowCard icon={Tag} operator="−" label="Descontos" value={`− ${formatMoney(discount)}`} variant={`is-discount${editable ? " is-editable" : ""}`}>
          {editable && (
            <FinancialDiscountField value={manualDiscount} percentBase={percentBase} max={maxDiscount} onChange={onDiscountChange} />
          )}
          {breakdown.length > 0 && (
            <ul className="financial-flow__breakdown" aria-label="Detalhamento do desconto">
              {breakdown.map((item) => (
                <li key={item.key}><span>{item.label}</span><span>− {formatMoney(item.value)}</span></li>))}
            </ul>
          )}
          {/* Somente leitura: o motivo gravado continua visível para quem confere. */}
          {!editable && manualDiscount > 0 && String(discountReason ?? "").trim() && (
            <small className="financial-flow__reason">Motivo: {String(discountReason).trim()}</small>
          )}
        </FinancialFlowCard>
        {showAdjustments && (
          <FinancialFlowCard icon={ArrowUpDown} operator="±" label="Ajustes" value={adjustmentLabel} variant={adjustment > 0 ? "is-increase" : adjustment < 0 ? "is-discount" : ""} />
        )}
        <FinancialFlowCard icon={CreditCard} operator="=" label="Valor líquido" value={formatMoney(net)} variant="is-featured" />
        <FinancialFlowCard icon={CircleDollarSign} operator="−" label="Total pago" value={formatMoney(totalPaid)} variant="is-paid" />
        <FinancialFlowCard icon={Clock3} operator="=" label="Valor restante" value={formatMoney(outstanding)} variant="is-featured" />
      </div>
      {editable && onDiscountReasonChange && (
        <Input
          label="Motivo do desconto (opcional)"
          value={discountReason ?? ""}
          onChange={onDiscountReasonChange}
          maxLength={500}
          placeholder="Ex.: cliente recorrente, cortesia da casa"
          fieldClassName="financial-discount-reason"
        />
      )}
      <div className="financial-balance">
        <div><Banknote size={19} aria-hidden="true" /><span>Sinal pago</span><strong>{formatMoney(deposit)}</strong></div>
        <div><CreditCard size={19} aria-hidden="true" /><span>Outros pagamentos</span><strong>{formatMoney(otherPayments)}</strong></div>
        <div className={`financial-balance__final${overpayment > 0 ? " is-overpaid" : ""}`}><CircleDollarSign size={19} aria-hidden="true" /><span>{overpayment > 0 ? "Excedente" : "Saldo final"}</span><strong>{formatMoney(overpayment > 0 ? overpayment : outstanding)}</strong>{overpayment > 0 && <small>Pago acima do líquido</small>}</div>
        {couponCode && (
          <div><Tag size={19} aria-hidden="true" /><span>Cupom aplicado</span><strong>{couponCode} <BadgeCheck size={17} aria-label="válido" /></strong><small>− {formatMoney(couponShown)}{couponPercent > 0 ? ` (${couponPercent}%)` : ""}</small></div>
        )}
      </div>
      <Accordion className="financial-composition">
        <Accordion.Item value="composition">
          <Accordion.Header><Accordion.Trigger>Ver composição do valor bruto</Accordion.Trigger></Accordion.Header>
          <Accordion.Content><div className="financial-composition-values"><span>Serviços <strong>{formatMoney(summary.serviceSubtotal ?? summary.service_value)}</strong></span><span>Produtos <strong>{formatMoney(summary.productSubtotal ?? summary.product_value)}</strong></span></div></Accordion.Content>
        </Accordion.Item>
      </Accordion>
      {couponCode && (
        <div className="coupon-success"><BadgeCheck size={24} aria-hidden="true" /><div><strong>Cupom aplicado com sucesso.</strong><span>Desconto de {formatMoney(couponShown)}{couponPercent > 0 ? ` (${couponPercent}%)` : ""} aplicado sobre o valor elegível.</span></div></div>
      )}
    </section>
  );
}

/**
 * @typedef {Omit<React.ComponentPropsWithoutRef<"input">, "onChange" | "value" | "type"> & {
 *   label?: React.ReactNode,
 *   value?: string | number,
 *   onChange?: (value: string) => void,
 *   type?: React.HTMLInputTypeAttribute,
 *   fieldClassName?: string
 * }} InputProps
 */
// Campo controlado: `onChange` recebe o VALOR já extraído, não o evento.
export const Input = React.forwardRef(
  /** @param {InputProps} props @param {React.ForwardedRef<HTMLInputElement>} ref */
  function Input({ label, value, onChange, type = "text", fieldClassName = "", className = "", ...inputProps }, ref) {
  return (
    <label className={`ui-input-field${fieldClassName ? ` ${fieldClassName}` : ""}`}>
      {label && <span className="ui-input-label">{label}</span>}
      <input
        {...inputProps}
        ref={ref}
        type={type}
        className={`ui-input${className ? ` ${className}` : ""}`}
        value={value ?? ""}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
      />
    </label>
  );
  }
);

/** @typedef {{ label?: React.ReactNode, value?: string | number, onChange: (value: string) => void, children?: React.ReactNode, required?: boolean, className?: string, triggerClassName?: string, id?: string, ariaLabel?: string, portalContainer?: HTMLElement | null }} SelectProps */
const EMPTY_SELECT_VALUE = "__aura_empty_select_value__";

function optionText(children) {
  return React.Children.toArray(children).map((child) =>
    React.isValidElement(child) ? optionText(child.props.children) : String(child),
  ).join(" ");
}

function countOptions(children) {
  let count = 0;
  for (const child of React.Children.toArray(children)) {
    if (!React.isValidElement(child)) continue;
    if (child.type === "optgroup") count += countOptions(child.props.children);
    else if (child.type === "option" && (child.props.value ?? child.props.children)) count++;
  }
  return count;
}

function selectItems(children, query, selected, results) {
  return React.Children.toArray(children).flatMap((child) => {
    if (!React.isValidElement(child)) return [];
    if (child.type === "optgroup") {
      const group = selectItems(child.props.children, query, selected, results);
      return group.length ? (
        <SelectPrimitive.Group key={child.key ?? child.props.label}>
          <SelectPrimitive.Label className="ui-select-group-label">{child.props.label}</SelectPrimitive.Label>
          {group}
        </SelectPrimitive.Group>
      ) : [];
    }
    if (child.type !== "option") return [];
    const optionValue = child.props.value ?? child.props.children;
    const normalizedValue = String(optionValue ?? "") || EMPTY_SELECT_VALUE;
    const visible = !query || smartSearchMatches(optionText(child.props.children), query);
    if (!visible && normalizedValue !== selected) return [];
    if (visible) results.count++;
    return (
      <SelectPrimitive.Item key={child.key ?? normalizedValue} className="ui-select-item" value={normalizedValue}
        hidden={!visible} aria-hidden={!visible ? true : undefined} disabled={child.props.disabled || !visible}>
        <SelectPrimitive.ItemText>{child.props.children}</SelectPrimitive.ItemText>
        <SelectPrimitive.ItemIndicator className="ui-select-item-indicator"><Check size={15} /></SelectPrimitive.ItemIndicator>
      </SelectPrimitive.Item>
    );
  });
}

/** @param {SelectProps} props */
export function Select({ label, value, onChange, children, required, className = "", triggerClassName = "", id, ariaLabel,
  portalContainer,
}) {
  const [query, setQuery] = React.useState("");
  const searchable = countOptions(children) > 10;
  const normalizedValue = String(value ?? "") || EMPTY_SELECT_VALUE;
  const results = { count: 0 };
  const items = selectItems(children, query, normalizedValue, results);
  const content = (
    <SelectPrimitive.Root value={normalizedValue} onValueChange={(nextValue) => onChange(nextValue === EMPTY_SELECT_VALUE ? "" : nextValue)}
      onOpenChange={(open) => { if (!open) setQuery(""); }} required={required}>
      <SelectPrimitive.Trigger id={id} className={`ui-select-trigger${triggerClassName ? ` ${triggerClassName}` : ""}`} aria-label={ariaLabel || (typeof label === "string" ? label : undefined)}>
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon className="ui-select-icon"><ChevronDown size={17} /></SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal container={portalContainer}>
        <SelectPrimitive.Content onCloseAutoFocus={event=>{
            const search=portalContainer?.querySelector(".smart-combobox-mobile-search input");
            if(search instanceof HTMLInputElement){event.preventDefault();search.focus({preventScroll:true});}
          }} className={`ui-select-content${searchable ? " is-searchable" : ""}`} position="popper" sideOffset={6}>
          {searchable && <div className="ui-select-search">
            <input type="search" aria-label={`Buscar ${String(ariaLabel || (typeof label === "string" ? label : "opções")).toLowerCase()}`}
              placeholder="Buscar opções" value={query} onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" || event.key === "ArrowDown" || event.key === "ArrowUp") return;
                if (event.key === "Enter") event.preventDefault();
                event.stopPropagation();
              }} />
          </div>}
          <SelectPrimitive.Viewport className="ui-select-viewport">{items}</SelectPrimitive.Viewport>
          {query && results.count === 0 && <p className="ui-select-no-results" role="status">Nenhuma opção encontrada.</p>}
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
  return (
    <label className={`ui-select-field${className ? ` ${className}` : ""}`}>
      {label && <span className="ui-select-label">{label}</span>}
      {content}
    </label>
  );
}

// ATENÇÃO: esta lista de formas de pagamento é FIXA e precisa continuar
// coerente com os valores aceitos pelo backend (backend/src/services/payments.js).
// Opção que não existe lá é aceita na tela e recusada no salvamento.
/**
 * @param {Omit<React.ComponentProps<typeof Select>, "children">} props
 */
export function PaymentSelect(props) {
  return (
    <Select {...props}>
      <option>Pix</option>
      <option>dinheiro</option>
      <option>cartão de crédito</option>
      <option>cartão de débito</option>
      <option>transferência bancária</option>
      <option>outra</option>
    </Select>
  );
}

// A lista padrão é a do STATUS de AGENDAMENTO. Outras entidades (venda, ordem,
// assinatura) têm status próprios — passe `options` em vez de aceitar o padrão,
// senão a tela oferece um status que aquela entidade não conhece.
// Rótulos dos status de agendamento. O <option> mostrava o código cru
// ("em_atendimento", "nao_compareceu"); o valor enviado continua o código.
const STATUS_SELECT_LABELS = {
  pendente: "Pendente",
  confirmado: "Confirmado",
  chegou: "Chegou",
  em_atendimento: "Em atendimento",
  recusado: "Recusado",
  atendido: "Atendido",
  cancelado: "Cancelado",
  remarcado: "Remarcado",
  nao_compareceu: "Não compareceu"
};

/**
 * @param {{ value?: string, onChange: (value: string) => void, options?: Array<string | { value: string, label: string }> }} props
 */
export function StatusSelect({ value, onChange, options = ["pendente", "confirmado", "recusado", "atendido", "cancelado", "remarcado"] }) {
  return (
    <Select label="Status" value={value} onChange={onChange}>
      {options.map((option) => {
        const code = typeof option === "string" ? option : option.value;
        const label = typeof option === "string" ? STATUS_SELECT_LABELS[option] || option.replace(/_/g, " ") : option.label;
        return (
          <option key={code} value={code}>{label}</option>
        );
      })}
    </Select>
  );
}

/**
 * @template {{ id: string | number }} T
 * @param {object} props
 * @param {React.ReactNode} props.title
 * @param {T[]} props.items
 * @param {string | number} props.value `id` selecionado (comparado como string).
 * @param {(id: T["id"]) => void} props.onSelect
 * @param {(item: T) => React.ReactNode} props.render
 */
export function BookingChoiceGrid({ title, items, value, onSelect, render }) {
  const safeItems = Array.isArray(items) ? items : [];
  return (
    <section className="booking-panel">
      <h2>{title}</h2>
      <div className="booking-choice-grid">
        {safeItems.map((item) => (
          <button key={item.id} className={String(value) === String(item.id) ? "active" : ""} onClick={() => onSelect(item.id)}>
            {render(item)}
          </button>
        ))}
      </div>
    </section>
  );
}

// Botão padrão do sistema. variant: primary | secondary | ghost | danger.
// Reaproveita as classes já estilizadas para não fragmentar o CSS.
const BUTTON_VARIANT = {
  primary: "primary-button",
  secondary: "secondary-button",
  ghost: "ghost-button",
  danger: "danger-button",
};
/** @typedef {Omit<React.ComponentPropsWithoutRef<"button">, "type"> & { variant?: "primary" | "secondary" | "ghost" | "danger", type?: "button" | "submit" | "reset" }} ButtonProps */
export const Button = React.forwardRef(
  /** @param {ButtonProps} props @param {React.ForwardedRef<HTMLButtonElement>} ref */
  function Button({ variant = "primary", type = "button", className = "", children, ...props }, ref) {
  const base = BUTTON_VARIANT[variant] || BUTTON_VARIANT.primary;
  return (
    <button {...props} ref={ref} type={type} className={`${base}${className ? ` ${className}` : ""}`}>
      {children}
    </button>
  );
  }
);

// Etiqueta de status colorida (Disponível=verde, Aviso=amarelo, Sem estoque=vermelho…).
// Mapeia o texto do status para um tom da paleta; aceita `tone` explícito.
const STATUS_TONE = {
  disponivel: "ok", ativo: "ok", ativa: "ok", pago: "ok", paga: "ok", concluida: "ok",
  concluido: "ok", confirmado: "ok", atendido: "ok", aprovado: "ok",
  "baixo estoque": "warn", pendente: "warn", awaiting_deposit_proof: "warn", awaiting_whatsapp_confirmation: "warn", "aguardando retorno": "warn", aguardando: "warn",
  remarcado: "warn", planejado: "warn", novo: "info",
  esgotado: "danger", "sem estoque": "danger", cancelado: "danger", cancelada: "danger",
  suspenso: "danger", suspensa: "danger", recusado: "danger", critico: "danger", inativo: "danger",
};
/**
 * @param {object} props
 * @param {string} [props.status] Texto do status; também escolhe a cor pelo mapa.
 * @param {"ok" | "warn" | "info" | "danger" | "neutral"} [props.tone] Cor explícita,
 *   quando o texto não está no mapa. Status desconhecido cai em "neutral".
 * @param {React.ReactNode} [props.children] Rótulo alternativo ao `status`.
 * @param {string} [props.className]
 */
export function StatusBadge({ status, tone, children, className = "" }) {
  const label = children ?? ({ awaiting_deposit_proof: "Aguardando sinal", awaiting_whatsapp_confirmation: "Aguardando confirmação pelo WhatsApp" }[status] || status) ?? "";
  const key = String(status ?? label).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  const resolved = tone || STATUS_TONE[key] || "neutral";
  return <span className={`status-badge tone-${resolved}${className ? ` ${className}` : ""}`}>{label}</span>;
}

/** @typedef {Omit<React.ComponentPropsWithoutRef<"textarea">, "onChange" | "value"> & { label?: React.ReactNode, value?: string | number, onChange?: (value: string) => void, hint?: React.ReactNode, fieldClassName?: string }} TextareaProps */
export const Textarea = React.forwardRef(
  /** @param {TextareaProps} props @param {React.ForwardedRef<HTMLTextAreaElement>} ref */
  function Textarea({ label, value, onChange, rows = 3, hint, fieldClassName = "", className = "", ...textareaProps }, ref) {
  return (
    <label className={`ui-textarea-field${fieldClassName ? ` ${fieldClassName}` : ""}`}>
      {label && <span className="ui-textarea-label">{label}</span>}
      <textarea
        {...textareaProps}
        ref={ref}
        rows={rows}
        className={`ui-textarea${className ? ` ${className}` : ""}`}
        value={value ?? ""}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
      />
      {hint && <small className="field-hint">{hint}</small>}
    </label>
  );
  }
);

/** @param {{ label: React.ReactNode, checked: boolean, onChange: (checked: boolean) => void, disabled?: boolean, className?: string }} props */
export function Checkbox({ label, checked, onChange, disabled = false, className = "" }) {
  return (
    <label className={`checkbox-field${className ? ` ${className}` : ""}`}>
      <CheckboxPrimitive.Root className="ui-checkbox" checked={checked} disabled={disabled} onCheckedChange={(nextChecked) => onChange(Boolean(nextChecked))}>
        <CheckboxPrimitive.Indicator><Check size={14} /></CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      <span>{label}</span>
    </label>
  );
}

/**
 * Abas acessíveis baseadas em Radix. Use a composição `Tabs.List`,
 * `Tabs.Trigger` e `Tabs.Content`; `onChange` é um alias de `onValueChange`
 * para manter a convenção dos campos controlados da aplicação.
 */
/** @param {{ value?: string, defaultValue?: string, onValueChange?: (value: string) => void, onChange?: (value: string) => void, className?: string, children?: React.ReactNode, [key: string]: any }} props */
export function Tabs({ value, defaultValue, onValueChange, onChange, className = "", children, ...props }) {
  const handleValueChange = (nextValue) => {
    onValueChange?.(nextValue);
    onChange?.(nextValue);
  };
  return (
    <TabsPrimitive.Root {...props} value={value} defaultValue={defaultValue} onValueChange={handleValueChange} className={`ui-tabs${className ? ` ${className}` : ""}`}>
      {children}
    </TabsPrimitive.Root>
  );
}

/** @param {{ className?: string, children?: React.ReactNode, "aria-label"?: string, [key: string]: any }} props */
Tabs.List = function TabsList({ className = "", children, "aria-label": ariaLabel = "Abas", ...props }) {
  return (
    <TabsPrimitive.List {...props} aria-label={ariaLabel} className={`ui-tabs-list${className ? ` ${className}` : ""}`}>{children}</TabsPrimitive.List>
  );
};
/** @param {{ value: string, className?: string, children?: React.ReactNode, [key: string]: any }} props */
Tabs.Trigger = function TabsTrigger({ className = "", children, ...props }) {
  return (
    <TabsPrimitive.Trigger {...props} className={`ui-tabs-trigger${className ? ` ${className}` : ""}`}>{children}</TabsPrimitive.Trigger>
  );
};
/** @param {{ value: string, className?: string, children?: React.ReactNode, [key: string]: any }} props */
Tabs.Content = function TabsContent({ className = "", children, ...props }) {
  return (
    <TabsPrimitive.Content {...props} className={`ui-tabs-content${className ? ` ${className}` : ""}`}>{children}</TabsPrimitive.Content>
  );
};

/**
 * Área expansível acessível. `type="single"` permite `collapsible`; em
 * `multiple`, `value` e `defaultValue` são arrays conforme o contrato Radix.
 */
/** @param {{ type?: "single" | "multiple", value?: string | string[], defaultValue?: string | string[], onValueChange?: (value: string | string[]) => void, collapsible?: boolean, className?: string, children?: React.ReactNode, [key: string]: any }} props */
export function Accordion({ type = "single", value, defaultValue, onValueChange, collapsible = true, className = "", children, ...props }) {
  const rootClassName = `ui-accordion${className ? ` ${className}` : ""}`;
  if (type === "multiple") {
    return (
      <AccordionPrimitive.Root
        {...props}
        type="multiple"
        value={Array.isArray(value) ? value : undefined}
        defaultValue={Array.isArray(defaultValue) ? defaultValue : undefined}
        onValueChange={(nextValue) => onValueChange?.(nextValue)}
        className={rootClassName}
      >
        {children}
      </AccordionPrimitive.Root>
    );
  }
  return (
    <AccordionPrimitive.Root
      {...props}
      type="single"
      value={typeof value === "string" ? value : undefined}
      defaultValue={typeof defaultValue === "string" ? defaultValue : undefined}
      onValueChange={(nextValue) => onValueChange?.(nextValue)}
      collapsible={collapsible}
      className={rootClassName}
    >
      {children}
    </AccordionPrimitive.Root>
  );
}

/** @param {{ value: string, className?: string, children?: React.ReactNode, [key: string]: any }} props */
Accordion.Item = function AccordionItem({ className = "", children, ...props }) {
  return (
    <AccordionPrimitive.Item {...props} className={`ui-accordion-item${className ? ` ${className}` : ""}`}>{children}</AccordionPrimitive.Item>
  );
};
/** @param {{ className?: string, children?: React.ReactNode, [key: string]: any }} props */
Accordion.Header = function AccordionHeader({ className = "", children, ...props }) {
  return (
    <AccordionPrimitive.Header {...props} className={`ui-accordion-header${className ? ` ${className}` : ""}`}>{children}</AccordionPrimitive.Header>
  );
};
/** @param {{ className?: string, children?: React.ReactNode, [key: string]: any }} props */
Accordion.Trigger = function AccordionTrigger({ className = "", children, ...props }) {
  return (
    <AccordionPrimitive.Trigger {...props} className={`ui-accordion-trigger${className ? ` ${className}` : ""}`}>{children}<ChevronDown className="ui-accordion-chevron" size={18} aria-hidden="true" /></AccordionPrimitive.Trigger>
  );
};
/** @param {{ className?: string, children?: React.ReactNode, [key: string]: any }} props */
Accordion.Content = function AccordionContent({ className = "", children, ...props }) {
  return (
    <AccordionPrimitive.Content {...props} className={`ui-accordion-content${className ? ` ${className}` : ""}`}><div className="ui-accordion-content-inner">{children}</div></AccordionPrimitive.Content>
  );
};

/**
 * Toggle booleano acessível. `onChange` recebe booleano; `className` estiliza
 * o invólucro e `switchClassName` o controle Radix.
 */
/** @param {{ label?: React.ReactNode, description?: React.ReactNode, checked?: boolean, defaultChecked?: boolean, onChange?: (checked: boolean) => void, disabled?: boolean, id?: string, className?: string, switchClassName?: string, [key: string]: any }} props */
export function Switch({ label, description, checked, defaultChecked, onChange, disabled = false, id, className = "", switchClassName = "", ...props }) {
  const generatedId = React.useId();
  const controlId = id || generatedId;
  const control = (
    <SwitchPrimitive.Root
      {...props}
      id={controlId}
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      onCheckedChange={(nextChecked) => onChange?.(Boolean(nextChecked))}
      className={`ui-switch${switchClassName ? ` ${switchClassName}` : ""}`}
    >
      <SwitchPrimitive.Thumb className="ui-switch-thumb" />
    </SwitchPrimitive.Root>
  );
  if (!label && !description) return control;
  return (
    <div className={`ui-switch-field${className ? ` ${className}` : ""}`}>
      {control}
      <label htmlFor={controlId}>
        {label && <span className="ui-switch-label">{label}</span>}
        {description && <small className="ui-switch-description">{description}</small>}
      </label>
    </div>
  );
}

/**
 * Bloco de alertas com estado vazio embutido: filhos falsy são descartados, e
 * se não sobrar nenhum exibe `empty`.
 * @param {object} props
 * @param {React.ElementType} props.icon Componente de ícone (lucide-react).
 * @param {React.ReactNode} props.title
 * @param {React.ReactNode} [props.empty]
 * @param {React.ReactNode} [props.children]
 */
export function AlertBlock({ icon: Icon, title, empty, children }) {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <div className="alert-block">
      <h3>
        <Icon size={17} /> {title}
      </h3>
      <div className="alert-list">
        {items.length ? items : <p className="empty-state">{empty}</p>}
      </div>
    </div>
  );
}
