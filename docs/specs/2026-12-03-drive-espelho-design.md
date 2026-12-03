# Importar do Drive com pré-visualização e pasta espelho

## Contexto

Hoje, colar o link de uma pasta grande do Drive (vários cursos dentro) cria **um curso só**, com cada
curso virando módulo, e sem revisão antes (`DriveLinkModal.tsx` → `POST /api/drive/courses` →
`createCourseFromDrive`). O lote que separa subpastas em cursos só existe para pasta local
(`routes/courses.ts:56`). O Rafael quer: (1) uma **pré-visualização** em que arruma a pasta antes de
importar, e (2) que essa organização **apareça no próprio Drive**, para quem entra com a conta já
encontrar e escolher os arquivos arrumados.

Decidido na conversa:
- **Abordagem A, pasta espelho com atalhos**: o app cria no Drive da pessoa
  `Astroflix/<Categoria>/<Curso>/<Módulo>/…` com atalhos para os originais. Escopo `drive.file`
  (não sensível, sem verificação paga). Os originais nunca são tocados. (B, mover os originais, exige
  escopo `drive` restrito e só serve a arquivos próprios; C, copiar, gasta cota do Drive.)
- **Organização em nível de pasta**: marcar o que é curso, o que é módulo e o que fica de fora,
  renomear curso e módulos, escolher a categoria. Aulas não são arrastadas individualmente.
- **Só importações novas.** Os cursos do Drive que já existem não ganham espelho (ele limpou; se
  sobrar algo, pode zerar).

Não-objetivos: mover/renomear arquivos originais; mapeamento aula a aula; espelho para cursos
antigos; espelho de cursos locais ou do Telegram.

## Como funciona (visão da pessoa)

1. Adicionar → Google Drive (link ou `SeletorDrive`) com uma pasta → abre **"Organizar antes de importar"**
   em vez de criar o curso direto.
2. O app lê a árvore de pastas (progresso "lendo N pastas…"). Sugestão inicial igual ao lote local:
   se a raiz tem vídeos soltos ou só um nível, ela é **um curso**; senão, cada subpasta direta com
   vídeos vira **curso** e as subpastas dela, **módulos**. Pasta sem vídeo nenhum fica **de fora**.
3. Em cada pasta da árvore: papel (Curso / Módulo / De fora), nome editável, contagem de vídeos e
   tamanho; no curso, a categoria (padrão: a categoria aberta). Curso não pode ficar dentro de curso.
4. "Salvar e criar no Drive": barra de progresso enquanto cria pastas e atalhos; ao fim, os cursos
   aparecem na categoria e a pasta `Astroflix` aparece no Drive dela.

## Desenho técnico

**Fonte da verdade = o espelho.** Cada curso criado aponta (`drive_folder_id`) para a pasta espelho
do curso. O `walkDrive` já resolve atalhos usando o **nome do atalho** e o **id do alvo**
(`drive/walk.ts:140-155`), então: o `rel_path` sai com os nomes que a pessoa deu, o `remote_id` é o
arquivo original (stream, download, capas, cache seguem iguais) e a árvore de módulos sai das pastas
do espelho sem mapeamento nenhum. Nada muda no player, no download nem na nuvem.

**Ligação espelho → origem**: toda pasta e atalho criados levam `appProperties`
`{ astroflixOrigem: <id original> }`. Isso torna o salvar **idempotente** (se cair no meio, rodar de
novo acha o que já existe por `appProperties has { key='astroflixOrigem' and value='…' }` dentro do
pai e não duplica) e permite o item abaixo.

**Arquivos novos na origem**: no re-escaneio do curso (`reconcileDriveCourse`, já roda ao abrir, no
máximo a cada 6 h), antes do walk, para cada pasta do espelho com `astroflixOrigem`, listar a origem
e criar atalho para o **arquivo** que ainda não tem. Subpasta nova na origem não entra sozinha
(evita guardar lista de "de fora"); chamada do construtor: registrar isso como limitação.

**Categoria refletida**: mudar o curso de categoria no app move a pasta do curso para
`Astroflix/<nova>`; renomear a categoria renomeia a pasta dela. Best-effort, em segundo plano,
falha é ignorada (não trava a UI). Só para cursos com espelho (marca `astroflixCurso`).

**Escopo**: acrescentar `https://www.googleapis.com/auth/drive.file` em `ESCOPOS` (`drive/auth.ts:5`)
e no login da conta (`nuvem/conta.ts:142`). Sessão antiga sem o escopo: ao salvar, o 403
`insufficientPermissions` vira resposta `precisa-permissao` com a URL de consentimento (mesmo padrão
do 401 com URL em `routes/drive.ts:32-59`), e a janela pede para reconectar. **Passo manual do dono:**
adicionar `drive.file` na tela de consentimento OAuth no Google Cloud Console.

## Mudanças

Servidor:
- `drive/api.ts`: `requisitar` hoje só faz GET; aceitar `method` e corpo JSON. Novos métodos no
  `ClienteDrive`: `criarPasta(nome, pai, origem)`, `criarAtalho(nome, alvoId, pai, origem)`,
  `acharPorOrigem(pai, origem)`, `mover(id, novoPai, paiAntigo)`, `renomear(id, nome)`. Mapear 403
  `insufficientPermissions` para `FalhaDrive('sem-permissao-escrita')` (`drive/tipos.ts`,
  `drive/status.ts`).
- `drive/arvore-previa.ts` (novo): lê só a árvore de pastas com contagem de vídeos e bytes
  (reaproveitar a listagem paralela do `walk.ts`; extrair o helper se ficar limpo) e monta a sugestão
  inicial de papéis.
- `drive/espelho.ts` (novo): `aplicarEspelho(plano, aoAvancar)` cria `Astroflix` (achada por
  `appProperties astroflixRaiz=1`), categoria, curso, módulos e atalhos, 6 em paralelo, com retry do
  `requisitar`; `sincronizarNovos(cursoEspelhoId)`; `moverCategoria`, `renomearCategoria`.
- `routes/drive.ts`: trabalho em memória como o `/api/links/descobrir/:id`:
  `POST /api/drive/previa` (link ou id) → `{ id }`; `GET /api/drive/previa/:id` (estado + árvore);
  `POST /api/drive/previa/:id/aplicar` (papéis, nomes, categorias) → progresso no mesmo GET; ao fim,
  `createCourseFromDrive` para cada pasta espelho de curso + `collection_id`.
- Sem migração: o curso é reconhecido como espelho em tempo de execução, pela marca
  `astroflixCurso` na pasta dele (vale em qualquer máquina da conta). Hooks de categoria em
  `routes/collections.ts` e no `PATCH` do curso. *(Mudou na implementação: o plano previa uma coluna
  `courses.drive_espelho`, que ficaria só nesta máquina.)*
- `scan/scan-drive.ts`: em `reconcileDriveCourse`, chamar `sincronizarNovos` quando a pasta tem a marca de curso espelho.
- `drive/walk.ts`: os alvos dos atalhos de uma pasta são buscados 4 em paralelo (o espelho é só atalhos).

Interface:
- `web/src/components/OrganizarDrive.tsx` (novo): a árvore com papel, nome, categoria, contagens,
  estados de leitura/aplicação/erro/precisa-permissão. Segue `docs/design.md` (ler antes) e o
  estilo da tela de `MapearCurso.tsx`.
- `DriveLinkModal.tsx` e `SeletorDrive.tsx` (`modo="curso"`): abrir `OrganizarDrive` em vez de
  `driveCriarCurso`.
- `api/client.ts` + `api/hooks.ts`: DTOs e chamadas novas.

Docs: atualizar o trecho do `drive/` no `AGENTS.md` (pré-visualização, espelho, escopo `drive.file`)
e gravar este desenho em `docs/specs/2026-12-03-drive-espelho-design.md`.

## Deixado para o construtor
- Heurística da sugestão inicial. *Decidido no teste com a pasta "Cursos" do dono (12.532 pastas,
  21.924 vídeos):* a regra do lote local marcava os temas (DevOps, InfoSec) como cursos, e a de
  profundidade dividia cursos com submódulos (825 "cursos"). Ficou: desce até a pasta com vídeos soltos,
  vídeos só um nível abaixo ou subpastas que parecem módulos ("01-…", "Módulo…", "Aula…"); pasta que só
  embrulha outra é pulada. Resultado: 47 cursos. A categoria sugerida é a pasta de tema (primeiro nível
  abaixo da escolhida), casada pelo nome com as categorias do app ou criada ao salvar ("Nova: DevOps").
- Nome em conflito dentro do espelho (dois cursos com o mesmo nome na categoria): sufixo ` (2)`.
- Se a pasta `Astroflix` for apagada pela pessoa: recriar no próximo salvar; cursos antigos ficam
  apontando para o espelho apagado (aviso de sem-acesso que já existe).

## Verificação
1. `pnpm build:servidor` (tipos) e depois `pnpm build` (instalador; conferir os `*_PADRAO` em
   `bundled.ts`), instalar em /Applications.
2. Pasta de teste no Drive com 2 cursos × 2 módulos + uma pasta "Extras": abrir pela pré-visualização,
   marcar Extras como de fora, renomear um módulo, pôr cursos em categorias diferentes, salvar.
3. Conferir no drive.google.com: `Astroflix/<Cat>/<Curso>/<Módulo>/` com atalhos; originais intactos.
4. No app: dois cursos nas categorias certas, módulos com os nomes novos, vídeo toca, "Baixar"
   funciona, progresso salva.
5. Interromper o salvar no meio (fechar o app) e salvar de novo: sem duplicatas.
6. Subir um vídeo novo numa pasta original de módulo, forçar re-escaneio: atalho criado e aula aparece.
7. Mover um curso de categoria: pasta move no Drive.
8. Conta antiga sem `drive.file`: aparece o pedido de reconectar.
9. Commit único na main e push (memória: push sempre).
