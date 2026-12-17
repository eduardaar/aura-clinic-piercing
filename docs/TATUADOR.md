# Área de Tatuagem

## Primeiro acesso na Aura Clinic

1. Entre no painel com a conta administradora da clínica.
2. Abra **Agenda → Mais opções → Configurações da Agenda → Profissionais**. Clique em **Novo profissional**, preencha o nome, selecione a categoria **Tatuador** e salve com o cadastro ativo.
3. Abra **Configurações → Usuários e permissões → Novo usuário**. Informe o nome e o e-mail do tatuador, defina uma senha inicial com pelo menos 12 caracteres e selecione **Tatuador** em **Nível-base**. Em **Profissional vinculado**, escolha o cadastro criado no passo anterior e salve.
4. Passe ao tatuador o código da clínica e o e-mail cadastrado. Compartilhe a senha inicial em um canal privado. No primeiro login, ele pode trocar a senha em **Configurações → Sua conta**.
5. Em **Tatuagem → Agenda → Mais opções → Horários de trabalho**, configure os dias e o intervalo de trabalho. Na aba **Clientes**, busque pelo telefone antes de vincular ou cadastrar. Depois abra **Agenda → Nova sessão** ou crie a sessão na ficha do cliente.

A administradora também encontra **Tatuagem** no menu e pode selecionar um profissional para acompanhar sessões, abrir fichas, emitir links, conferir assinaturas e consultar recebimentos. A conta Tatuador continua restrita ao profissional vinculado.

## Fluxo entregue

- O painel mostra sessões de hoje, próximas sessões, clientes vinculados, conclusões e recebimentos no mês, saldo em aberto e horários livres.
- A agenda oferece visão diária, semanal e mensal, com sessões de duração livre, bloqueios e edição. Cada sessão pertence a um projeto do cliente e mantém horários, descrição, valores e status próprios.
- A agenda exibe os atendimentos da equipe como **Espaço ocupado**, com o nome do profissional e o intervalo. O servidor valida a ocupação na agenda interna, na Tatuagem e no agendamento online. Cancelamentos liberam o horário, e os bloqueios pessoais se aplicam ao profissional que os cadastrou.
- O telefone permite reaproveitar um cadastro da clínica. O tatuador vê o histórico das próprias sessões, pagamentos e observações. As observações são separadas por profissional.
- O sinal recebido abate o saldo da sessão. Ao concluir, informe o tempo de execução e marque o montante efetivamente recebido. O saldo em aberto gera um recebível da clínica, que pode ser baixado parcialmente pela área de Tatuagem. Cancelamentos com sinal registram a retenção ou o reembolso já realizado pela clínica.
- Abra **Anamnese do Cliente** na sessão. Confira nome, CPF, nascimento, dados clínicos e consentimento. O sistema calcula a idade. O cliente e o profissional assinam na tela. Para menores de 18 anos, informe também nome, CPF ou RG e vínculo do responsável, confirme sua presença e colha a assinatura dele. O documento assinado fica disponível no histórico.
- Registre o início do atendimento. Para concluir a sessão de tatuagem, confira a ficha assinada. O indicador químico só é obrigatório para perfuração. Depois de 24 horas do horário previsto, uma sessão iniciada e aberta bloqueia novos agendamentos daquele profissional até a regularização. O administrador pode agendar mediante justificativa registrada na auditoria. A pendência continua em aberto.

## Anamnese no estúdio ou por link

1. Em **Painel → Hoje**, abra a ficha da sessão. Também é possível usar **Agenda → sessão → Anamnese do Cliente**. Para finalizar o atendimento, use a ficha vinculada àquela sessão.
2. Em **Preenchimento no estúdio**, confira a identificação, a origem do contato, as 18 perguntas clínicas, outros problemas de saúde, o procedimento e o termo. Um “Sim” aciona um aviso de revisão. Detalhe outros problemas quando aplicável. Registre separadamente a opção de uso de imagem. Colete as assinaturas com toque ou mouse.
3. Para preenchimento remoto, use **Copiar link** na sessão ou a opção de compartilhamento dentro da ficha. Envie o link ao cliente em conversa privada. Ele expira em 24 horas e perde a validade ao ser usado, reemitido ou quando o rascunho é salvo. A página pública não mostra documentos pessoais, respostas anteriores nem notas internas.
4. Após o envio do cliente, abra **Ficha de anamnese → Continuar**. Confira as respostas e colete a assinatura do profissional. Para menores, confirme também a presença do responsável e colha a assinatura dele no estúdio. Para corrigir uma resposta enviada, devolva a ficha para novo preenchimento e gere outro link. O banco guarda o envio devolvido.
5. Consulte a versão assinada em **Ficha de anamnese** ou no histórico em **Clientes**. Use **Visualizar PDF → Abrir PDF para impressão**. Uma nova avaliação cria outra versão.

A [migration 0061](../backend/src/db/migrations/tenant/0061_tattoo_remote.sql) acrescenta os campos de compartilhamento e a tabela de devoluções. As versões assinadas permanecem com o termo e as perguntas gravados na assinatura. Ao retomar rascunhos do modelo anterior, o sistema reúne os relatos positivos de medicamentos e condições adicionais no detalhamento de outros problemas e solicita um novo aceite.

## Implementação e verificação

| Área | Arquivos e mudanças |
| --- | --- |
| Banco | [Migration 0056](../backend/src/db/migrations/tenant/0056_tattoo_workspace.sql) com categoria profissional, vínculo cliente–profissional, projetos, anamnese e campos de sessão. Os profissionais existentes recebem a categoria Body Piercer. |
| Acesso | [Usuários](../backend/src/routes/users.js), [profissionais](../backend/src/routes/professionals.js) e [middleware multi-tenant](../backend/src/middleware/withDb.js). A conta Tatuador precisa do profissional ativo vinculado e acessa somente os caminhos explicitamente liberados. O servidor usa o vínculo autenticado para determinar o profissional. |
| Operação | [Rotas](../backend/src/routes/tattoo.js) e [serviços](../backend/src/services/tattoo.js) reutilizam agendamentos, disponibilidade, pagamentos, execução e recebíveis. [Mesclagem de clientes](../backend/src/services/clientMerge.js) preserva projetos e sessões. |
| Interface | [Área de Tatuagem](../frontend/src/features/tattoo/TattooWorkspace.jsx), [formulários](../frontend/src/features/tattoo/TattooDialogs.jsx), [gestão de usuários](../frontend/src/features/access/AccessAdmin.jsx) e calendário compartilhado em [Agenda](../frontend/src/features/agenda/Agenda.jsx). |
| Testes | [Integração do perfil](../backend/tests/tattooWorkspace.test.mjs) cobre criação de usuário, isolamento entre clínicas e profissionais, compatibilidade com piercing, agenda, bloqueios, cliente compartilhado, projetos, anamnese, sinal, recebimentos parciais e mesclagem de cadastros. |

A publicação inicial da área de Tatuagem precisou das migrations correspondentes. Na época, a auditoria de dependências também exigiu atualizar o parser de XML e a dependência de glob usada nas exportações.

Na revisão local de 16/12/2026, a ocupação passou a ser compartilhada em cada clínica independentemente do valor anterior de `agenda_shared_space`. O histórico permanece intacto. Veja o [relatório e a migration 0060](./RELATORIO-AGENDA-CATALOGO-2026-12-16.md).
