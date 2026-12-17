# Estado atual do projeto

> **Revisão local de 17/12/2026.** A anamnese de tatuagem aceita preenchimento presencial ou remoto com conferência. A finalização exige indicador somente para perfuração. A exceção administrativa ao bloqueio individual exige justificativa. O catálogo oferece gestão de banners e carrinho para WhatsApp. A publicação depende da migration 0061 após a 0060. Consulte a [revisão das jornadas e evidências](./REVISAO-JORNADAS-2026-12-17.md).

> **Alterações locais de 16/12/2026.** A agenda compartilha a ocupação da clínica e controla finalizações. A anamnese de tatuagem exige assinaturas e valida o responsável por menores. Ver [relatório da entrega](./RELATORIO-AGENDA-CATALOGO-2026-12-16.md) e [Tatuagem](./TATUADOR.md). A publicação depende da migration 0060.

> **Catálogo configurável de 03/11/2026 (seção 24):** Boutique com editor por
> clínica para conteúdo, ordem/visibilidade dos componentes, cores, cartões,
> detalhes do produto, rodapé e opções específicas de celular. Configuração
> participa do rascunho, publicação e rollback existentes. Sem migration.

> **Correção visual de 03/11/2026 (seção 23):** fontes do editor entregues
> localmente com fallbacks e novo template Boutique, com composição de loja
> própria. A adaptação anterior preservava a família `Inter` sem carregá-la,
> permitindo fallback serifado involuntário, e mantinha as vitrines duplicadas
> do layout antigo. Validação: 79 unitários e 428 componentes frontend, tipos,
> build e lint aprovados. Sem migration.

> **Reformulação local de 03/11/2026:** catálogo com navegação escura,
> filtros laterais no computador e recolhíveis no celular, pesquisa no cabeçalho
> e ordenação junto aos resultados. Referência: HTML fornecido pelo usuário e
> complemento sobre vitrine comercial. Reutiliza categorias, campanhas e
> associações já existentes; não requer migration. Validações e limites na
> seção 22. Publicação em produção ainda não realizada.

> **03/11/2026:** seção 20 publicada no commit `38240ca1`, com
> [CI e deploy concluídos](https://github.com/eduardaar/aura-clinic-piercing/actions/runs/41631280750).
> A investigação posterior da produção está na seção 21: backup restaurado
> localmente, diagnóstico do estoque e correções de agendamento ainda locais.

> Entrega de **03/11/2026**: regressões de estoque e catálogo (seção 20),
> com correções de ordenação pública, preservação de preços em edições parciais,
> mínimo zero, variações inativas e checkout de produtos ocultos. Sem migration nova.

> Entrega de **30/10/2026**: contas financeiras com saldos e transferências, compras por embalagem, política de taxas de cartão e ranking real de mais vendidos (seção 19). Requer as migrations aditivas `0054` e `0055` antes de ativar o código. As seções 17 e 18 já foram publicadas, incluindo finalização de retornos anteriores, Central de atenção no sininho e disponibilidade com todos os serviços.
>
> Publicação anterior: **19/10/2026** (seção 13), com a `0045` aplicada às quatro clínicas e a `0009` à plataforma; relatório em `outputs/deploy-2026-10-19/RELATORIO.md`. Confira no ledger de produção se as migrations `0046`–`0051` e a platform `0010` (entrega de 20/10) já foram aplicadas antes de publicar a `0052`.
>
> Este documento existe para responder uma pergunta só: **o que já está feito e o que ainda não está.** Ele não propõe roadmap nem assume compromisso de produto — para isso, use [IDEIAS.md](./IDEIAS.md). Quando o código e este documento discordarem, o código vence: registre a correção aqui.

## Como ler

| Marca | Significado |
| --- | --- |
| **Entregue** | Existe no código, tem teste ou evidência de homologação, e pode ser exercitado hoje. |
| **Entregue (sem teste dedicado)** | Existe no código e pode ser exercitado hoje, mas não há teste automatizado do comportamento (no máximo, a conferência do SQL da migration em `migrations.test.mjs`) nem evidência de homologação registrada. |
| **Parcial** | O caminho principal funciona, mas há um recorte declarado que não foi feito. |
| **Pendente** | Não existe. Não há código a exercitar. |
| **Não validado** | Existe no código, mas nunca foi exercitado contra o serviço externo real. |

---

## 1. Plataforma e isolamento

| Item | Situação | Evidência |
| --- | --- | --- |
| Multi-tenancy por schema Postgres | **Entregue** | `middleware/withDb.js`; `scripts/test-isolation.mjs` (9 checagens, incluindo token cruzado, suspensão e 30 requisições alternadas sem vazamento de pool) |
| Provisionamento e desprovisionamento de clínica | **Entregue** | `services/tenants.js`; clínica nova nasce com `schema.sql` + todas as migrations de tenant na mesma transação |
| Migrations versionadas com ledger e checksum | **Entregue** | `src/db/migrations/` (platform `0001`–`0010`; tenant `0001`–`0055`, sem `0026` e `0027`, que nunca existiram); CLI `npm --prefix backend run migrations:apply` |
| Painel de super-admin | **Entregue** | `routes/platform.js`, `features/platform/PlatformAdmin.jsx` |
| Cadastro público de clínica | **Entregue** | `POST /api/signup`, com verificação de disponibilidade de nome e e-mail antes do aceite; exige plano existente (`plano_obrigatorio`) e aceite das versões vigentes dos documentos legais (`legal_acceptance_required`) |

**Cuidado operacional já documentado:** `RUN_DATABASE_MIGRATIONS=false` (ou `SKIP_DATABASE_BOOTSTRAP=true`) desliga o bootstrap inteiro no boot. Num banco vazio isso significa **nenhum schema `platform` e nenhum superadmin** — a API sobe, responde `/api/health`, e nada mais funciona. Ver [ARQUITETURA.md](./ARQUITETURA.md), seção "Boot do servidor".

## 2. Acesso e sessão

| Item | Situação | Evidência |
| --- | --- | --- |
| Access token curto + refresh em cookie `HttpOnly` | **Entregue** | `services/sessions.js` (15 min e 30 dias); `user_sessions` guarda o hash do refresh |
| Sessão revogável (logout, listar, encerrar todas) | **Entregue** | `routes/auth.js`; `POST /api/account/sessions/revoke-all` |
| MFA por TOTP | **Entregue** | `services/totp.js`; segredo cifrado em repouso |
| Papéis mais permissões granulares por usuário | **Entregue** | `services/permissionService.js`; tabela `user_permissions` (migration `0003`) |
| Perfis de acesso reutilizáveis | **Entregue** | migration `0017` (`access_profiles`, `access_profile_permissions`); `routes/accessProfiles.js`; perfil ativo substitui as permissões do cargo e as exceções por usuário continuam valendo; login e refresh devolvem `permissions` já resolvidas; `accessProfilesAudit.test.mjs` |
| Auditoria central | **Entregue** | `audit_events` (migration `0017`); `services/audit.js` troca chaves sensíveis por `[REDACTED]`; `GET /api/audit-events[/:id]` com `audit.view`; tela Auditoria (`/app/auditoria`); registra usuários e perfis, agenda, clientes, compras, vendas, fornecedores, estoque, financeiro, termos digitais e exportação de relatórios |
| Auditoria de acessos e bloqueios de login | **Entregue (sem teste dedicado)** | `routes/auth.js` grava em `audit_events` as ações `login`, `login_failed`, `login_blocked` (usuário inativo), `mfa_failed` e `password_reset` |
| Recuperação de senha por link de uso único | **Entregue (sem teste dedicado)** | migration `0029` (`password_reset_tokens`, só o hash); `POST /api/auth/forgot-password` (resposta sempre genérica, link válido por 30 minutos) e `POST /api/auth/reset-password` (senha com 12+ caracteres, incrementa `session_version` e revoga as sessões); o envio depende do e-mail transacional, ainda não validado (seção 5) |
| Gates de recurso por plano | **Entregue** | `services/planLimits.js`; `frontend/src/lib/permissions.js` |
| Proteção de login (bloqueio por IP, rate limit) | **Entregue** | `services/loginGuard.js`, `middleware/rateLimit.js` |
| Sessão encerrada quando a clínica deixa de ser válida | **Entregue** | erros de tenant têm códigos estáveis; `apiFetch` limpa a sessão em `tenant_mismatch`, `tenant_not_found` e `tenant_suspended`, sem confundir `403/404` comuns; 6 regressões em `apiSession.test.jsx` |

## 3. Operação da clínica

### Estoque, materiais e compras

| Item | Situação | Evidência |
| --- | --- | --- |
| Produtos com variações, SKU e imagens | **Entregue** | `routes/jewelry.js`; tabelas `jewelry_inventory`, `jewelry_variants`, `product_images` |
| Estoque unificado: produto e material no mesmo cadastro | **Entregue** | migration `0025_unified_inventory_items` (`48e5bfa1`, 30/08) apagou `consumables` e tabelas ligadas e removeu `/api/consumables*`; cada item de `jewelry_inventory` tem `can_sell`, `can_use_in_service`, `track_stock`, `track_lots` e `can_publish`. A tela Vendas só oferece item `can_sell` e o checkout público o exige; catálogo, agendamento e checkout públicos exigem `can_publish`. Tela Estoque com abas Todos os itens, Produtos para venda, Materiais de procedimento, Lotes e validades, Movimentações e Inteligência |
| Lotes com validade e baixa FEFO | **Entregue** | `inventory_item_lots`, `inventory_item_lot_allocations`; `POST /api/jewelry/:id/lots` recusa lote acima do saldo ainda sem lote, com o item travado (trava recolocada em `c49b714c`, 31/08); FEFO no consumo automático e na saída manual |
| Saída acima do saldo recusada com `409` | **Entregue** | corrigido em `575b61a5` (falha F-02); antes usava `Math.max(0, …)` e gravava movimento maior que a baixa real |
| Painel de saúde do estoque | **Entregue** | `GET /api/inventory/health` |
| Compra confirmada gera estoque e contas a pagar, de forma idempotente | **Entregue** | `services/purchases.js`; exige `Idempotency-Key`; reenvio não duplica |
| Fornecedores com cadastro completo e homologação | **Entregue** | migration `0020_supplier_profiles`; `services/suppliers.js`; CPF/CNPJ repetido responde `409` (`routes/finance.js`); compra recusa fornecedor inativo ou bloqueado; tela Fornecedores (`/app/fornecedores`); `suppliers.unit.test.mjs` |
| Importação do XML da NF-e em Compras | **Entregue** | migrations `0022` e `0023`; `POST /api/purchases/nfe/preview` (`services/nfeImport.js`); NF-e já importada responde `409`; na conferência, a linha pode criar um item novo na mesma transação (`25edb281`); `nfeImport.unit.test.mjs` |

### Agenda e atendimento

| Item | Situação | Evidência |
| --- | --- | --- |
| Agenda, disponibilidade e bloqueios | **Entregue** | `routes/appointments.js`, `availability.js`, `scheduleBlocks.js` |
| Cadastro único de tipos de atendimento | **Entregue** | migration `0035`; `/api/services` recebe a ficha técnica (`inventory_items`) e as joias compatíveis; `/api/procedures` virou alias só de leitura (`Deprecation: true`; escritas respondem `410`); `crud.test.mjs` |
| Ficha técnica de materiais por serviço | **Entregue** | `GET/PUT /api/services/:id/inventory-items` (alias antigo `/consumables` mantido); tabela `service_inventory_recipes`; só aceita item com `can_use_in_service` |
| Consumo automático e reversível ao concluir | **Entregue** | `appointment_consumptions` (recriada na `0025`, por `inventory_item_id`) congela o que foi baixado; reabrir ou cancelar devolve exatamente aquilo |
| Execução do atendimento separada das vendas | **Entregue** | migration `0019` (`service_executions`, `service_execution_items`) e `0024` (campos clínicos); concluir chama `ensureServiceExecution` e gera recebíveis `source_type='service_execution'`; reabrir ou cancelar chama `cancelServiceExecution`; `GET /api/service-executions[/:id]`; a ordem de serviço legada em `sales_orders` saiu em `8584be9d`; `transactions.test.mjs` |
| Check-in e etapas operacionais | **Entregue (sem teste dedicado)** | migration `0030` (`arrived_at`, `started_at`, `no_show_at`); status `chegou`, `em_atendimento` e `nao_compareceu`; `POST /api/appointments/:id/cancel` aceita `outcome: 'no_show'` |
| Histórico de reagendamento | **Entregue (sem teste dedicado)** | migration `0034` (`appointment_reschedule_history`); `PATCH /api/appointments/:id` exige `reason` quando data ou horário mudam e grava o histórico na mesma transação |
| Regras por procedimento, checklist e biossegurança opcionais | **Entregue** | migrations `0032` e `0033`; `services/serviceRules.js`, `services/operationalRequirements.js`; `GET/PUT /api/service-operational-settings`; sem configuração nada bloqueia o atendimento; `serviceRules.test.mjs`, `operationalRequirements.test.mjs` |
| Lista de espera e salas e recursos | **Entregue (sem teste dedicado)** | migration `0036`; `routes/agendaOperations.js` (`/api/agenda/waitlist`, `/api/agenda/resources`); salas e recursos são só cadastro: nenhum agendamento é ligado a um recurso |
| Prontuário, termo digital e pós-atendimento | **Entregue** | `routes/clients.js`, `terms.js`, `postcare.js` |
| Termos digitais assinados pelo cliente (no estúdio ou por link) | **Entregue** | migration `0037`; `services/termRequests.js`; `routes/terms.js` (modelos, solicitações, `GET/POST /api/public/terms/:token`); página `/termo/<token>`; termo concluído é imutável por gatilho; 7 testes em `termRequests.test.mjs` |

### Clientes e gestão

| Item | Situação | Evidência |
| --- | --- | --- |
| Cadastro de cliente no padrão brasileiro e perfil 360 | **Entregue** | migrations `0021` e `0028`; `services/clientData.js` valida WhatsApp, CPF, CEP, UF e Instagram e devolve `field_errors`; perfil com abas Dados, Histórico e atendimentos, Termos digitais e Pós-atendimento; `clientsProfile.test.mjs` |
| Bloqueio de cadastro duplicado | **Entregue** | `POST /api/clients` e `PUT/PATCH /api/clients/:id` respondem `409` (`code: duplicate_client`) quando outro cliente não excluído tem o mesmo CPF, WhatsApp ou e-mail (e-mail sem diferenciar maiúsculas) |
| Mesclagem de clientes | **Entregue** | migration `0031`; `POST /api/clients/:id/merge` (`clients.delete`, motivo e confirmação `MESCLAR CLIENTES`); `services/clientMerge.js` move o histórico e anonimiza a origem; `clientMerge.test.mjs` |
| Central de relatórios e exportação | **Entregue** | `REPORT_CATALOG` em `services/reports.js`; `GET /api/reports` lista só o que cargo e plano liberam; `GET /api/reports/:type` exporta PDF, XLSX, CSV e TXT, com auditoria; `reports.unit.test.mjs`, `reports.test.mjs` |

### Reversões financeiras

| Item | Situação | Evidência |
| --- | --- | --- |
| Cancelamento de agenda com resolução explícita | **Entregue** | `POST /api/appointments/:id/cancel` com `no_payment`, `retain_deposit`, `client_credit` e `manual_refund`; `PATCH` direto para `cancelado` retorna `409` |
| Devolução de venda por item, com condição | **Entregue** | `POST /api/sales-orders/:id/returns`; só item `sellable` volta ao estoque; não deixa devolver mais do que foi vendido |
| Devolução **parcial** respeita a quantidade pedida | **Entregue** | corrigido em `575b61a5` (falha F-01); antes o espalhamento do item vendido sobrescrevia a quantidade e transformava devolução parcial em total |
| Crédito de cliente rastreável e consumível | **Entregue** | `client_credits` e `client_credit_usages`; aplicável em agenda e em venda |
| Reembolso manual gera despesa rastreável | **Entregue** | exige `refund_method`; conciliado na homologação |
| **Estorno pelo gateway** | **Pendente** | no cancelamento e na devolução o reembolso é manual. Existe `POST /api/payment-intents/:id/refund`, que pede ao Asaas o estorno total de uma cobrança e só marca `refunded` por webhook, mas nenhuma tela o chama e ele não está ligado a esses fluxos. O desenho aceito é: o estorno fica `solicitado` até o webhook confirmar, nunca marcado como devolvido por clique |
| **Histórico consolidado de devoluções na ficha da venda** | **Pendente** | os dados existem; falta a visualização |

## 4. Público e comercial

| Item | Situação | Evidência |
| --- | --- | --- |
| Catálogo público por clínica | **Entregue** | `routes/catalog.js`; expõe apenas nome, foto, categoria, material, tamanho, cor, preço e disponibilidade |
| Builder de catálogo versionado (rascunho, publicação, rollback) | **Entregue** | `catalog_customization_drafts` e `_revisions`; ver [CATALOGO-BUILDER.md](./CATALOGO-BUILDER.md) |
| Agendamento e checkout públicos | **Entregue** | `routes/booking.js`; `POST /api/sales-orders/public` |
| Landing editável | **Entregue** | `routes/landing.js`; ver [LANDING.md](./LANDING.md) |
| Planos e assinatura da clínica | **Entregue** | o banco é a fonte da verdade (`platform.subscription_plans`); o código guarda só os planos-semente |
| Documentos legais versionados, notícias e manual do usuário | **Entregue** | migration platform `0008` (`legal_document_versions`, `content_articles`); `GET /api/news`, `/api/news/:slug` e `/api/manual` (`routes/contentHub.js`), edição pelo super-admin; `GET /api/platform/legal-documents/:key/versions`; páginas `/novidades`, `/termos-de-uso` e `/politica-de-privacidade` e menu Ajuda no app; `contentHub.test.mjs` |

## 5. Infraestrutura

| Item | Situação | Evidência |
| --- | --- | --- |
| Fila persistente de jobs | **Entregue** | `background_jobs`, `services/jobWorker.js`; ver [JOBS-EM-SEGUNDO-PLANO.md](./JOBS-EM-SEGUNDO-PLANO.md) |
| Upload otimizado, com conversão para WebP | **Entregue** | `middleware/upload.js`, commit `42d47784` |
| Armazenamento em Cloudflare R2 | **Não validado** | código pronto e testado com stub, **nunca exercitado contra um bucket real**. Fora de produção, com o R2 desligado, todas as clínicas gravam no mesmo diretório local; em produção o boot recusa subir sem o R2 completo (`config/index.js`) e o guard do deploy exige as seis `R2_*` (`b6045672`). O migrador de anexos (`scripts/migrate-uploads-to-r2.mjs`) ainda procura o schema como `tenant_<id>` e, desde a migration platform `0005`, pula as clínicas renomeadas: precisa ser corrigido antes de executar o runbook. Ver [R2.md](./R2.md) |
| Gateway de pagamento Asaas | **Não validado** | integração implementada, com cofre por clínica e webhook autenticado, **nunca exercitada contra o sandbox real**. Ver [ASAAS.md](./ASAAS.md) |
| E-mail transacional (SMTP com fallback Resend) | **Não validado** | SMTP genérico configurável no painel, senha cifrada e teste de conexão/envio; ainda não exercitado contra um servidor SMTP real. Resend permanece como fallback opcional. Sem SMTP ativo nem Resend, o link de recuperação de senha e os avisos de cobrança não são enviados (a resposta da recuperação continua genérica). Ver [SMTP.md](./SMTP.md) |
| WhatsApp Cloud API | **Parcial** | a configuração por clínica funciona e o token não é exposto (fica no mesmo cofre do Asaas e não é regravado sozinho quando `ASAAS_VAULT_KEY` é introduzida; ver [ASAAS.md](./ASAAS.md) §2); falta o produto (ver P-03) |
| Assistente de IA (OpenAI ou Gemini) | **Não validado** | `services/aiAssistant.js`, `routes/aiAssistant.js`; só as tarefas `draft_message`, `summarize_client` e `suggest_reply`, com reserva de 1 crédito do canal `ai` por chamada; não há no repositório registro de execução contra os provedores reais |

## 6. Qualidade

| Camada | Resultado | Quando |
| --- | --- | --- |
| Suíte backend | 769/769 em 186 s | 27/10, base PostgreSQL local, sobre as seções 14 e 15 |
| Frontend unitário e de componentes | 77/77 unitários e 381/381 de componentes em 47 arquivos Vitest | 27/10, sobre as seções 14 e 15 |
| Typecheck, build e Novidades | typecheck aprovado; build com 1.846 módulos; `release:check` com 3 anúncios | 27/10 |
| Suíte backend (anterior) | 715/715 em 161 s; oito regressões específicas reexecutadas após os ajustes finais | 06/10, banco PostgreSQL temporário separado da base local, sem credenciais de provedores externos |
| Homologação crítica ponta a ponta | 123/123 (`scripts/qa-homologation-critical.mjs`) | 27/08, tenant novo, após as correções. O script ainda chama `/api/consumables` (removida em `48e5bfa1`) e precisa ser atualizado antes de rodar de novo |
| Frontend unitário e de componentes | 65/65 unitários e 308/308 de componentes em 36 arquivos Vitest | reexecutados em 06/10, com as alterações da seção 10 |
| Typecheck backend e frontend | aprovado | reexecutado em 06/10, via `npm run verify:static` |
| Build do frontend | aprovado, 1.828 módulos | reexecutado em 06/10, sobre `ab290dda` |

Em 06/10, `npm run verify:static` e `npm --prefix frontend test` passaram. Como `check:changed` não selecionou os arquivos da cópia de trabalho, o Biome também foi executado explicitamente sobre os 17 arquivos JavaScript/testes alterados: sem erros, com 18 avisos preexistentes. A validação parcial de 01/10 continua registrada na seção 9.

Relatório completo, com as sete falhas encontradas e corrigidas: [RELATORIO-HOMOLOGACAO-CRITICA-2026-08-27.md](./RELATORIO-HOMOLOGACAO-CRITICA-2026-08-27.md).

---

## 7. Ajustes de 12/09/2026 (relatório de resolução de problemas)

| Item | Situação | Evidência |
| --- | --- | --- |
| Usuário perdia acesso ("Credenciais inválidas") após alteração de permissões | **Corrigido** | o login comparava o e-mail com a grafia exata e a edição administrativa gravava em minúsculas; `POST /api/login` passou a comparar sem diferenciar maiúsculas. `loginEmailCase.test.mjs` cobre conta legada com maiúsculas editada pelo admin |
| Modais fechando com clique fora e perdendo dados | **Corrigido** | `Modal` não fecha mais no clique fora; com formulário alterado, X, Esc e Cancelar pedem confirmação (Salvar, Sair sem salvar, Continuar editando). `ModalGuard.test.jsx` |
| Seleção de joias no atendimento | **Corrigido** | a lista usava variáveis CSS inexistentes (ficava transparente) e, dentro do modal, não recebia clique (Radix); agora monta dentro do diálogo, com fundo, e no celular vira folha inferior com campo de busca próprio. `SmartCombobox.test.jsx` |
| Cargo Financeiro exigia permissões manuais | **Corrigido** | o backend devolve `permissions` resolvidas no login/refresh (cargo ou perfil + exceções) e o frontend usa essa lista; Financeiro ganhou relatórios completos e cupons no padrão. `rbac.test.mjs`, `sessionPermissions.test.mjs` |
| Experiência no celular | **Corrigido (rodada 1)** | busca das listas ocupava meia tela (`flex-basis` em coluna), indicadores em coluna única, seletor de visão da agenda cortado, etapas dos formulários cortadas, abas do perfil sem quebra; viewport com `interactive-widget=resizes-content`. Validado por capturas em 360/390/430 px |
| Termos digitais presenciais e por link | **Entregue** | ver seção 3 |

Pendência operacional: as migrations de produção não são aplicadas pelo deploy. Depois de publicar, rode o workflow "Aplicar migrations em produção" (inclui a `0037`, as `0038`–`0042` de 01/10 e a `0043` da revisão de 06/10).

## 8. Ajustes de 22/09/2026 (commit `fdde35fd`)

| Item | Situação | Evidência |
| --- | --- | --- |
| Editar item de estoque sem fornecedor respondia `500` | **Corrigido** | o editor reenvia `supplier_id: null`, que virava `0` e violava a chave estrangeira; `foreignKeyValue()` em `routes/jewelry.js` grava vazio, zero ou valor não numérico como `NULL` na criação e na edição. Regressão em `crud.test.mjs` |
| Ruído na central de erros | **Corrigido** | `lib/errorReporter.js` descarta "ResizeObserver loop…"; falha de import dinâmico (chunk defasado por deploy) vai como aviso e recarrega o app uma vez (`reloadOnceForStaleChunk`, 60 s de espera contra laço), também pelo `AppErrorBoundary`; falha de rede do visitante vai como aviso. `errorReporter.test.js` |

## 9. Entrega de 01/10/2026 — agendamento, descontos, ajustes, biossegurança e comissões

| Item | Situação | Evidência |
| --- | --- | --- |
| Janela "Novo Agendamento" e "Detalhes do Agendamento" maiores | **Entregue** | `Modal size="workspace"` (`components/common/Crud.jsx`), única exceção à largura padrão; `styles/appointment-workspace.css` ocupa quase toda a altura no desktop e mantém tela cheia no celular |
| Desconto manual em agendamentos e vendas | **Entregue** | migrations `0038`/`0039`; `discount_value` segue como desconto total (cupom + manual); permissões `appointments.apply_discount` e `sales.apply_discount`; prévia oficial `POST /api/appointments/financial-preview` e cotação `POST /api/sales-orders/quote` com o mesmo cálculo da gravação; desconto rateado por item na venda e devolução pelo líquido |
| Ajuste de valor (acréscimo/abatimento) na finalização | **Entregue** | tabela `appointment_value_adjustments` (motivo, autor, data, líquido antes/depois, anulação com motivo, idempotência); `routes/appointmentValueAdjustments.js`; permissão `appointments.edit_final_value` (+ `finance.edit` após atendido) |
| Indicador químico por procedimento, com foto da etiqueta | **Entregue** | migration `0040`; `routes/chemicalIndicators.js`; foto em arquivo privado (`chemical_indicator`, exige `clinical_files.view`); histórico no atendimento e no perfil do cliente; relatório `chemical_indicators` |
| Comissões por profissional | **Entregue** | migration `0041`: regras por profissional (padrão de serviço, por serviço, produtos/joias; percentual ou valor fixo) e lançamentos imutáveis `commission_entries` gravados na finalização com bruto, desconto, ajuste e base rateados; `routes/commissions.js`; seção "Comissão" no cadastro do profissional e extrato em Financeiro → Comissões; plano Studio (`commissions`) |
| Central de Relatórios revisada | **Entregue** | comissões, profissionais, atendimentos, vendas, financeiro, serviços, pagamentos, cancelamentos e biossegurança reescritos sobre as fontes corretas; novos `chemical_indicators` e `value_adjustments`; exportação assíncrona com as mesmas permissões da tela; períodos em America/Sao_Paulo |
| Correções de integridade encontradas na revisão | **Entregue** | itens do agendamento com identidade estável (antes eram fundidos em um só); sinal não é mais apagado/recriado a cada salvamento; crédito aplicado entra no teto da finalização; ledger com mapeamento explícito de status; CSV financeiro sem dupla contagem; finalizar exige `appointments.finalize` |
| Segurança | **Entregue** | `/api/booking/config` e `/api/options` não expõem mais comissão, e-mail e telefone de profissionais; pedido/agendamento público não sobrescreve nem devolve dados de cliente existente; cupom público com contexto fechado |

Validação em 01/10/2026: 377/377 testes de backend nos 38 arquivos afetados, 304/304 testes de componentes e 65/65 unitários do frontend, typecheck e build aprovados. Não houve validação em navegador real.

**Pendências desta entrega:** P-05 a P-08, em [Pendências abertas](#pendências-abertas).

## 10. Ajustes do cliente de 06/10/2026 — itens 2 a 5

- **Responsividade:** tabelas compartilhadas usam larguras legíveis e rolagem horizontal contida no desktop; no celular viram cards com rótulo/valor. Relatórios empilham campos, exportações se reorganizam em duas colunas, controles de toque têm 44px e campos usam 16px. Abrange telas que usam `DataView`, além dos controles e modais compartilhados.
- **Filtros e contagem:** relatórios não reaplicam datas/IDs em campos ausentes da resposta; busca e ordenação dos relatórios agregados passam pela API e também pelas exportações. Relatórios paginados usam a mesma consulta filtrada na lista, contagem e totais de comissões/ajustes. Página fora do conjunto é corrigida. Limpar datas remove os limites; período invertido responde `400`.
- **Agenda e Financeiro:** busca literal sem acentos; Agenda busca cliente, telefone, procedimento, profissional, serviço e joia. Ledger admite filtros por cliente/profissional/origem e `date_field=due_date`; Contas a pagar/receber usam vencimento na consulta e na lista, evitando filtrar competência na API e vencimento na tela.
- **Origem dos recebíveis:** listagem e detalhes identificam atendimento/venda, cliente, data/hora, profissional e procedimento. Detalhes incluem itens congelados da execução concluída, pagamentos com status, parcelas, total da operação, sinal confirmado, outros recebimentos, crédito e restante. Links `/app/agenda?appointment=<id>` e `/app/vendas?sale=<id>` abrem o registro específico, respeitando o acesso da tela. Redução de parcela não é tratada como recebimento. Lançamento manual permanece identificado como manual.
- **Validação:** suíte backend completa 715/715, oito regressões específicas após ajustes finais, frontend 65+308 testes, tipos/build e lint explícito. O teste de exportações lê CSV, TXT, XLSX e os streams de texto do PDF e confere o conjunto filtrado. Sessões de navegador de teste: Chromium em 320/360/390/430/768/1024/1366/1920px e WebKit em 320/375/390/430/768px, 69 verificações de relatórios, filtros, recebíveis, Agenda, menus, formulário e abertura dos registros específicos de origem. Usa componentes reais com respostas fictícias da API; não equivale a homologação em iPhone físico nem a uma revisão de todos os fluxos particulares de cada tela.

Capturas e evidências em `outputs/responsividade-filtros-origens-2026-10-06/`. Não exige migration nova. As pendências P-05 a P-07 continuam independentes desta entrega: detalhar recebimento não altera a política de baixa/faturamento nem permissões de arquivos clínicos. P-08 continua aberta para o fluxo integral da entrega de 01/10; a rodada acima cobre o recorte responsivo solicitado.

### Revisão de sinal, Dashboard e rastreabilidade — 06/10/2026 (itens 6–10)

- **Sinal real:** campo manual existente passa a ter orientação explícita sobre o recebido. `deposit_expected_value` preserva a expectativa separadamente; `deposit_received_value` da lista/relatório soma só pagamentos pagos/confirmados. Expectativas antigas desconhecidas permanecem nulas. Zero configurado no serviço público não vira automaticamente R$ 25.
- **Conferência e finalização:** valor editado substitui o sinal na prévia; o pagamento mantém identidade e a alteração registra autor, motivo e antes/depois nas duas auditorias. O pagamento padrão do fechamento usa o saldo recém-gravado pelo backend, mesmo se o clique anteceder a prévia. Atendimento já encerrado mantém as correções financeiras no Financeiro.
- **Dashboard:** próximo horário em São Paulo, aceitando HH:mm e HH:mm:ss; exclui horários passados, cancelados, concluídos, remarcados, recusados, ausentes e já em atendimento. A contagem acompanha o relógio, consulta novamente no horário, a cada 30 segundos enquanto visível e ao voltar ao navegador. Criação, alteração e conclusão invalidam os módulos dependentes.
- **Rastreabilidade financeira:** P-05/P-06 corrigidas abaixo. Baixas de recebíveis alimentam caixa e saldo da origem sem espelho duplicado; pagamentos confirmados têm o mesmo tratamento nas séries e totais. Confirmação online usa data civil da clínica, inclusive após 21h.
- **Toque:** listas transacionais de pagamentos, compras, vendas e parcelas usam uma coluna no celular. O template inline de desktop não bloqueia a adaptação móvel. A ancoragem de rolagem fica desativada no modal de agendamento para evitar saltos durante o recálculo.
- **Validação:** regressões de sinais R$ 10/25/60, alteração antes de finalizar, auditoria, baixas repetidas/parciais/totais, gateway, comparação Dashboard/SQL e paridade de exportações; testes de frontend e navegadores com API/banco reais. Roteiro, números finais e limites em [RELATORIO.md](../outputs/sinal-dashboard-rastreabilidade-2026-10-06/RELATORIO.md).

Esta rodada exige a migration tenant `0043_deposit_expectation.sql`. Código e documentação foram atualizados localmente; publicação e migration de produção não foram executadas. WebKit em tamanho de iPhone não substitui a homologação em aparelho físico.

## 11. Execução de 09/10/2026 — campos, catálogo e finalização

- **Edição:** rascunhos numéricos mantêm o texto, inclusive vazio, em Agenda,
  pagamentos, vendas, compras, estoque, automações, conteúdo, catálogo
  administrativo e coordenadas de imagem. Cálculos derivados não reescrevem o
  campo. Valores monetários aceitam centavos; quantidade e parcelas continuam
  exigindo inteiros válidos no salvamento.
- **Máscaras e cursor:** CPF/CNPJ, telefone, CEP e contatos dos cadastros e
  formulários públicos são formatados ao sair do campo; exclusão e seleção
  durante a edição preservam o texto/cursor. Normalização e validação continuam
  no envio. Campos obrigatórios podem ser apagados, mas não salvos inválidos.
- **Respostas assíncronas:** consultas de comunicações e atualizações de opções,
  serviços ou do mesmo agendamento não substituem rascunhos editados. Trocar de
  agendamento inicializa os dados da nova origem.
- **Limpeza persistida:** mensagens e observações de pós-atendimento, motivo de
  bloqueio, datas/vínculos da lista de espera, opcionais financeiros e
  observações do fechamento distinguem campo omitido de campo enviado vazio.
  Bloqueios preservam duração/intervalo omitidos e removem valores explicitamente
  apagados; zero de intervalo permanece zero.
- **Agenda e itens:** edição de procedimentos/joias permanece no atendimento;
  linhas mantêm identidade ao trocar itens e formas de pagamento. Controles de
  período têm posicionamento explícito no celular; navegação fixa é desativada
  em orientação horizontal de pouca altura.
- **Pagamentos:** divisão existente foi completada com resumo recebido/pendente,
  métodos de transferência e outra forma, validação de centavos, parcelas,
  taxas, status e teto da soma. Sinal anterior continua separado. Refechamento
  mantém os pagamentos sem duplicar receitas. Parcela de cartão é metadata do
  recebimento manual; não confirma uma transação externa nem calcula juros.
- **Migration nova:** `0044_pending_payment_received_at.sql` permite data de
  recebimento nula para pagamento pendente; preserva todas as datas históricas.
  Baseline atualizado para novas clínicas. A migration não foi aplicada em
  produção e deve acompanhar a publicação futura (junto da `0043` se pendente).
- **Catálogo:** grade compacta com duas colunas em celulares testados, mantendo
  paleta/fontes configuradas; todos os publicados, inclusive esgotados, têm
  acesso pela listagem completa, complementando vitrines curadas quando preciso.
  Arquivados e ocultos continuam excluídos. Links de contato/compartilhamento
  identificam clínica, produto e variação e preservam filtros explícitos.
  Detalhes, produtos relacionados e carrinho foram corrigidos; preços zero
  explícitos não são substituídos pelo preço do produto-base.

Evidências de catálogo em
[`outputs/catalogo-execucao-2026-10-09/RELATORIO.md`](../outputs/catalogo-execucao-2026-10-09/RELATORIO.md).
O teste integrado de edição/finalização está em
[`outputs/melhorias-2026-10-09/browser-validation.test.mjs`](../outputs/melhorias-2026-10-09/browser-validation.test.mjs),
com componentes reais, login real, API e PostgreSQL descartáveis. Os testes de
catálogo no navegador usam respostas fictícias; a regressão HTTP
`catalogVisibility.test.mjs` prova exibição pública do esgotado, recusa de compra,
ausência de custo privado e ocultação após despublicação com banco real.

Não houve teste em iPhone físico, chamada externa à operadora, commit ou deploy.
A matriz automatizada cobre os cenários descritos; não certifica individualmente
todos os campos e todos os fluxos em aparelhos físicos.

Validação consolidada de 09/10: **734/734 testes backend**, em banco
descartável; **68/68 unitários e 329/329 componentes frontend** (39 arquivos
Vitest), typecheck de backend/frontend e build aprovados. Biome explícito sobre
arquivos alterados/novos passou sem erros, com avisos de hooks e outros padrões.
**90 verificações** em dez cenários Chromium/WebKit com API/banco
reais (320×844, 390×844, 768×1024, 1366×768 e 844×390 em cada navegador).
Conferida em SQL a quitação de R$ 145 por sinal R$ 25 + Pix R$ 50 + cartão R$ 70,
com uma única linha de sinal, três recebimentos e saldo zero. Uma notificação
ResizeObserver em WebKit foi classificada como o ruído já tratado pela central
de erros; nenhum outro erro de aplicação foi aceito pelo teste.

## 12. Materiais de consumo e catálogo — 13/10/2026

O cadastro unificado de materiais foi preservado. Compras deixou de excluir
itens simultaneamente vendáveis e usáveis em procedimento, e passou a preservar
a variação que recebe estoque. A aba de materiais oferece “Novo material” com
defaults próprios, campos de saldo/custo/mínimo e fornecedor vinculado, usando
o mesmo editor. Categorias continuam no gerenciador existente. A API valida os
vínculos da compra no schema do tenant antes de gravar.

O catálogo ganhou cartões com imagens proporcionais, nomes em duas linhas,
resumo técnico comum e contagem de variações ativas. Características completas
permanecem nos detalhes. Cabeçalho/categorias ficaram compactos; “Todos” permite
limpar o filtro e “Ver todos” aponta à listagem completa. Esgotados continuam
visíveis e consultáveis. Pix/parcelamento fixos sem configuração foram removidos.
Fonte, identidade, publicação, favoritos e carrinho continuam vinculados à loja.

Não exige migration nova. Implementação, testes, capturas e limitações em
[`outputs/materiais-catalogo-2026-10-13/RELATORIO.md`](../outputs/materiais-catalogo-2026-10-13/RELATORIO.md).
Validação: 737 testes backend e 68+337 frontend aprovados, tipos/build aprovados
e matriz Chromium/WebKit em 320/390/430/768/1366px com API/banco descartáveis.
As três referências visuais citadas no texto não foram recebidas; não foi feita
comparação visual com elas. Não houve teste em iPhone físico ou deploy.

## 13. Compras, reposições e despesas operacionais — 19/10/2026

- Categorias padrão persistidas pela migration `0045`, em cada tenant, com uso
  separado para compras, despesas ou ambos. Categorias financeiras continuam
  independentes das categorias dos itens de estoque. Os nomes dos lançamentos
  antigos permanecem como histórico, inclusive depois de renomear/desativar uma
  categoria; filtros incluem os nomes usados. Não há exclusão física de categoria
  financeira pela API.
- Estoque oferece categorias de materiais de consumo, perfuração, biossegurança,
  limpeza, EPIs, embalagens, equipamentos e outros materiais. O editor distingue
  categorias de materiais e de joias; categorias personalizadas podem servir aos
  dois tipos. Categorias antigas de um item continuam visíveis ao editá-lo.
- Compras permite criar a categoria financeira no formulário, usa “Outros” quando
  omitida e mantém os fluxos existentes de NF-e, parcelas e entrada de estoque.
  A descrição opcional é separada das observações e acompanha os títulos financeiros.
  A seleção automática de variação não é mais apagada ao mudar o produto.
- Contas a pagar identifica o fluxo de despesas operacionais e permite registrar
  uma despesa já paga, com data de pagamento, ou pendente. Categoria e fornecedor
  são opcionais; a categoria omitida usa “Outras despesas”. Nenhum produto ou
  movimento de estoque é criado. Contas manuais com chave de idempotência voltam
  a oferecer edição. Os dois fluxos possuem atalhos entre si.
- O seletor permite trocar de categoria após criar uma nova e mostra erros de
  criação. Totais e parcelas foram ajustados para telas estreitas. O razão e o
  relatório de lançamentos financeiros aceitam filtro de categoria.

Evidências e validação em
[`outputs/compras-despesas-2026-10-19/RELATORIO.md`](../outputs/compras-despesas-2026-10-19/RELATORIO.md).
Passaram 742 testes backend, 68 unitários e 340 componentes frontend, tipos/build
e seis cenários de navegador (Chromium/WebKit, 320/390/1366 px). Após incluir a
descrição da compra, passaram novamente 16 testes backend pertinentes, nove de
componentes, tipos/build e a matriz completa de navegador.
O deploy não aplica migrations automaticamente. A `0045` foi aplicada nas quatro
clínicas existentes antes da publicação de 19/10; clínicas novas a recebem no
provisionamento. As quatro imagens da landing e a imagem do login foram recebidas,
publicadas e verificadas em desktop e celular. Evidências visuais e pacotes locais
ficam fora do Git; relatórios e testes permanecem versionados.

## 14. Agendamento online, seletor de joias e revisão do cliente — 27/10/2026

Respostas à revisão do cliente de 27/10 e à especificação "Melhoria do
agendamento online". Implementado inicialmente sobre `b6254efb`. O registro abaixo descreve a
validação local; o rollout está registrado na seção 16.

**Agendamento online (`/agendar`)**

- Etapa 1 com cartões compactos (foto, nome, preço, resumo, duração e
  "Selecionar"/"Selecionado" com ícone e `aria-pressed`, sem depender só da cor),
  busca e filtro de categoria (com mais de uma categoria) e grade de 3/2/1
  colunas. Componentes compartilhados em `components/common/ServicePresentation.jsx`.
- Etapa final com resumo (serviços com preço e duração, profissional, data,
  duração total, valores, sinal e forma, situação "sujeito à confirmação") e
  as informações completas de cada serviço selecionado em blocos recolhíveis,
  sem misturar regras entre serviços. Confirmação de leitura por serviço quando
  a clínica a exige; o termo formal continua separado e é avisado.
- Sinal exibido passou a seguir a regra do backend (soma dos sinais dos
  serviços, limitada ao total). Antes a tela mostrava só o do primeiro serviço
  e R$ 25 quando ele era zero.
- Cabeçalho com a logo da vitrine (ou a inicial), WhatsApp quando configurado e
  textos em caixa de frase ("Escolha a profissional", "Seus dados" etc.).
- Mensagem de WhatsApp e notificação à profissional listam todos os serviços
  pedidos (antes, só o primeiro). "Solicitações pendentes" mostra todos os
  serviços e a ciência registrada.

**Cadastro do procedimento** — seção "Apresentação no agendamento online"
(imagem com envio/troca/remoção e texto alternativo, descrição curta com
contador (160 recomendados, limite de 240 caracteres), avaliação prévia, confirmação de leitura), "Informações
completas para o cliente" (seções ordenáveis; "Antes do atendimento" e
"Cuidados após o atendimento" continuam gravadas em `pre_service_notes` e
`aftercare_instructions`) e "Pré-visualização" com os mesmos componentes da
página pública.
Textos existentes foram preservados: a descrição atual é a descrição completa
e o cartão usa um resumo dela enquanto não houver descrição curta.

**Migration `0052_service_public_presentation`** — `short_description`,
`image_url`, `image_alt`, `requires_evaluation`, `requires_acknowledgement` e
`public_info_sections` (JSONB) em `services`; `public_acknowledgements` em
`appointments` (serviço, hash do conteúdo exibido e data). Só adiciona colunas.

**Seletor de joias** — no computador a busca aparece no topo da lista, antes
dos filtros, recebe o foco e Esc devolve o foco ao campo; a lista abre acima do
campo quando falta espaço abaixo, em vez de cobri-lo.

**Novidades** — manifesto `2026-10-27-agendamento-online-visual` com
"Agendamento online mais visual e organizado" e "Busca de joias sempre à vista",
publicado pelo deploy.

**Validação** — testes novos `servicePresentation.test.mjs` (backend:
validação, ciência obrigatória e registrada, sinal somado,
mensagem com todos os serviços), `PublicBookingPresentation.test.jsx`,
`ServicePresentationEditor.test.jsx`, `servicePresentation.test.mjs`
(frontend) e caso novo em `SmartCombobox.test.jsx`. Capturas reais (Chrome
headless) da clínica local `qa-shots` em 1366, 820 e 390 px: etapa 1, seleção,
resumo com ciência e envio, cadastro com pré-visualização e seletor de joias em
1366×768 e 390 px, sem erros de console nem rolagem horizontal. Não houve teste
em iPhone físico.

## 15. Catálogo com categorias hierárquicas e campanhas — 27/10/2026

Evolução do catálogo existente (não é uma loja separada), implementada
inicialmente sobre `b6254efb`; o rollout está registrado na seção 16.

**Estrutura (migration `0053_catalog_categories_campaigns`)** — tabelas novas,
separadas das categorias internas do estoque (`inventory_options`) e das
financeiras: `catalog_categories` (hierarquia por `parent_id`, sem limite de
níveis, endereço único, ordem, imagem e visibilidade), `catalog_category_products`
(N:N com `jewelry_inventory`), `catalog_campaigns`, `catalog_campaign_sections`
(subcategorias da campanha) e `catalog_campaign_products`. Produtos entram só
por relacionamento: nenhum cadastro, SKU, variação, imagem ou saldo é copiado;
as chaves primárias impedem vínculo repetido. `clinic_settings.timezone` guarda
o fuso da loja (padrão `America/Sao_Paulo`).

**Categorias** — painel em Catálogo › Mais opções › Categorias da vitrine
(`/app/catalogo/categorias`): criar, editar, mover de categoria principal (sem
ciclos), reordenar, ocultar, vincular e remover produtos em lote, ver contagem
de produtos e subcategorias. Nome repetido só é recusado no mesmo nível (sem
diferenciar acento e caixa); endereço é único. A exclusão é recusada (`409`)
quando há subcategorias ou produtos — a opção é ocultar. "Criar estrutura
sugerida" cria a árvore de exemplo da especificação sem tocar no que já existe.

**Campanhas** — painel em Catálogo › Mais opções › Campanhas e coleções
(`/app/catalogo/campanhas`, feature `campaigns`): nome interno, título,
endereço, resumo, banner para computador e para celular, capa, início e fim no
horário da loja, destaque até uma data, posição (topo ou antes da lista de
produtos), prioridade, página inicial e navegação, subcategorias próprias,
produtos em lote e prévia com o mesmo layout público. Estados: rascunho,
agendada, ativa, pausada, encerrada. A entrada e a saída do ar são calculadas
pelo banco a cada leitura (`now()` contra instantes absolutos): não há
tarefa agendada nem publicação manual extra. Encerrar não apaga produtos nem
estoque; campanhas publicadas ficam no histórico e podem ser reativadas com
novo período. Avisos para campanha sem produtos ou com produtos indisponíveis.
Desconto: a campanha só aponta para uma promoção existente; o preço
promocional é calculado no servidor pelas regras de `services/promotions.js`.

**Vitrine** — com categorias comerciais cadastradas, a barra de categorias usa a
árvore (categoria inclui as subcategorias), com trilha, subcategorias, modal
"Todas as categorias" e atalhos das coleções. Sem nenhuma cadastrada, a vitrine
continua com as categorias do editor, como antes. Filtros novos de espessura,
fixação e faixa de preço (só aparecem quando há dados no cadastro), contador de
filtros ativos, "Limpar filtros", ordenações por relevância e lançamentos,
"Mostrar mais" de 24 em 24 e SKU no card. O bloco de produtos do editor passou
a respeitar a ordenação escolhida pelo visitante quando o bloco não define uma
ordem própria (antes sempre ordenava por mais recentes). Coleções aparecem na
faixa da página inicial e em `/catalogo/colecao/<endereço>`; link encerrado
mostra página própria (`GET /api/catalog/campaigns/:slug`, público).

**Validação** — `catalogCollections.test.mjs` (backend: níveis, duplicidade,
endereços, ciclos, vínculo em várias categorias sem alterar estoque/SKU,
ocultação da descendência, agendamento, vigência, pausa, encerramento
automático, reativação, fuso da loja, permissões, isolamento entre clínicas e
plano sem campanhas), `catalogNavigation.test.mjs`,
`PublicCatalogCollections.test.jsx` e `CatalogCollectionsAdmin.test.jsx`.
Capturas reais da clínica local `qa-shots` em 1366 e 390 px: vitrine, categoria,
árvore, coleção, coleção indisponível e painel, sem rolagem horizontal.

## 16. Validação e preparação da publicação — 27/10/2026

- Alterações das seções 14 e 15 versionadas em `5881f58b`.
- Suíte completa: 769 testes de backend, 77 unitários de frontend e 381
  testes de componentes aprovados. Typecheck, build, lint sem erros e
  manifesto com três anúncios de Novidades conferidos.
- Locks atualizados dentro das faixas existentes para corrigir as
  vulnerabilidades encontradas pela auditoria. Auditoria dos três projetos
  passou sem vulnerabilidades. Após instalar as versões corrigidas, typecheck,
  build e 31 regressões de backend (autenticação, migrations, apresentação dos
  serviços e coleções) passaram. Componentes testados com Vitest 4.1.12.
- Workflow [Aplicar migrations em produção](https://github.com/eduardaar/aura-clinic-piercing/actions/runs/40541866357)
  concluído com sucesso antes do envio à `main`: restore point validado,
  aplicação e verificação das migrations, recriação da API e health check do
  banco aprovado. Inclui as migrations tenant `0052` e `0053`.
- Publicação pelo workflow `CI e Deploy`, disparado pelo push na `main`,
  com validação completa antes de liberar o deploy de produção.

## 17. Finalização, Central de atenção e ações dos cadastros — 29/10/2026

- A antecedência mínima é conferida na criação e nas mudanças reais de data ou
  horário. Reenviar a data original ao preencher/finalizar um retorno passado
  não dispara a validação nem cria histórico de reagendamento. Pagamentos,
  estoque, requisitos clínicos e data original continuam preservados.
- A Central de atenção fica na janela do sininho, disponível em qualquer tela,
  com períodos Hoje/Semana/Mês, contagens completas, atualização automática e
  atalhos. O dashboard mantém sua organização anterior. Os alertas detalhados e
  financeiros continuam na janela, e os dados respeitam as permissões e o plano.
- Procedimentos e estoque separam editar, ativar/desativar e excluir
  permanentemente. A exclusão de cadastros com vínculos históricos retorna uma
  explicação, sem desativá-los silenciosamente. Alterar o status do produto não
  altera preço/saldo/publicação, e movimentações não reativam itens desativados.
- Validação local: 777 testes de backend aprovados; 77 testes unitários e 384
  testes de componentes do frontend na rodada completa, além das regressões
  adicionais dos menus e da janela do sininho. Typecheck e build aprovados;
  lint sem erros e auditoria dos três projetos sem vulnerabilidades.
- Três anúncios preparados em `backend/releases/current.json`. O workflow de
  produção publica Novidades após ativar o frontend e conferir a saúde da API
  e do banco. Não há migrations novas nesta entrega.
- Revisão visual em navegador indisponível nesta sessão; as verificações de
  interface realizadas foram automatizadas.

## 18. Horários completos e fuso das campanhas — 29/10/2026

- Calendário mensal e horários recebem todos os serviços selecionados e usam
  a duração total. Mantêm expediente, liberações, bloqueios, ocupações e as
  maiores regras de antecedência/intervalo dos serviços. Consultas antigas de
  um serviço permanecem compatíveis.
- O envio usa a disponibilidade completa. Um horário oferecido para vários
  serviços não é mais recusado pela grade do primeiro serviço; conflitos
  continuam sendo recusados antes de gravar.
- O encerramento das campanhas é exibido no fuso da loja, tanto na vitrine
  quanto na prévia administrativa. Não depende do fuso do navegador.
- As gravações de categorias e campanhas só respondem sucesso após o COMMIT.
  Isso evita ler o estado anterior em um acesso imediato e impede confirmar
  uma operação cuja gravação falhou. Regressões com confirmação adiada e falha
  de COMMIT em `transactionalJson.test.mjs`.
- Os campos "Conta ou caixa" explicam onde o dinheiro entra ou sai. Isso não
  cria controle de saldos bancários ou abertura/fechamento de caixa físico.
- Validação local completa: 779 testes do servidor, 77 unitários e 391 de
  componentes do frontend aprovados. Inclui dois serviços de 75 minutos em uma
  janela de 60 minutos, envio de horário intermediário, bloqueio de conflito
  antes de cadastrar a cliente, vínculos da profissional e datas de campanha
  em São Paulo e Tóquio. Tipos e build aprovados, lint sem erros (91 avisos
  existentes) e auditoria dos três projetos sem vulnerabilidades. O workflow
  repete as verificações antes da publicação. Sem migrations novas.
- Após o ajuste transacional, 11 testes direcionados de campanhas,
  disponibilidade e resposta após COMMIT passaram também em Node 20 e UTC,
  incluindo três novas regressões do envio da resposta HTTP.
- Aguardam resposta do cliente: desenho de compras, saldos por conta/caixa,
  repasse de taxas e tabelas reais das maquininhas, visibilidade de preços,
  abrangência da capitalização, fotos/textos e critério de "Mais vendidos".
  O bloco "Mais desejadas" mantém o comportamento anterior até essa definição.

## 19. Contas, embalagens, cartão e catálogo — 30/10/2026

- **Contas e caixa:** Financeiro → Caixa permite cadastrar bancos, dinheiro físico,
  carteiras e saldo na operadora, com saldo inicial datado, histórico paginado,
  transferências, ajustes e estorno por novo registro. O histórico não é apagado.
  Pagamentos e recebimentos efetivos alimentam o saldo; títulos pendentes ficam
  fora. Valores anteriores à data inicial não são somados novamente.
- **Identificação das origens:** os pagamentos existentes sem conta ficam em
  “A identificar”. Associar uma conta não cria nova receita/despesa. Recebimentos
  parciais podem usar contas diferentes; a linha agregada da operação não é
  contada novamente. Para dinheiro ainda com a maquininha, use “Saldo na operadora”
  e transfira ao banco quando receber.
- **Compras:** quantidade de embalagens × conteúdo por embalagem determina a
  entrada individual. Custo por embalagem, total pago e saldo a pagar ficam
  separados. É possível cadastrar um item na própria compra. A edição preserva
  quantidade, fator e unidade; despesas continuam sem movimentar estoque.
- **Kits:** já disponíveis no cadastro do procedimento, em “Equipe, estoque e
  operação” → “Kit de consumo”. Consumo na conclusão e estorno na reabertura
  continuam transacionais e cobertos pelos testes operacionais.
- **Cartão:** débito e crédito de 1x a 12x por versão de tabela. A política permite
  absorver a taxa ou repassá-la explicitamente, com total a cobrar antes de salvar.
  A taxa/sobretaxa tem histórico individual por recebimento, sem duplicar a baixa
  do título. Pagamentos antigos mantêm sua tabela e seus valores.
- **Referência InfinitePay:** carregamento opcional, sem salvar automaticamente,
  com fonte e data de consulta: [tabela oficial](https://www.infinitepay.io/taxas),
  30/10/2026, Maquininha/InfiniteTap, D+1, até R$ 20 mil/mês, Visa/Mastercard.
  É necessário conferir as condições do contrato antes de usar; não houve teste
  de uma cobrança real na maquininha.
- **Catálogo:** “Mais vendidos” usa unidades vendidas nos últimos 30 dias, com
  dedução de devoluções e exclusão de cancelados/estornados. Destacar manualmente
  não altera o ranking; campanhas e categorias editáveis, como Halloween,
  continuam separadas. Não foi criada restrição geral de preços a profissionais.
- **Textos:** removida a transformação visual forçada em maiúsculas nas páginas
  internas, autenticação, landing page, catálogo e agenda. Dados cadastrados,
  marcas, siglas e SKUs não são reescritos automaticamente.
- **Validação:** 789 testes de backend, 77 unitários e 399 de componentes aprovados;
  typecheck, lint sem erros, build e auditoria sem vulnerabilidades. A tentativa
  de inspeção visual foi encerrada pelo Computer Use
  por não conseguir identificar a URL do navegador; não há homologação visual
  manual desta entrega.

## 20. Regressões de estoque e catálogo — 03/11/2026

- **Ordenação pública:** “Lançamentos”, preço, nome e demais opções do visitante
  prevalecem sobre a ordenação salva no bloco da grade. As seleções e os
  carrosséis continuam usando a configuração do editor. Ordenar não remove os
  produtos comuns e mantém os filtros ativos.
  No celular, a área de filtros e ordenação deixa de ser escondida pelo CSS.
- **Preservação do cadastro:** editar somente selo, nome, observação ou publicação
  não recalcula nem zera os preços/custos do produto principal. Variações, saldos,
  SKU e imagens são conferidos também diretamente no banco pelos testes.
- **Mínimo e alertas:** o mínimo inclui o próprio limite. Com mínimo 5, estoque
  de 1 a 5 é crítico, de 6 a 10 é baixo, acima de 10 é disponível; zero é esgotado.
  A interface passa a distinguir “Baixo estoque” de “Crítico” e oferece filtro
  próprio. Mínimo zero é preservado ao cadastrar, abrir a edição e movimentar.
- **Variações inativas:** regravar `is_active: 0` não reativa uma variação nem
  soma seu saldo ao estoque público.
- **Publicação:** checkout público exige também `virtual_store_active`, alinhado
  às quatro marcas já verificadas pelo catálogo. Um produto oculto não pode
  gerar pedido público mesmo com um identificador conhecido.
- **Bateria repetível:** `npm run test:inventory-catalog`; executor local seguro
  `npm --prefix backend run test:isolated`, com banco temporário, credenciais
  externas desligadas e log individual. Guia em [GUIA-DEV.md](./GUIA-DEV.md).
- **Validação automática:** 808 testes backend em banco descartável, 77 unitários
  e 417 componentes frontend aprovados. O recorte novo contém 19 testes backend
  e 18 de componentes, incluindo persistência, rollback, saídas concorrentes,
  reposição, variantes zeradas/inativas, imagens, selos, filtros e ordenação.
- **Navegador real:** Chromium e WebKit em 390 e 1366 px, com API e banco
  temporários: lançamento editado pela interface, persistência de preço/saldo,
  ordenação após recarga, preço combinado, esgotamento e reposição. Quatro
  combinações aprovadas, sem exceções de JavaScript ou rolagem horizontal.
- **Preparação do deploy:** auditoria de dependências identificou os avisos
  `GHSA-g3hv-75wg-m249` e `GHSA-3g3m-2fjr-6pw4` na cadeia de exportação de
  planilhas. Overrides restritos ao ExcelJS usam `minimatch 11.0.4`,
  `glob 14.0.3` e `unzipper 0.12.3`, mantendo o Archiver 5 compatível com seus
  streams. ZIP por glob/diretório e XLSX por streaming têm duas regressões
  adicionais em `spreadsheetArchives.test.mjs`. Os 35 testes de relatórios e
  arquivos passaram com as dependências finais; auditoria das três árvores limpa.

Relatório e teste de navegador em
[outputs/estoque-catalogo-2026-11-03](../outputs/estoque-catalogo-2026-11-03/RELATORIO.md).
Os testes não alteram registros de produção. A publicação desta revisão deve
ser conferida no workflow “CI e Deploy” da `main`.

## 21. Investigação da base de produção e agendamento — 03/11/2026

- **Cópia preservada:** backup completo posterior ao deploy, às 09:01 de São
  Paulo, restaurado no banco local somente leitura
  `aura_prod_snapshot_20261103_090109`. Simulações em
  `aura_prod_investigation_20261103`, com credenciais externas e workers
  desativados. Arquivos brutos e detalhes ficam em `backend/backups/`, fora do Git.
- **Avaliação:** o serviço atual 19 está ativo e vinculado aos dois
  profissionais. Os antigos 8 e 17 estão desativados. Links antigos e o efeito
  que apagava a profissional antes de carregar a configuração explicam caminhos
  reproduzidos de erro; não foi atribuído todo relato a uma causa única.
- **Correções da release:** preservação da seleção durante carregamento, recuperação
  de links inválidos, tentativa após falha de rede, retorno à escolha de horário
  após conflito, explicação para serviços sem profissional em comum e
  serialização de pedidos públicos concorrentes/idempotentes.
- **Fuso:** produção confirmada em UTC. A disponibilidade e a antecedência
  interpretavam horários da clínica como horários do servidor. Ambas usam agora
  o horário de São Paulo, com regressões em UTC/São Paulo/Tóquio.
- **Estoque real:** 143 produtos, 215 variações (214 ativas), 418 unidades,
  sem saldo negativo ou diferença de quantidade pai × variações. Há seis
  produtos não arquivados com publicação parcial, 31 vendáveis com alguma
  variação sem preço e dois publicados com preço zero. Dez pais arquivados têm
  preço zerado, com preço preservado nas variações. Nenhum saldo ou preço real
  foi reescrito.
- **Configuração operacional:** liberação pública da Eduarda termina em 30/11;
  o curso de 840 minutos não cabe nas janelas cadastradas; um bloqueio de dia
  inteiro cobre 21–28/11. Essas escolhas dependem da clínica e não foram alteradas.
- **Navegadores:** Chromium e WebKit em 390/1366 px usando a cópia real,
  incluindo envio de avaliação, falha de rede, links antigos, troca de
  profissional e as seis etapas até o resumo. Quatro combinações aprovadas.
- **Verificação:** suíte backend 815/815, frontend 77 unitários + 424 componentes,
  tipos/build e lint aprovados. Após mover a resolução da cliente para dentro da
  transação, mais 25 regressões de concorrência/transação passaram, conferindo
  também que o reenvio não cria uma segunda ficha de cliente.

Relatório, limites e reprodução em
[RELATORIO.md](../outputs/investigacao-producao-2026-11-03/RELATORIO.md).
Sem migration nova. Release `2026-11-03-recuperacao-do-agendamento-online`,
encaminhada para publicação pelo workflow CI e Deploy no push para `main`.

## 22. Reformulação visual da vitrine — 03/11/2026

Implementação local inspirada no HTML fornecido pelo usuário, com navegação
escura, superfícies claras, cartões padronizados e acentos dourados. Pesquisa
no cabeçalho em computador e celular, filtros laterais no computador e
recolhíveis no celular, ordenação e contagem junto aos resultados. Recolher
os filtros preserva a seleção. Grades em colunas estreitas do construtor
adaptam os filtros à largura disponível. A paleta, os conteúdos, a ordem
publicada e as fontes escolhidas pela clínica continuam sendo respeitados.
As fontes de referência estão disponíveis localmente como fallback, com suas
licenças em `frontend/public/assets/fonts/`.

O complemento sobre categorias dinâmicas e campanhas foi confrontado com a
implementação existente: gestão administrativa, hierarquia com vários níveis,
associação de produtos sem duplicação, vigência no fuso da loja, proteção de
exclusão, permissões e isolamento já são fornecidos por `catalogCollections`.
Esta rodada reutiliza essas estruturas; não cria tabelas, campanhas, produtos
ou condições comerciais fixas e não altera estoque nem SKUs.

Validação: **77 testes unitários e 426 de componentes** no frontend completo;
**31 testes de integração** em banco descartável, cobrindo coleções,
publicação, visibilidade e preservação do estoque. Depois do ajuste final da
pesquisa móvel e dos rótulos, **36 regressões públicas** foram reexecutadas.
Tipos do frontend e build aprovados. Novidades preparadas no manifesto de
release, para publicação pelo fluxo de deploy existente.

**Limite:** a ferramenta de navegação bloqueou o acesso ao Chrome por não
conseguir determinar a URL atual no Windows. A revisão visual em navegador
real ainda está pendente; testes de componentes não comprovam a aparência
final em diferentes telas. A página e a API da cópia local responderam com
sucesso. Esta rodada não foi publicada em produção.

## 23. Tipografia e template Boutique — 03/11/2026

O catálogo agora resolve as fontes oferecidas pelo editor com pilhas completas.
`Inter` e `Playfair Display` passaram a ser servidas localmente, além de
`Cormorant Garamond` e `Plus Jakarta Sans`. Arquivos e pesos variáveis foram
conferidos com Fontkit, incluindo glifos acentuados de português. O fallback
de uma família de corpo desconhecida é sem serifa.

O template Boutique é selecionável em Aparência e possui uma composição própria:
faixa institucional, cabeçalho com pesquisa, navegação escura em largura total,
destaque principal com os banners publicados, régua de orientação, categorias
com fotos dos cadastros, campanhas ativas, uma grade filtrável e rodapé com
informações reais do estúdio. Mantém as rotas de detalhes, favoritos, compra
e agendamento. As flags do tema continuam controlando a exibição das ações.
Os templates anteriores e seus layouts personalizados permanecem disponíveis.

Há dois testes novos de componente para a composição única, filtros, flags e
troca de banners, além de dois unitários para fallback e presença dos arquivos
de fonte. Frontend completo: **79 unitários e 428 componentes** aprovados;
tipos, build e lint também aprovados. A ferramenta de controle do navegador
continuou bloqueada por não identificar a URL do Chrome no Windows; não foi
possível realizar conferência visual em navegador nesta sessão.

## 24. Boutique configurável por clínica e celular — 03/11/2026

**Entregue no código:** o template deixa de depender de textos comerciais,
listas de benefícios e composição fixos. Em **Catálogo → Componentes da
página**, cada clínica edita os componentes e suas opções usando
`settings.boutique_config`. O contrato puro compartilhado gera os campos do
editor e valida os dados no servidor; revisões anteriores recebem os padrões.

- Ordem e visibilidade de destaque, benefícios, categorias, campanhas,
  produtos, integrações e rodapé; múltiplos conteúdos com texto/imagem/botão.
- Faixa, pesquisa, menu, contatos, composição do banner, categorias com fotos,
  filtros, ordenação, paginação e informações/ações dos cartões configuráveis.
- Detalhes do produto com opções de apresentação e contato vinculado à marca
  da clínica, substituindo o texto fixo “Falar com a Aura”.
- Rodapé com colunas e links editáveis, respeitando os dados e a aparência
  existentes; cores por componente, medidas e tipografia configuráveis.
- Colunas específicas para computador/tablet/celular, filtros recolhíveis,
  menu com rolagem horizontal e destaque empilhado ou sobreposto no celular.
  Cabeçalho mede sua altura para não cobrir os destinos de links internos.
- Rascunho separado da publicação e isolamento entre clínicas verificados
  por integração. URLs executáveis, cores inválidas, medidas fora dos limites
  e componentes centrais duplicados são rejeitados antes da gravação.

**Evidências:** `catalogBoutiqueConfig.test.mjs`,
`catalogBoutiquePersistence.test.mjs`, `catalogPublishChecklist.test.mjs`,
`CatalogBoutiqueEditor.test.jsx` e `PublicCatalogCollections.test.jsx`.
Tipos, lint e build aprovados. Frontend: 79 testes unitários e 433 testes de
componentes. As verificações específicas do backend passaram em banco local
descartável. A conferência visual em navegador/mobile continua **não validada**
nesta sessão: o host de automação de navegador estava indisponível.

Referência de operação e contrato: [CATALOGO-BUILDER.md](./CATALOGO-BUILDER.md).

**Correção do topo dos detalhes (03/11):** o selo de disponibilidade herdava
`position: absolute` de `.catalog-product-badge` sem um contêiner posicionado,
aparecendo no topo da página. O detalhe agora usa selo próprio em fluxo normal
e estilos de cabeçalho isolados, com marca flexível e quebra de linha no celular.
Cores, fontes, largura e opções de marca/cabeçalho fixo acompanham a configuração
da clínica. Foto principal e miniaturas usam `object-fit: contain`, sem recorte.
Tipos, lint, build e os 28 testes de vitrine/detalhes passaram. Conferência visual
não realizada: o navegador de automação estava indisponível e a alternativa
Windows foi interrompida por não conseguir identificar a URL com segurança.

## Pendências abertas

### P-09 — compras e estoque precisam de alinhamento com o cliente

**Severidade: decisão de produto.** Na revisão de 27/10, o fluxo de compras em
três caminhos, a consolidação de categorias e a conversão de embalagem em
unidades foram considerados confusos para a rotina do estúdio. O cliente pediu
uma chamada antes de qualquer mudança; nada foi alterado nesta área.

### P-10 — fotos e textos dos serviços dependem da clínica

As imagens dos procedimentos não podem ser inventadas: cada clínica envia as
suas no cadastro. Até lá os cartões usam a ilustração padrão. Da mesma forma,
regras, garantias, prazos e condições só aparecem quando a clínica as
escreve; nenhum texto genérico foi criado.

### P-11 — horários do agendamento online com vários serviços

**Corrigido em 29/10/2026 (seção 18).** Datas, horários e envio consideram a
duração completa. Testes em `publicBookingMultiService.test.mjs` e regressões
do calendário e da apresentação pública.

### Decisões guardadas da execução de 09/10/2026

O escopo claro dos pedidos de campos, catálogo, agenda e pagamento dividido
foi implementado localmente sobre `a4c3cab3`. As dúvidas abaixo ficam para uma
decisão posterior, sem bloquear essas correções:

- **Juros cobrados do cliente:** definir política, limites, arredondamento e
  responsável pelas taxas. O campo existente de taxa representa retenção da
  operadora sobre o recebimento, não acréscimo ao preço do cliente.
- **Custo zero versus desconhecido:** o estoque mantém a política anterior de
  estimar custo pelo preço quando o custo vale zero. A edição aceita vazio/zero;
  mudar a interpretação contábil desses valores exige uma decisão específica.
- **Tutorial, novidades e suporte:** os anexos citam essas áreas, mas não
  especificam conteúdo, público, formato ou mudanças no fluxo de suporte.
  Os recursos existentes foram preservados; conteúdo novo não foi inventado.
- **Aparelhos e integrações reais:** homologação em iPhone físico e confirmação
  externa por operadora continuam pendentes. WebKit e registro manual não
  comprovam esses comportamentos externos.

Não houve publicação nem alteração de registros de produção nesta execução.

### P-02 — taxonomia e duplicidades do estoque (M-05)

**Severidade: média, e cresce com o volume de dados.**

Três colunas ainda controlam a publicação do mesmo produto: `is_catalog_active`, `is_published` e `virtual_store_active`. A migration `0013` fez as três nascerem em zero, mas **não** as consolidou — continuam sendo três fontes de verdade para uma pergunta só ("este produto aparece na vitrine?"). O estoque unificado (`0025`) somou uma quarta marca, `can_publish`: catálogo, agendamento e checkout públicos exigem as quatro (checkout alinhado em 03/11/2026), e o editor mostra dois controles ("Pode aparecer no catálogo" e "Visível no catálogo público").

Na mesma linha, `photo_url`, `image_url` e `gallery_urls` convivem com a tabela `product_images`.

Plano e ordem de execução em [ROADMAP-ESTOQUE-CATALOGO-AURA.md](./ROADMAP-ESTOQUE-CATALOGO-AURA.md). Até `fdde35fd`, nem o campo único de publicação nem a migração das imagens foram executados.

### P-03 — WhatsApp como produto Aura (M-04)

**Severidade: é uma decisão de produto, não um defeito.**

Hoje cada clínica configura a própria Cloud API. A carteira de créditos por clínica já existe (`services/communicationCredits.js`: franquia mensal por plano, reserva de 1 crédito antes de cada envio oficial, baixa no envio e liberação da reserva quando o envio falha), mas `POST /api/communication-credits/purchase` só registra a intenção de compra, sem cobrança. Falta o produto: cofre central da Aura, vínculo do número, compra efetiva de créditos e conciliação com o provedor.

Proposta em [PLANO-WHATSAPP-CREDITOS-AURA.md](./PLANO-WHATSAPP-CREDITOS-AURA.md) — **em revisão, sem decisão de fornecedor, preço ou lançamento.**

### P-04 — gates externos nunca exercitados

R2, Asaas e o envio SMTP estão implementados e testados localmente, mas **nunca rodaram contra o serviço externo real**. É o próximo gate antes de produção, e cada um precisa do seu próprio sandbox:

- R2: seguir o runbook de [R2.md](./R2.md) e migrar os anexos antigos;
- Asaas: sandbox próprio, com o webhook apontado e o mesmo token cadastrado nos dois lados;
- SMTP: conta real, remetente autorizado e roteiro de [SMTP.md](./SMTP.md); se o fallback Resend for mantido, domínio verificado e `EMAIL_FROM` real.

Enquanto isso não acontecer, trate qualquer afirmação sobre os três como "deve funcionar", não como "funciona".

O commit `8b00e0fe` (21/08) registra que os secrets do R2 já estavam configurados no GitHub Actions; não há no repositório registro de uso contra o bucket real.

### P-05 — baixa de recebível ligada à operação (corrigido em 06/10/2026)

`services/financeSettlement.js` mantém `payments` como fonte de caixa das operações. A baixa de um título de execução ou venda grava um pagamento vinculado por `financial_entry_id` (migration `0043`, índice único), atualiza o saldo da Agenda e os totais da execução na mesma transação. Repetir a baixa atualiza o mesmo pagamento. O ledger não espelha esse recebimento novamente e a origem não soma pagamento e título duas vezes. Vendas preservam o recebimento inicial já registrado no fechamento. Lançamentos manuais continuam sendo registros do ledger, sem fabricar cliente ou atendimento.

### P-06 — confirmação de sinal online marca qualquer sinal como pago

**Corrigido em 06/10/2026; sandbox externo continua sem homologação.**

`transitionPaymentIntent` vincula o pagamento pela chave `payment-intent:<id>`, usa o valor efetivamente cobrado e confirma somente uma linha pendente elegível. Um sinal cancelado permanece cancelado. Reenvios do mesmo intent não criam recebimentos duplicados nem reabrem atendimentos encerrados. A confirmação recalcula o sinal e o saldo na mesma transação.

### P-07 — PDF do termo assinado ainda usa a regra de acesso por papel

**Severidade: média (dado clínico).**

Em `GET /api/private-files/:filename` (`routes/uploads.js`), fotos de indicador químico, prontuário e pós-atendimento passaram a exigir `clinical_files.view`. Os arquivos com `purpose = 'digital_term'` (PDF do termo assinado, que pode conter respostas de anamnese) continuam na regra antiga: só a recepção é bloqueada. Decidir se o termo também passa a exigir `clinical_files.view`.

### P-08 — entrega de 01/10 sem validação em navegador

**Severidade: média.**

Desconto, ajustes, indicador químico, comissões e o modal ampliado passaram nos testes automáticos (seção 9), mas não foram exercitados numa tela real. Pontos a conferir: tamanho do modal em 1366×768, 1920×1080 e no celular; foco e rolagem do card do calendário; altura da lista de joias no modal amplo; item "Comissões" no menu lateral; fluxo completo agendar → desconto → ajuste → indicador → "Revisar e finalizar" → comissão no extrato. Resíduos menores conhecidos: em atendimento de agendamento público com promoção, editar os itens recalcula só o cupom e descarta a parte da promoção; a guarda de "alterações não salvas" do modal de profissional pode perguntar de novo depois que a comissão é salva.

### Resíduos do cutover de agosto

A clínica nova ainda nasce do `schema.sql` seguido das migrations (`services/tenants.js`; a `tenant/0001_baseline.sql` é só `SELECT 1`): a baseline por `pg_dump` não foi feita. Continuam também o alias de leitura `/api/procedures`, o alias `/api/services/:id/consumables` e o bloco de `consumables` no `schema.sql`. Lista com arquivo e linha na Fase 3 de [ROADMAP-LIMPEZA-LEGADO-POS-LANCAMENTO.md](./ROADMAP-LIMPEZA-LEGADO-POS-LANCAMENTO.md).

---

## O que este documento não cobre

- Preço, matriz comercial de planos e política de lançamento: são decisão de produto, e a documentação foi deliberadamente limpa deles. Não reintroduza como regra permanente sem decisão explícita.
- Roadmap. Ideias entram em [IDEIAS.md](./IDEIAS.md) no formato de descoberta, e só viram plano depois de problema, público, hipótese, custo e critério de sucesso definidos.
