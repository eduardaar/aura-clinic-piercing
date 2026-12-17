# Revisão das jornadas da Aura Clinic em 17/12/2026

Revisão local da branch `main` a partir de `69279723`. Foram conferidos o [relatório de 16/12](./RELATORIO-AGENDA-CATALOGO-2026-12-16.md), o [guia da clínica](./GUIA-HOMOLOGACAO-CLINICA-DO-ZERO.md), o [fluxo de tatuagem](./TATUADOR.md), a referência TSX fornecida e as mudanças recentes. O commit `c2a705ab` tratou da ocupação compartilhada. O `862f32c3` reuniu as mudanças de agenda, revisão clínica, estoque e catálogo. O `4366db69` atualizou dependências e o `69279723` preparou o texto das novidades. O código local ainda depende de publicação e migração por clínica.

## Da criação da conta à quitação de uma sessão

Na rodada complementar, o [teste de navegador](../backend/scripts/qa-conta-sessao-browser.mjs) criou duas clínicas independentes na tela pública de cadastro, uma em Chromium com 1366 × 900 e outra em WebKit móvel com 390 × 844. Os dois cenários passaram. A sequência usou a interface e a API local com PostgreSQL descartável. Os acessos à Tatuagem e ao Financeiro geral usaram as rotas diretas do aplicativo.

1. Seleção do plano Studio, aceite dos documentos de teste, criação da conta e entrada automática na configuração inicial.
2. Cadastro de um tatuador, busca por telefone e cadastro de cliente com nome, nascimento, e-mail e observações. A lista de profissionais agora identifica corretamente tatuadores sem especialidade preenchida.
3. Criação de projeto e sessão de R$ 200 com R$ 50 de sinal. Início da sessão e abertura da ficha com o nome do cliente preenchido.
4. Preenchimento do CPF e da avaliação de saúde, aceite, assinaturas de cliente e profissional, finalização e abertura do PDF. O cenário usa a conta administradora da clínica com o tatuador selecionado.
5. Conclusão sem indicador químico. Registro de mais R$ 100 por Pix, conferência de R$ 150 recebidos e quitação dos R$ 50 restantes em dinheiro. O Financeiro geral exibiu três registros pagos, R$ 200 recebidos e R$ 0 em aberto.
6. Conferência de **Meu plano** em período de teste. A cobrança automática estava indisponível no ambiente isolado. Não houve assinatura paga, transação bancária ou envio a provedores.

No Financeiro geral, a largura da página e o cabeçalho foram verificados também em 320, 360, 375, 390, 430, 461 e 768 px. Foi corrigido o corte no aviso de dias restantes. O navegador móvel foi emulado. O cenário não certifica aparelhos físicos nem a responsividade de todas as páginas.

### Homologação integrada pela API

O [roteiro crítico](../backend/scripts/qa-homologation-critical.mjs) inicialmente registrou 37 falhas em 118 verificações. Usava CNPJs fictícios inválidos, cadastro separado de procedimentos, rotas antigas de materiais e consultas a tabelas substituídas. Foi atualizado para os cadastros unificados, as variações e os lotes atuais, o indicador na perfuração e a execução vinculada ao financeiro.

Na repetição, passaram 125 de 125 verificações, incluindo novo login, configuração, usuários e permissões, profissionais, serviços, fornecedores, compras, estoque, agenda interna e pública, prontuário, termo, pós-atendimento, pagamentos, vendas, cancelamentos, créditos, devoluções, relatórios e conciliação. No cenário de perfuração houve uma execução, dois consumos, três retornos de pós-atendimento e R$ 80 em duas parcelas a receber. O banco não apresentou duplicidade de execução ou de chaves financeiras, saldo negativo ou lotes acima do saldo nessa clínica de teste.

## Diagnóstico e comportamento esperado

| Jornada | O que foi encontrado e corrigido |
| --- | --- |
| Tatuagem | A interface ocultava a ficha da administradora e a API recusava o acesso. A administração agora escolhe um tatuador. A conta de tatuador permanece restrita ao seu vínculo. O perfil e os nomes vêm do cadastro. O painel mostra as cinco métricas, ações da sessão, pendências, situação da ficha e compartilhamento. |
| Anamnese | O modelo anterior tinha perguntas adicionais e não oferecia envio remoto. O modelo 2 registra identificação, origem, 18 perguntas clínicas e a pergunta condicional sobre outro problema de saúde. Toda resposta positiva aciona aviso. O termo da referência é acompanhado de escolhas independentes para registro e divulgação de imagens. O sistema mantém versões assinadas e pede novo aceite ao retomar rascunho do modelo antigo. |
| Link e prontuário | O link de uso único vale por 24 horas, com token aleatório no fragmento e somente seu hash no banco. Salvar o rascunho ou gerar outro link invalida o anterior. O cliente não recebe o histórico cadastral. A resposta enviada fica bloqueada até a conferência e assinatura do profissional. A devolução para correção preserva o envio anterior. Para menores, o responsável confirma presença e assina no estúdio. O PDF pode ser aberto pelas duas abas. |
| Indicador químico | A confirmação era exigida também em tatuagem e retorno. Agora a API considera os itens salvos, a categoria registrada e o serviço do procedimento. Sem categoria, usa o nome do tipo de procedimento. Uma operação mista com perfuração exige registro ativo aprovado e confirmação antes do fechamento, inclusive por PATCH. O evento de revisão identifica o atendimento, os indicadores e o profissional. |
| Pendências | O prazo segue o horário previsto da clínica. Somente atendimentos iniciados e ainda abertos há mais de 24 horas entram no bloqueio. Uma reserva antiga sem início registrado fica fora da contagem. A API verifica o responsável e o vínculo de quem agenda. Também verifica a agenda pública, a criação de sessões, reativações e mudanças de profissional. Somente o administrador pode justificar a exceção. O evento `schedule_override` guarda usuário, data, hora, motivo, profissional, agendamento e pendências na mesma transação. A exceção vale para aquela ação. |
| Carrinho | O WhatsApp podia estar habilitado enquanto a compra pelo site escondia o carrinho. Com WhatsApp habilitado e número válido, o cliente consegue adicionar joias, ver fotos, alterar quantidades e remover itens. A API confere preço e descontos antes de liberar a mensagem. O botão abre o WhatsApp com nome, variação, quantidade, preço unitário, subtotal, descontos e total. O cliente confirma o envio. A abertura da conversa não cria venda, pagamento ou baixa de estoque. O acesso direto à compra pelo site foi preservado. |
| Banners | O editor era difícil de localizar e o ajuste de enquadramento podia sobrescrever a URL recém-enviada. Em **Catálogo → Banners**, cadastre as imagens, defina destino, ordem e ativação. Use **Abrir prévia**, **Salvar rascunho** e **Publicar**. A página pública filtra inativos. Os destinos incluem categoria, produto, promoção, campanha, WhatsApp e URL personalizada. A exclusão do último banner mantém a lista vazia. |

### Preparação das imagens

O painel mostra dimensões, proporção e orientação junto a cada envio. A referência do catálogo clássico é 1600 × 500 px no computador e 960 × 1200 px no celular. No Boutique, a sugestão segue a largura, a altura e o posicionamento do banner configurado. Use JPG, PNG ou WebP até 6 MB. Mantenha elementos importantes nos 70% centrais e escolha **Mostrar inteira** para evitar cortes. A imagem móvel é opcional e aceita enquadramento próprio.

## Cobertura da revisão

A API executou com autenticação real em PostgreSQL local descartável, com migrations e empresas de teste. A suíte de componentes usa respostas simuladas onde indicado nos testes. O teste de navegador acessa a API local por meio do Vite. Ele usa imagens de teste e bloqueia o acesso a destinos externos.

| Fluxo | Evidência |
| --- | --- |
| Preparação, usuários, serviços e permissões | [Fluxo completo da clínica](../backend/tests/flow.test.mjs), [Tatuagem](../backend/tests/tattooWorkspace.test.mjs) e testes de autorização da suíte completa. Login, perfis, vínculo, tentativas de acesso entre clínicas e entre profissionais. |
| Agenda e fechamento | [Conclusão e prazos](../backend/tests/appointmentCompletionTiming.test.mjs), [sessões e agendamento público](../backend/tests/tattooWorkspace.test.mjs) e [área de trabalho](../frontend/tests/AgendaAppointmentWorkspace.test.jsx). Perfuração em operação mista com e sem registro e confirmação, retorno sem indicador, tatuagem com ficha assinada sem indicador, bloqueio individual, pendência dentro do prazo, exceção auditada e liberação após regularização. |
| Fichas | Testes de versão anterior, menor de idade, envio inválido, link expirado, substituído, reutilizado e de outra empresa, devolução, assinatura e PDF. O [teste de navegador](../backend/scripts/qa-jornadas-browser.mjs) cobre alerta, assinatura por toque simulado e mouse, conferência, preenchimento no estúdio e reabertura pelas abas Clientes e Ficha de anamnese. |
| Vitrine e vendas | [Banners e publicação](../backend/tests/catalogCustomizationVersioning.test.mjs), [preços e promoções](../backend/tests/catalogPublicPromotions.test.mjs) e [carrinho](../frontend/tests/PublicCatalog.test.jsx). Upload, inclusão, edição, ativação, ordenação, publicação, exclusão, isolamento e histórico. Navegação e carrinho em WebKit com 390 × 844 e Chromium com 1366 × 870. Conferência dos parâmetros do link de WhatsApp. |
| Compras, consumo, estoque, contas, vendas e relatórios | Regressão automatizada em [compras](../backend/tests/purchases.test.mjs), [materiais](../backend/tests/consumablePurchases.test.mjs), [estoque](../backend/tests/inventoryCatalogRegression.test.mjs), [financeiro](../backend/tests/financeLedger.test.mjs), [relatórios](../backend/tests/reportsIntegrity.test.mjs) e fluxo da clínica. |
| Pós-atendimento, comunicações, privacidade e suporte | Regressão automatizada do fluxo da clínica, [comunicações](../backend/tests/communications.test.mjs) e suítes de permissões, privacidade e suporte. Provedores e cobranças reais ficaram fora do teste. |

### Resultado local

| Validação | Resultado |
| --- | --- |
| API com PostgreSQL descartável | 842 aprovados, sem falhas ou testes ignorados |
| Frontend | 81 testes unitários e 448 de componentes aprovados |
| Navegador com API | 1 cenário integrado aprovado em Chromium e WebKit. Inclui prévia e publicação pelo painel, destino de promoção, celular, computador e assinatura em janela de tablet de 1024 × 768 |
| Tipos, build de produção e espaços em branco no diff | Aprovados |
| Biome nos arquivos de código alterados | 55 avisos, sem erro. Há avisos de dependências de efeitos, chaves de listas e estilo |

Os registros e capturas desta rodada estão em `outputs/qa-jornadas-2026-12-17/` nesta máquina, fora do Git. As capturas usam dados fictícios e imagem de teste. Para gerar novas capturas, defina `QA_SCREENSHOTS` com o diretório de destino no teste de navegador.

Os testes focados de cadastro, webhooks e sincronização da assinatura passaram em 37 de 37 casos. Eles fazem parte da suíte de backend e foram repetidos separadamente. A sincronização usa um cliente simulado do Asaas. Os registros da rodada complementar estão nos arquivos `conta-*.log`, `criticos.log` e nas capturas `mobile-*.png` e `web-*.png` do mesmo diretório local.

### Evidências da regressão do guia

| Casos | Verificação automatizada local | Limite da evidência |
| --- | --- | --- |
| R-01 a R-03 | [Transações](../backend/tests/transactions.test.mjs), [reversões](../backend/tests/operationalReversals.test.mjs) e [compras](../backend/tests/purchases.test.mjs) cobrem venda acima do estoque, falha sem baixa parcial, repetição de fechamento e compra. | Não houve conferência manual de pontos e recebíveis para cada combinação. |
| R-04 a R-06 | [Catálogo](../frontend/tests/PublicCatalog.test.jsx), [agenda pública](../backend/tests/publicBookingConcurrency.test.mjs) e [Tatuagem](../backend/tests/tattooWorkspace.test.mjs) cobrem produto oculto, limite do saldo, pagamento repetido, colisões e bloqueios. | Conferir também a conciliação com o caixa real na homologação. |
| R-07 e R-08 | Testes de acesso, catálogo, agenda e documentos negam chamadas indevidas e separam empresas. | A abertura direta de /app/acessos em navegador autenticado como recepção ainda requer conferência manual. |
| R-09 e R-10 | [Estoque e catálogo](../backend/tests/inventoryCatalogRegression.test.mjs) cobre movimentos, variantes inativas, preservação de identificadores e remoção sem histórico. | Verificar manualmente a tentativa de venda após arquivar uma peça com histórico e a remoção de uma variação já usada. |
| R-11 | [Proteção dos modais](../frontend/tests/ModalGuard.test.jsx) cobre clique externo, X, Esc, Cancelar e edição não salva. | O teste verifica o componente compartilhado. |

Em uma base descartável separada, foram criadas a estrutura da migration 0057, uma versão assinada e uma em rascunho. A comparação de todos os campos anteriores após aplicar 0061 encontrou os dois registros intactos. Uma tentativa de alterar o documento assinado foi rejeitada pelo gatilho de imutabilidade.

### Como repetir

Com `DATABASE_URL` apontando para PostgreSQL local com permissão de criar bancos, execute na raiz do projeto.

```sh
npm --prefix backend run test:isolated
npm --prefix backend run test:isolated -- scripts/qa-homologation-critical.mjs
npm --prefix frontend test
npm run typecheck
npm run build
```

Para repetir o teste de navegador, use Playwright com Chromium e WebKit instalados. Se estiver fora do projeto, indique o caminho absoluto do módulo em `PLAYWRIGHT_MODULE`. Os caminhos de executáveis podem ser fornecidos em `CHROMIUM_BIN` e `WEBKIT_BIN`. Inicie o Vite em um terminal e rode o teste em outro.

```sh
VITE_API_URL=/api VITE_DEV_API_TARGET=http://127.0.0.1:4307 npm --prefix frontend run dev -- --port 5297 --strictPort
AURA_TEST_PORT=4307 npm --prefix backend run test:isolated -- scripts/qa-jornadas-browser.mjs
AURA_TEST_PORT=4307 npm --prefix backend run test:isolated -- scripts/qa-conta-sessao-browser.mjs
```

## Implantação e limites

1. Antes da publicação, conferir backup e versão das migrations por empresa. Aplicar a [0060](../backend/src/db/migrations/tenant/0060_clinical_review.sql) quando pendente e depois a [0061](../backend/src/db/migrations/tenant/0061_tattoo_remote.sql). A nova migration acrescenta campos, índices e tabela de devoluções. Ela preserva as versões anteriores.
2. Publicar API e frontend compatíveis. Conferir as categorias reais dos serviços, em especial retornos e trocas antigos cadastrados por engano como Piercing, e as pendências iniciadas. Conferir o telefone e os banners publicados de cada clínica.
3. Ainda falta a homologação manual completa do [guia](./GUIA-HOMOLOGACAO-CLINICA-DO-ZERO.md), inclusive os casos R-01 a R-11 com evidência individual. Confirmar a assinatura em aparelho físico, impressão e envio com a conta real da clínica. Esta revisão não alterou dados da clínica nem publicou código.
