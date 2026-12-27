# Lista de revisão (diária, semanal, mensal)

## Por quê

Lembrar de revisar o que foi estudado. A partir das aulas concluídas, o app monta checklists de
revisão por período, e a pessoa marca o que já revisou. A revisão em si acontece fora do app (é
só lembrar do conteúdo): o item é um lembrete, sem abrir a aula nem os flashcards.

## O que é

- **Três listas ligadas ao calendário** (a pessoa escolheu isso em vez de revisão espaçada por aula):
  - **Diária**: aulas concluídas **ontem**.
  - **Semanal**: aulas concluídas na **semana passada** (segunda a domingo; a semana começa na
    segunda, como em `routes/estudo.ts`).
  - **Mensal**: aulas concluídas no **mês passado**.
- **Período que passa, lista que some**: não há lista acumulada de dias pulados; a semanal e a
  mensal são a rede de segurança.
- **Agrupamento**: curso → módulo → aula. Dá para marcar a aula ou o módulo inteiro (marca todas
  as aulas dele naquela lista).
- **Onde**: no menu principal, ao lado do `PainelEstudo` (`components/Pomodoro`, em `Categorias.tsx`).
- **Sincroniza** com a conta, como o progresso.

### Escolhas minhas (podem ser corrigidas)

- A diária vale só hoje; a **semanal fica visível a semana toda** e a **mensal, o mês todo** (se
  aparecessem só na segunda ou no dia 1, abrir o app na terça faria a semana sumir sem ser vista).
- Lista vazia não aparece. Lista toda marcada fica visível, riscada, até o período acabar.
- Conta toda aula com `progress.completed = 1`, manual ou automática (`auto_completed`).
- O dia da conclusão é o **dia local** de `completed_at` (que está em UTC), com o `diaLocal` de `estudo.ts`.
- Todas as categorias juntas (as listas são globais, não filtradas pela categoria), com o curso
  dizendo de onde é cada aula.

## Abordagens

- **A. Calculada na hora, só os checks guardados (escolhida).** O servidor monta as listas a cada
  pedido a partir de `progress.completed_at`; a tabela nova `revisoes` guarda só o que foi marcado.
  Funciona com o histórico que já existe, e o "sumir" sai de graça. Custo: aula concluída de novo
  noutro dia muda de lista; aula desmarcada como concluída sai da lista.
- B. Fotografia de cada lista no começo do período: estável, mas mais código e sincronização da
  lista inteira, e o dia em que o app não abriu fica sem lista. Descartada.
- C. Só local (localStorage): não sincroniza, contra o resto do app. Descartada.

## Como (para quem constrói)

- **Schema v18** (`server/src/db/index.ts`, bloco `if (version < 18)`): tabela `revisoes`
  (`id` = hash de período+aula, `periodo` TEXT como `dia:2026-11-28`, `semana:2026-11-23` (a segunda),
  `mes:2026-11`; `lesson_id` com CASCADE; `revisada_em`; `updated_at`), com os gatilhos da `nuvem_fila`
  como as outras tabelas sincronizadas.
- **Nuvem**: tabela `revisoes` em `supabase/schema.sql` com RLS; subida e descida em
  `nuvem/sincronizar.ts`. Projeto sem a tabela (404) deixa as revisões na fila sem travar o resto,
  como os PDFs. Conflito: vence o mais recente (`updated_at`). Desmarcar = apagar a linha (ou marcar
  como desfeita, o que for mais simples na sincronização existente).
- **Rotas** (em `routes/estudo.ts` ou num `routes/revisao.ts` novo): `GET /api/revisao` devolve as
  três listas do momento (período, curso, módulo, aulas, marcada ou não); `PUT`/`DELETE` marca ou
  desmarca uma ou várias aulas de um período (o módulo manda todas as dele).
- **Interface**: `api.*` e hooks em `web/src/api`, componente novo ao lado do `PainelEstudo`,
  seguindo `docs/design.md` (sem ornamento, foco visível, teclado).
- Fica para quem constrói: o layout exato (abas Diária/Semanal/Mensal ou seções empilhadas) e os textos.

## Fora do escopo

- Revisão espaçada por aula, notificações e lembretes do sistema, revisão de PDFs e de flashcards.

## Obsidian (ida e volta)

A pessoa revisa pelo plugin **Tasks** do Obsidian: o app cria as tarefas pela **CLI oficial**
(`obsidian`, ligada em Obsidian → Configurações → Geral) e o que é marcado de um lado aparece
marcado do outro (escolha dela: ida e volta, não só ida).

- **Liga nas Configurações** (seção Obsidian, desligada por padrão: o app só escreve no cofre de quem pediu),
  com o cofre (de `obsidian vaults verbose`) e a nota (padrão `Revisões.md`).
- **Uma tarefa por módulo** em cada lista (curso sem módulo = uma tarefa pelo curso), com data final:
  ontem vence **hoje**, a semana passada no **domingo desta semana**, o mês passado no **último dia deste mês**.
  `- [ ] Revisar Curso — Módulo (3 aulas) 📅 2026-12-06 🆔 rv…`; o `🆔` (campo id do Tasks) é como o app
  reconhece a tarefa.
- **A cada minuto, e logo depois de marcar no app**, só com o Obsidian aberto (a CLI abriria o app):
  lê as tarefas da nota (`tasks path=… format=json`); para cada módulo, compara com o último estado combinado
  (`settings`): mudou no Obsidian → marca/desmarca as aulas do módulo no app; mudou no app → `task ref=…
  done|todo`. Tarefa nunca mandada → vai ao fim da nota, sob um título do período. Tarefa que a pessoa
  apagou da nota não volta.
- Módulo meio revisado no app conta como não revisado no Obsidian.
- Escolhas minhas: as datas acima, a tarefa por módulo, o título de cada período na nota, e sincronizar
  só com o Obsidian aberto.
