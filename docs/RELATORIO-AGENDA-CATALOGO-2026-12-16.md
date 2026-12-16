# Agenda, tatuagem, estoque e catálogo — 16/12/2026

Revisão local a partir de `c2a705ab`. Sem publicação ou alteração no banco da clínica.

## O que muda na operação

- **Agenda.** Todos os profissionais da mesma empresa passam a disputar o mesmo espaço, inclusive na reserva online. A validação usa a duração inteira e o intervalo configurado sob trava transacional por empresa. Um atendimento das 14h às 16h permite outro às 16h se não houver intervalo adicional. Os bloqueios pessoais continuam individuais. A interface aceita horas fracionárias e conserva minutos no banco. Na visão diária os cartões são proporcionais à duração. Cancelamentos e faltas ficam acessíveis em Horários liberados. Semana e mês são resumos.
- **Fechamento.** O registro de início distingue um serviço realizado de uma reserva antiga. O prazo de 24 horas conta do início previsto no horário da clínica. A lista mostra pendências e responsáveis conforme o perfil. O servidor confere o profissional vinculado à conta e o da reserva, incluindo tentativas diretas e reativações. Uma pendência vencida retira a disponibilidade pública desse profissional. Fechar a última libera a agenda. Um atendimento que nunca foi marcado como iniciado exige conferência operacional.
- **Indicador.** O fechamento exige registro ativo aprovado e confirmação explícita. A auditoria guarda os identificadores revisados. A agenda permite câmera ou arquivo, ajuste de margens e zoom, prévia, acesso privado à imagem original processada pelo cofre e ao recorte. Na Tatuagem a conclusão registra a identificação do indicador e a confirmação na própria sessão.
- **Anamnese.** A ficha da sessão calcula idade no servidor e vincula o documento à clínica, cliente, atendimento e profissional. Cliente e profissional assinam no site. Até 17 anos inclusive, o responsável presente também assina e informa vínculo, nome e CPF ou RG. Há rascunho, histórico, auditoria e PDF. Fichas assinadas conservam os dados da versão coletada.
- **Revisão financeira e estoque.** A revisão permite alterar procedimentos, joias, variações e quantidades antes do pagamento. O sistema recalcula o saldo com sinal e descontos. O fluxo de baixa já existia. A revisão ampliou a rastreabilidade das saídas e o tratamento de reservas. A baixa usa os itens salvos, trava o atendimento, respeita componentes compartilhados e conserva a proteção contra repetição. A edição de itens e o fechamento são requisições distintas. Se o fechamento falhar, confira os itens já salvos antes de repetir.
- **Catálogo.** A vitrine considera a publicação da peça separadamente do saldo e usa duas colunas no celular. Peças esgotadas permitem consulta à clínica. A escolha de pedraria usa variações cadastradas e a anodização segue as opções do SKU. A apresentação dos nomes preserva os dados de cadastro. O carrinho considera também o consumo do mesmo SKU em anodizações diferentes. Finalizar pedido abre uma mensagem para o WhatsApp da empresa e mantém os itens. O cliente ainda precisa enviar a mensagem. A opção de compra no site foi mantida. A abertura da conversa não cria pagamento nem baixa estoque.
- **Banners e comunicações.** O editor de banners existente mantém imagens, destinos, ordem, ativação e publicação por clínica. O módulo de comunicações aproveita os modelos, canais e provedores existentes. Foram revistos destinatários, assunto, variáveis de joias e catálogo, atualização da fila e processamento concorrente. Regras e modelos inativos ficam fora da seleção de envios automáticos.

## Diagnóstico da busca

A lista expandia as variações com o mesmo nome de produto e aplicava o limite sobre as linhas. Isso podia repetir o título e dividir uma peça entre páginas. Não foi necessário apagar registros, fundir SKUs ou corrigir o saldo por SQL. A busca agora diferencia produto e variação e agrupa os resultados antes da paginação. Filtros e pesquisa atuam em conjunto. O fechamento do seletor ao interagir com controles em outra camada e a sincronização da entrada durante a digitação também interferiam na pesquisa. O teste de navegador reproduziu a perda do primeiro caractere e confirmou a seleção de LAB-2 após o ajuste.

## Banco e implantação

A [migration 0060](../backend/src/db/migrations/tenant/0060_clinical_review.sql) adiciona o arquivo de recorte, referências de atendimento, cliente e profissional nas movimentações, índices, data de lançamento e gatilho para novas marcações. Aplicada somente em bancos descartáveis. Antes da publicação, conferir as pendências iniciadas e as sobreposições preexistentes de cada empresa. Aplicar as migrations por clínica antes de ativar a nova API e publicar o frontend compatível.

A rotina roda na inicialização e a cada hora. Após 720 horas, remove apenas os vínculos vencidos com Lançamentos e limpa as marcações vencidas. A peça continua cadastrada com estoque e histórico. Os vínculos usam sua data de criação. Uma marcação antiga sem data conhecida recebe um ciclo de 30 dias a partir da migração.

## Validações

| Verificação | Resultado local |
| --- | --- |
| Backend com PostgreSQL temporário | 838 testes aprovados na execução completa, antes dos últimos ajustes. |
| Reexecuções em bases isoladas | 73 testes clínicos, financeiros, de comunicações e catálogo, 13 de agendamento público, 36 de fluxo e edição, 3 de comunicações e 4 de fechamento e estoque passaram. Os grupos se sobrepõem à suíte completa. |
| Frontend | 81 testes unitários e 442 de componentes e integração passaram. Depois da inclusão do cenário de cancelamento sobreposto a uma nova reserva, 38 testes focados na agenda passaram. |
| Compilação | Verificações de tipos de API e frontend e build de produção passaram. O Biome registrou 45 avisos, sem erros. |
| Navegadores com dados simulados | Chromium em 1280×850 e 393×851, WebKit em 390×844 e 844×390. Busca por SKU dentro de modal, seleção da variação, agenda, catálogo, consulta de indisponível e link de pedido. Os blocos de 30, 60, 120 e 180 minutos mediram 90, 180, 360 e 540 pixels. |

A cobertura inclui bloqueio e liberação após 24 horas, confirmação ausente, tentativas de retroceder o início, dados privados e recorte, anamnese de adultos e adolescentes de 16 e 17 anos, CPF ou RG, assinaturas e presença, permissões, isolamento de clínicas, concorrência, componentes compartilhados, saída de Lançamentos, filtros, paginação e carrinho com dois produtos. Os testes de fechamento financeiro preparam um indicador válido. Os cenários de recusa usam diretamente a API.

## Pontos de atenção

- Validar em um iPhone físico o teclado, o toque, a câmera, as assinaturas e a rotação. A simulação usa WebKit. Não houve sessão de ponta a ponta em aparelho real.
- Confirmar número, imagens e destinos de banners de cada clínica em homologação. Não foram enviados pedidos, e-mails ou mensagens reais nem efetuadas cobranças. As integrações externas dependem da configuração e de credenciais válidas.
- Conferir no primeiro uso as peças antigas com várias variações sem SKU selecionado. O profissional deve identificar a variação antes de efetuar a baixa. A consulta ao servidor reflete o saldo após a transação. Uma vitrine que já estava aberta pode precisar de atualização.
- O cofre conserva a imagem inteira processada e o recorte em arquivos separados. O processamento normaliza a imagem enviada, sem garantia de identidade binária com o arquivo da câmera.
- Não houve conferência manual de todos os produtos, relatórios históricos, destinos externos ou configurações de todas as empresas.

## Arquivos da revisão

### backend/src

- `backend/src/db/migrations/tenant/0060_clinical_review.sql`
- `backend/src/index.js`
- `backend/src/routes/appointments.js`
- `backend/src/routes/auth.js`
- `backend/src/routes/booking.js`
- `backend/src/routes/catalog.js`
- `backend/src/routes/chemicalIndicators.js`
- `backend/src/routes/notifications.js`
- `backend/src/routes/tattoo.js`
- `backend/src/services/appointmentCancellations.js`
- `backend/src/services/appointments.js`
- `backend/src/services/catalogCollections.js`
- `backend/src/services/catalogExpiration.js`
- `backend/src/services/chemicalIndicators.js`
- `backend/src/services/communications.js`
- `backend/src/services/completionReview.js`
- `backend/src/services/jewelryComposition.js`
- `backend/src/services/reports.js`
- `backend/src/services/scheduleOccupancy.js`
- `backend/src/services/sessions.js`
- `backend/src/services/tattoo.js`
- `backend/src/services/tattooAnamnesis.js`

### frontend/src

- `frontend/src/components/common/SmartCombobox.jsx`
- `frontend/src/components/common/Ui.jsx`
- `frontend/src/features/agenda/Agenda.jsx`
- `frontend/src/features/agenda/ChemicalIndicatorPanel.jsx`
- `frontend/src/features/agenda/review.css`
- `frontend/src/features/catalog/CatalogAdminFields.jsx`
- `frontend/src/features/catalog/CatalogCampaignsAdmin.jsx`
- `frontend/src/features/catalog/CatalogCategoriesAdmin.jsx`
- `frontend/src/features/catalog/catalogUtils.js`
- `frontend/src/features/communications/Communications.jsx`
- `frontend/src/features/inventory/Inventory.jsx`
- `frontend/src/features/inventory/JewelryCompositions.jsx`
- `frontend/src/features/postcare/PostCare.jsx`
- `frontend/src/features/services/Services.jsx`
- `frontend/src/features/tattoo/TattooAnamnesis.jsx`
- `frontend/src/features/tattoo/TattooDialogs.jsx`
- `frontend/src/features/tattoo/TattooWorkspace.jsx`
- `frontend/src/lib/calendarUtils.js`
- `frontend/src/lib/jewelrySearch.js`
- `frontend/src/pages/PublicExperience.jsx`
- `frontend/src/styles/catalog-boutique.css`

### backend/tests

- `backend/tests/appointmentCompletionTiming.test.mjs`
- `backend/tests/appointmentDiscountAdjustments.test.mjs`
- `backend/tests/catalogCollections.test.mjs`
- `backend/tests/chemicalIndicators.test.mjs`
- `backend/tests/commissions.test.mjs`
- `backend/tests/communications.test.mjs`
- `backend/tests/dashboard.test.mjs`
- `backend/tests/depositDashboardTraceability.test.mjs`
- `backend/tests/editableFields.test.mjs`
- `backend/tests/financialAccounts.test.mjs`
- `backend/tests/flow.test.mjs`
- `backend/tests/helpers.mjs`
- `backend/tests/jewelryComposition.test.mjs`
- `backend/tests/operationalUpgrade.test.mjs`
- `backend/tests/paginationListings.test.mjs`
- `backend/tests/publicBookingLinks.test.mjs`
- `backend/tests/reportFiltersOrigins.test.mjs`
- `backend/tests/reportsIntegrity.test.mjs`
- `backend/tests/tattooWorkspace.test.mjs`
- `backend/tests/transactions.test.mjs`

### frontend/tests

- `frontend/tests/AgendaAppointmentWorkspace.test.jsx`
- `frontend/tests/PublicCatalog.test.jsx`
- `frontend/tests/SalesDiscount.test.jsx`
- `frontend/tests/SalesDiscountSummary.test.jsx`
- `frontend/tests/SalesItemsAndStatus.test.jsx`
- `frontend/tests/SmartCombobox.test.jsx`
- `frontend/tests/appointmentWindow.test.jsx`

### docs

- `docs/ESTADO-ATUAL.md`
- `docs/README.md`
- `docs/RELATORIO-AGENDA-CATALOGO-2026-12-16.md`
- `docs/TATUADOR.md`
