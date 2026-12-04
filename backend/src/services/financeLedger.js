import { limitOffset } from "./pagination.js";
import { localDate, localTimestamp } from "./utils.js";
import { financialOriginJoins, FINANCIAL_ORIGIN_COLUMNS } from "./financialOrigins.js";
import { parseMoneyInputCents } from "./finance.js";

const VALID_TYPES = new Set(["payable", "receivable", "income", "expense"]);
const VALID_STATUSES = new Set(["pending", "paid", "overdue", "canceled", "partially_paid", "refunded"]);

// Omitir um campo preserva o cadastro; enviar vazio/null remove o vínculo.
function optionalEntryValue(body, current, field) {
  return (body[field] === undefined ? current[field] : body[field]) || null;
}

export function normalizeEntry(body = {}, current = {}) {
  const entryType = body.entry_type ?? current.entry_type ?? "payable";
  const status = body.status ?? current.status ?? "pending";
  if (!VALID_TYPES.has(entryType)) throw new Error("Tipo de lançamento inválido.");
  if (!VALID_STATUSES.has(status)) throw new Error("Status financeiro inválido.");
  const amount = parseMoneyInputCents(body.amount ?? current.amount ?? 0, "O valor do lançamento") / 100;
  const paidAmount = Math.min(amount, parseMoneyInputCents(body.paid_amount ?? (body.status === "paid" ? amount : (current.paid_amount ?? 0)), "O valor recebido") / 100);
  if (!String(body.description ?? current.description ?? "").trim() || amount < 0 || !(body.due_date ?? current.due_date)) {
    throw new Error("Descrição, valor e vencimento são obrigatórios.");
  }
  const computedStatus = status === "canceled" || status === "refunded"
    ? status
    : paidAmount >= amount && amount > 0 ? "paid" : paidAmount > 0 ? "partially_paid" : status === "paid" ? "pending" : status;
  return {
    entry_type: entryType,
    description: String(body.description ?? current.description).trim(),
    category: body.category ?? current.category ?? (["payable", "expense"].includes(entryType) ? "Outras despesas" : ""),
    amount,
    paid_amount: paidAmount,
    due_date: body.due_date ?? current.due_date,
    competence_date: body.competence_date ?? current.competence_date ?? body.due_date ?? current.due_date,
    status: computedStatus,
    payment_method: body.payment_method ?? current.payment_method ?? "",
    payment_account: body.payment_account ?? current.payment_account ?? "",
    financial_account_id: body.financial_account_id === undefined ? (current.financial_account_id || null) : (body.financial_account_id || null),
    card_fee_table_id: body.card_fee_table_id || null,
    fee_policy: body.fee_policy || "",
    quoted_charged_amount: body.quoted_charged_amount,
    card_installments: body.card_installments || 1,
    paid_at: computedStatus === "paid" || computedStatus === "partially_paid" ? (body.paid_at ?? current.paid_at ?? localTimestamp()) : null,
    cost_center_id: optionalEntryValue(body, current, "cost_center_id"),
    supplier_id: optionalEntryValue(body, current, "supplier_id"),
    attachment_url: body.attachment_url ?? current.attachment_url ?? "",
    notes: body.notes ?? current.notes ?? "",
    recurrence: body.recurrence ?? current.recurrence ?? "",
    recurrence_end_date: optionalEntryValue(body, current, "recurrence_end_date"),
    installment_number: optionalEntryValue(body, current, "installment_number"),
    installment_count: optionalEntryValue(body, current, "installment_count")
  };
}

// Status do pagamento → status do lançamento espelhado. Mapeamento EXPLÍCITO:
// antes só 'pago' virava pago e tudo o mais caía em "a receber pendente" —
// inclusive sinal confirmado online, reembolso e crédito aplicado.
// - pago / confirmado: dinheiro recebido → paid;
// - refunded / estornado: o dinheiro ENTROU e depois foi devolvido; a devolução
//   é uma despesa própria (reembolso), então a receita continua recebida, mas o
//   lançamento fica marcado como estornado (e nunca como "a receber");
// - cancelado: canceled;
// - pendente (e qualquer status ainda não mapeado): pending, para não esconder
//   valor em aberto.
export const PAYMENT_LEDGER_STATUS_SQL = `CASE
    WHEN p.status IN ('pago','confirmado') THEN 'paid'
    WHEN p.status IN ('refunded','estornado') THEN 'refunded'
    WHEN p.status IN ('cancelado','canceled','recusado') THEN 'canceled'
    ELSE 'pending' END`;
const PAYMENT_CASH_IN_SQL = "p.status IN ('pago','confirmado','refunded','estornado')";

// Pagamentos que viram lançamento no razão. Ficam de fora:
// - crédito aplicado: reaproveita um valor que já entrou (sinal convertido em
//   crédito, devolução de venda); espelhar seria receita (ou "a receber") em
//   dobro, sem entrada de caixa;
// - pagamento de venda que já tem título próprio (recebível da venda);
// - pagamento PENDENTE de atendimento cujo recebível já nasceu na execução
//   (finalização): o saldo em aberto é o título da execução, e espelhar o
//   pagamento pendente dobrava o "a receber".
const MIRRORED_PAYMENT_CONDITION = `
  p.status <> 'credito_aplicado'
  AND p.financial_entry_id IS NULL
  AND NOT (
    COALESCE(so.source, '') <> 'agenda'
    AND EXISTS (
      SELECT 1 FROM financial_entries title
      WHERE title.source_type='sales_order' AND title.source_id=so.id AND title.entry_type='receivable'
    )
  )
  AND NOT (
    p.status NOT IN ('pago','confirmado','refunded','estornado','cancelado','canceled','recusado')
    AND p.appointment_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM service_executions se
      JOIN financial_entries receivable ON receivable.source_type='service_execution' AND receivable.source_id=se.id
        AND receivable.entry_type='receivable' AND receivable.status<>'canceled'
      WHERE se.appointment_id=p.appointment_id
    )
  )`;

export async function syncFinanceSources(db) {
  // Taxa é despesa, e o repasse é receita separada. As chaves por pagamento
  // impedem dupla contagem ao consultar o relatório ou refazer um fechamento.
  for (const [field, type, source, label] of [
    ["fee_amount", "expense", "card_fee", "Taxa da operadora"],
    ["card_surcharge_amount", "income", "card_surcharge", "Repasse de taxa de cartão"],
  ]) {
    await db.run(`INSERT INTO financial_entries
      (entry_type,description,category,amount,paid_amount,due_date,competence_date,status,payment_method,paid_at,source_type,source_id,source_key)
      SELECT ?,?||' · pagamento #'||p.id,?,p.${field},
        CASE WHEN p.status IN ('pago','confirmado','refunded','estornado') THEN p.${field} ELSE 0 END,
        COALESCE(NULLIF(substring(p.paid_at,1,10),''),CURRENT_DATE::text),
        COALESCE(NULLIF(substring(p.paid_at,1,10),''),CURRENT_DATE::text),
        CASE WHEN p.${field}=0 OR p.status IN ('cancelado','canceled','recusado') THEN 'canceled'
          WHEN p.status IN ('pago','confirmado','refunded','estornado') THEN 'paid' ELSE 'pending' END,
        p.method,p.paid_at,?,p.id,?||':'||p.id FROM payments p
      WHERE p.${field}>0 OR EXISTS (SELECT 1 FROM financial_entries e WHERE e.source_key=?||':'||p.id)
      ON CONFLICT (source_key) DO UPDATE SET amount=EXCLUDED.amount,paid_amount=EXCLUDED.paid_amount,
        status=EXCLUDED.status,payment_method=EXCLUDED.payment_method,paid_at=EXCLUDED.paid_at,
        due_date=EXCLUDED.due_date,competence_date=EXCLUDED.competence_date,updated_at=now()`,
      [type,label,label,source,source,source]);
  }
  await db.run(`
    INSERT INTO financial_entries
      (entry_type, description, category, amount, paid_amount, due_date, competence_date, status, payment_method, paid_at, source_type, source_id, source_key)
    SELECT 'income', 'Pagamento ' || p.payment_type, p.payment_type, p.amount,
      CASE WHEN ${PAYMENT_CASH_IN_SQL} THEN p.amount ELSE 0 END,
      COALESCE(NULLIF(p.expected_receipt_date,''),NULLIF(SUBSTRING(p.paid_at,1,10),''),CURRENT_DATE::text),
      COALESCE(NULLIF(SUBSTRING(p.paid_at,1,10),''),NULLIF(p.expected_receipt_date,''),CURRENT_DATE::text),
      ${PAYMENT_LEDGER_STATUS_SQL},
      p.method, CASE WHEN ${PAYMENT_CASH_IN_SQL} THEN p.paid_at ELSE NULL END, 'payment', p.id, 'payment:' || p.id
    FROM payments p
    LEFT JOIN sales_orders so ON so.id=p.sales_order_id
    WHERE ${MIRRORED_PAYMENT_CONDITION}
    ON CONFLICT (source_key) DO UPDATE SET
      amount=EXCLUDED.amount, paid_amount=EXCLUDED.paid_amount, status=EXCLUDED.status,
      due_date=EXCLUDED.due_date, competence_date=EXCLUDED.competence_date,
      payment_method=EXCLUDED.payment_method, paid_at=EXCLUDED.paid_at, updated_at=CURRENT_TIMESTAMP
  `);
  // Espelho cujo pagamento não existe mais (o sinal era apagado e recriado a
  // cada edição do agendamento) ou que deixou de ser espelhável (crédito
  // aplicado, venda com título, pendente coberto pelo recebível da execução):
  // cancela, nunca apaga — o lançamento pode ter auditoria e histórico.
  await db.run(`
    UPDATE financial_entries fe
       SET status='canceled', paid_amount=0, paid_at=NULL,
           lifecycle_reason=COALESCE(NULLIF(fe.lifecycle_reason,''), 'Espelho de pagamento sem origem válida'),
           updated_at=CURRENT_TIMESTAMP
     WHERE fe.source_type='payment' AND fe.source_key LIKE 'payment:%' AND fe.status<>'canceled'
       AND NOT EXISTS (
         SELECT 1 FROM payments p LEFT JOIN sales_orders so ON so.id=p.sales_order_id
          WHERE p.id=fe.source_id AND ${MIRRORED_PAYMENT_CONDITION}
       )
  `);
  await db.run(`
    INSERT INTO financial_entries
      (entry_type, description, category, amount, paid_amount, due_date, competence_date, status, payment_method, payment_account, paid_at, source_type, source_id, source_key, notes)
    SELECT 'expense', e.description, e.category, e.amount, CASE WHEN e.status='paga' THEN e.amount ELSE 0 END,
      e.due_date, e.due_date,
      CASE WHEN e.status='paga' THEN 'paid' WHEN e.status='cancelada' THEN 'canceled' WHEN e.status='vencida' THEN 'overdue' ELSE 'pending' END,
      e.payment_method, e.payment_account, e.paid_at, 'expense', e.id, 'expense:' || e.id, e.notes
    FROM expenses e
    ON CONFLICT (source_key) DO UPDATE SET
      description=EXCLUDED.description, category=EXCLUDED.category, amount=EXCLUDED.amount,
      paid_amount=CASE WHEN EXCLUDED.status='pending' AND financial_entries.status='partially_paid' THEN financial_entries.paid_amount ELSE EXCLUDED.paid_amount END,
      due_date=EXCLUDED.due_date, status=CASE WHEN EXCLUDED.status='pending' AND financial_entries.status='partially_paid' THEN financial_entries.status ELSE EXCLUDED.status END,
      payment_method=EXCLUDED.payment_method, payment_account=EXCLUDED.payment_account,
      paid_at=EXCLUDED.paid_at, notes=EXCLUDED.notes, updated_at=CURRENT_TIMESTAMP
  `);
}

const LEDGER_FROM = `financial_entries e LEFT JOIN financial_cost_centers c ON c.id=e.cost_center_id LEFT JOIN suppliers sup ON sup.id=e.supplier_id ${financialOriginJoins()}`;
const LEDGER_ORDER_BY = "ORDER BY e.due_date DESC, e.id DESC";

// Os indicadores (caixa, DRE, inadimplência) somados PELO POSTGRES, não por
// `reduce` em JavaScript.
//
// Antes esta função trazia todas as linhas do período e as somava em JS. Com
// `amount`/`paid_amount` em NUMERIC(12,2) isso jogaria fora justamente a
// precisão que a migração comprou: o driver entrega cada valor como Number
// (IEEE-754) e somar milhares deles acumula erro de centavos — o problema que a
// pendência 13 descreve. Somando aqui, o total é decimal exato e só o RESULTADO
// (um número por indicador) atravessa para o JavaScript.
//
// De quebra some uma divergência entre os dois caminhos da função: quando a
// lista vinha paginada, o SELECT de apoio não trazia `lifecycle_status`, então
// lançamento marcado como teste/cancelado ENTRAVA nas somas da versão paginada e
// ficava de fora da não paginada. Aqui o critério é um só.
//
// `total` conta TODAS as linhas do período (é o total da paginação); os
// indicadores contam só as ativas — daí o FILTER em cada soma.
const LEDGER_TOTALS_SELECT = `
  WITH base AS (
    SELECT
      e.amount,
      e.paid_amount,
      e.status,
      -- Lançamento cancelado ou em ciclo administrativo não-ativo (teste,
      -- cancelamento reversível) não vira indicador. lifecycle_status pode
      -- ser nulo em lançamento anterior à coluna: nesse caso é ativo.
      (e.status <> 'canceled' AND COALESCE(e.lifecycle_status, 'active') = 'active') AS ativo,
      (e.entry_type IN ('income', 'receivable')) AS receita,
      (e.entry_type IN ('expense', 'payable')) AS despesa,
      (e.status IN ('pending', 'overdue', 'partially_paid')) AS em_aberto
    FROM ${LEDGER_FROM}`;

// GREATEST(...,0) é o `Math.max(0, …)` que existia no JS: baixa maior que o
// valor do lançamento não pode virar saldo negativo a receber.
const LEDGER_TOTALS_AGGREGATE = `
  )
  SELECT
    COUNT(*)::int AS total,
    COALESCE(SUM(paid_amount) FILTER (WHERE ativo AND receita), 0) AS received,
    COALESCE(SUM(paid_amount) FILTER (WHERE ativo AND despesa), 0) AS paid,
    COALESCE(SUM(paid_amount) FILTER (WHERE ativo AND receita), 0)
      - COALESCE(SUM(paid_amount) FILTER (WHERE ativo AND despesa), 0) AS balance,
    COALESCE(SUM(amount) FILTER (WHERE ativo AND receita), 0) AS gross_revenue,
    COALESCE(SUM(amount) FILTER (WHERE ativo AND despesa), 0) AS operating_expenses,
    COALESCE(SUM(amount) FILTER (WHERE ativo AND receita), 0)
      - COALESCE(SUM(amount) FILTER (WHERE ativo AND despesa), 0) AS result,
    COALESCE(SUM(GREATEST(amount - paid_amount, 0))
      FILTER (WHERE ativo AND receita AND status = 'overdue'), 0) AS delinquency,
    COALESCE(SUM(GREATEST(amount - paid_amount, 0))
      FILTER (WHERE ativo AND despesa AND em_aberto), 0) AS payable,
    COALESCE(SUM(GREATEST(amount - paid_amount, 0))
      FILTER (WHERE ativo AND receita AND em_aberto), 0) AS receivable
  FROM base`;

// `filters`/`filterParams` são fragmentos de WHERE montados pela rota (nunca
// texto do cliente); `paging` é opcional e só recorta a lista `entries`.
export async function ledgerReport(db, { from, to, filters = [], filterParams = [], paging = null, dateField = "competence_date" } = {}) {
  await syncFinanceSources(db);
  // Datas no fuso da clínica: toISOString() (UTC) já é "amanhã" depois das
  // 21h em São Paulo e venceria títulos do dia antes da hora.
  const today = localDate();
  const start = from === "" ? "0001-01-01" : from || `${today.slice(0, 7)}-01`;
  const end = to === "" ? "9999-12-31" : to || today;
  if (start > end) throw new Error("A data inicial deve ser anterior ou igual à data final.");
  await db.run("UPDATE financial_entries SET status=CASE WHEN due_date<? THEN 'overdue' ELSE 'pending' END,updated_at=CURRENT_TIMESTAMP WHERE (status='pending' AND due_date<?) OR (status='overdue' AND due_date>=?)", [today, today, today]);
  const where = `WHERE ${[`e.${dateField === "due_date" ? "due_date" : "competence_date"} BETWEEN ? AND ?`, ...filters].join(" AND ")}`;
  const params = [start, end, ...filterParams];
  const orderBy = paging?.orderBy || LEDGER_ORDER_BY;
  const page = limitOffset(paging);
  const entries = await db.all(
    `SELECT e.*, c.name AS cost_center_name, sup.name AS supplier_name, ${FINANCIAL_ORIGIN_COLUMNS} FROM ${LEDGER_FROM} ${where} ${orderBy}${page.clause}`,
    [...params, ...page.params]
  );
  // Os indicadores somam TODO o período filtrado, nunca só a página — por isso
  // esta consulta repete o `where` sem o recorte de paginação. Ela também
  // devolve o `total` da lista (COUNT sobre as mesmas linhas), o que dispensa
  // trazer o período inteiro para a memória do Node só para contar.
  const totals = await db.get(`${LEDGER_TOTALS_SELECT} ${where}${LEDGER_TOTALS_AGGREGATE}`, params);
  return {
    from: start, to: end, entries, total: totals.total,
    cashflow: { received: totals.received, paid: totals.paid, balance: totals.balance },
    dre: {
      gross_revenue: totals.gross_revenue,
      operating_expenses: totals.operating_expenses,
      result: totals.result
    },
    delinquency: totals.delinquency,
    payable: totals.payable,
    receivable: totals.receivable
  };
}

export async function processRecurringEntries(db, horizonDays = 60) {
  const horizon = new Date(Date.now() + Math.min(Math.max(Number(horizonDays || 60), 1), 365) * 86_400_000);
  const parents = await db.all("SELECT * FROM financial_entries WHERE recurrence IN ('weekly','monthly','yearly') AND parent_entry_id IS NULL AND status!='canceled'");
  let created = 0;
  for (const parent of parents) {
    const next = new Date(`${parent.due_date}T12:00:00`);
    while (next <= horizon) {
      if (parent.recurrence === "weekly") next.setDate(next.getDate() + 7);
      else if (parent.recurrence === "monthly") next.setMonth(next.getMonth() + 1);
      else next.setFullYear(next.getFullYear() + 1);
      const dueDate = next.toISOString().slice(0, 10);
      if (next > horizon || (parent.recurrence_end_date && dueDate > parent.recurrence_end_date)) break;
      const result = await db.run(`
        INSERT INTO financial_entries
          (entry_type, description, category, amount, due_date, competence_date, status, payment_method,
           payment_account, cost_center_id, responsible_user_id, attachment_url, notes, parent_entry_id, source_type, source_id, source_key)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, 'recurrence', ?, ?)
        ON CONFLICT (source_key) DO NOTHING
      `, [
        parent.entry_type, parent.description, parent.category, parent.amount, dueDate, dueDate, parent.payment_method,
        parent.payment_account, parent.cost_center_id, parent.responsible_user_id, parent.attachment_url, parent.notes,
        parent.id, parent.id, `recurring:${parent.id}:${dueDate}`
      ]);
      if (Number(result.changes || result.rowCount || 0) > 0) created += 1;
    }
  }
  return created;
}
