# Configurações enxutas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pomodoro opcional com contador na barra de menus, downloads em Downloads, conexões dentro de Conta, extensão sem chave manual, fim do "Sem categoria" e painel Estudo só com dados.

**Architecture:** Mudanças em `web/src` (Settings, Pomodoro, Categorias), no servidor (config, armazenamento, collections, extensao, migração v19) e no `lib.rs` (comando `pomodoro_barra`). Sem testes automatizados (removidos a pedido, AGENTS.md): cada tarefa verifica com `pnpm build:servidor` (tipos) e, no fim, `pnpm build`.

**Tech Stack:** Node 22 + Fastify + node:sqlite, React 18 + TanStack Query + Tailwind, Tauri 2 (Rust), extensão Chrome MV3.

**Spec:** `docs/superpowers/specs/2026-12-01-configuracoes-enxutas-design.md`

## Global Constraints

- Código e comentários em português; comentários dizem o porquê.
- Schema só evolui com `if (version < 19 && ate >= 19)`; nunca editar blocos antigos.
- Um commit só na `main`, push no fim, depois `pnpm build` e abrir o `.dmg`.
- `pomodoro.config.ativo` padrão `false`.
- Extensão "conectada" = `extensao.visto` nos últimos 30 dias.

## Review Focus

- Desligar o pomodoro durante uma pausa: o vídeo tem de destravar na hora (Task 1 chama `parar()`).
- Curso criado por qualquer caminho (scan, Drive, Telegram, link, extensão, descida da nuvem) sem categoria: tem de cair numa categoria (Task 5 usa gatilhos, não cada rota).
- Mover downloads com um `.part` em andamento: os downloads são parados antes de mover e retomados depois (Task 2).
- Pasta de destino já com uma pasta de mesmo nome em Downloads: não sobrescrever; fica onde está (Task 2).
- `DATA_DIR` definido (dev): downloads continuam em `DATA_DIR/downloads`, sem migração (Task 2).

---

### Task 1: Pomodoro opcional + barra de menus do macOS

**Files:**
- Modify: `web/src/lib/pomodoro.tsx`, `web/src/pages/Settings.tsx` (SecaoPomodoro), `web/src/components/Pomodoro.tsx` (PainelEstudo)
- Modify: `desktop/src-tauri/src/lib.rs`, `desktop/src-tauri/build.rs`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/capabilities/interface.json`
- Create: `web/src/lib/barra-de-menus.ts`

**Interfaces:**
- Produces: `ConfigPomodoro.ativo: boolean`; `usePomodoro().ativo: boolean` e `.definirAtivo(v: boolean): void`; `mostrarNaBarra(texto: string | null): void` (no-op fora do Tauri/macOS).

- [ ] `CONFIG_PADRAO.ativo = false`; `definirAtivo(false)` chama `parar()` e salva.
- [ ] SecaoPomodoro: switch (`role="switch"`, `aria-checked`) "Usar pomodoro"; ligado, `grid gap-2 sm:grid-cols-2` com rótulo acima do `TextField`.
- [ ] PainelEstudo: botão e mostrador só com `p.ativo`.
- [ ] Cargo: `tauri` com feature `tray-icon`. Comando `pomodoro_barra(app, texto: Option<String>)`: macOS cria um `TrayIcon` (id `pomodoro`, sem ícone, `title`), atualiza o título, `remove_tray_by_id` com `None`; clique → `mostrar_janela`. Fora do macOS, retorna sem fazer nada. Adicionar a `build.rs` e `allow-pomodoro-barra` à capability.
- [ ] `PomodoroProvider`: a cada mudança de `restanteMs` (segundo) chama `mostrarNaBarra` com `🍅 mm:ss` (foco), `☕ mm:ss` (pausa), `🍅` (aguardando), `null` sem estado. Só envia quando o texto muda.
- [ ] Verificar: `pnpm build:servidor` passa.

### Task 2: Downloads na pasta Downloads do sistema

**Files:**
- Create: `server/src/pasta-downloads.ts`
- Modify: `server/src/config.ts`, `server/src/armazenamento.ts`, `server/src/routes/armazenamento.ts`, `server/src/index.ts`, `web/src/pages/Settings.tsx`, `web/src/api/client.ts`

**Interfaces:**
- Produces: `pastaDeDownloadsDoSistema(): string`; `moverDownloadsParaPadrao(db, config): void`.

- [ ] `pastaDeDownloadsDoSistema`: darwin `~/Downloads`; linux `execFileSync('xdg-user-dir', ['DOWNLOAD'])` se responder um caminho diferente da home, senão `~/Downloads`; win32 `reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders" /v {374DE290-123F-4565-9164-39C4925E467B}` com `%VAR%` expandido, senão `%USERPROFILE%\Downloads`.
- [ ] `config.downloadsDir` = isso, salvo com `DATA_DIR` no env (aí `DATA_DIR/downloads`).
- [ ] `pastaDeArmazenamento` passa a devolver sempre `config.downloadsDir`; `definirPastaDeArmazenamento` e o `PUT /api/armazenamento` saem.
- [ ] `moverDownloadsParaPadrao` (no `index.ts`, antes de `retomarDownloads`): para cada `pastas_baixadas` com `conectada=0` e `raiz <> nova`, junta a pasta do curso na nova **arquivo a arquivo**: destino livre → `rename` (outro disco: copia e apaga); destino já existe com o mesmo tamanho → mantém o destino e **apaga o antigo**; tamanho diferente → vai como `Nome (2).ext`. Nunca sobrescreve. Atualiza `baixados.arquivo` de cada arquivo e `pastas_baixadas.raiz/pasta`; apaga as pastas antigas que ficaram vazias. No fim apaga `armazenamento.pasta`. Roda só se a chave `downloads.movidos` não existe e a grava.
- [ ] Settings: sai a linha da pasta e o diálogo de troca; `api.trocarArmazenamento` sai do client.

### Task 3: Conexões dentro de Conta

**Files:** Modify `web/src/pages/Settings.tsx`

- [ ] `SecaoConta` passa a renderizar, abaixo do bloco do e-mail, `<Conexoes />` com as linhas Google Drive, Telegram, Anki e Obsidian (os corpos atuais de SecaoDrive/Telegram/Anki/Obsidian viram componentes de linha). Sem conta (`!conta?.entrou`), o título vira "Conexões" e só as linhas aparecem.
- [ ] Google: sem "Desconectar". Anki: `id="anki"` na linha e o scroll de `#anki` mantido. Obsidian: o checkbox vira o mesmo switch da Task 1 (componente `Interruptor` local).
- [ ] Remover as quatro seções da página.

### Task 4: Extensão sem chave manual

**Files:** Modify `server/src/routes/extensao.ts`, `web/src/pages/Settings.tsx`, `web/src/api/client.ts`, `extension/src/popup/Popup.tsx`, `extension/src/popup/app.ts`

- [ ] Servidor: no hook das rotas da extensão, chave certa → grava `extensao.visto` = ISO agora (no máximo uma vez por minuto). `GET /api/links/extensao` (o `api.linksExtensao`) devolve `conectada: boolean` (visto há ≤ 30 dias).
- [ ] Settings: `conectada` → a seção não renderiza; senão, a descrição + botão "Conectar a extensão" (o `instalar` atual) + os 3 passos. Saem "Atualizar a extensão" e a chave manual.
- [ ] Popup: some a tela `parear` e o link "Colar uma chave". `sem-app` mostra "Procurando o Astroflix…", tenta `acharApp` a cada 3 s e tem "Tentar agora". Sem chave no arquivo: mensagem "Instale a extensão pelo Astroflix (Configurações → Extensão do navegador)." e o mesmo retry. `ERROS['chave-errada']` sem "ou cole a chave".

### Task 5: Fim do "Sem categoria"

**Files:**
- Modify: `server/src/db/index.ts` (v19), `server/src/routes/collections.ts`, `server/src/routes/courses.ts`, `server/src/app.ts`, `server/src/routes/documentos.ts`, `server/src/routes/estudo.ts`
- Modify: `web/src/App.tsx`, `web/src/components/CabecalhoCategoria.tsx`, `web/src/pages/Categorias.tsx`, `web/src/pages/Pdfs.tsx`, `web/src/pages/Settings.tsx`, `web/src/components/Pomodoro.tsx`, `web/src/components/BuscaGeral.tsx`, `web/src/help/content.tsx`, `web/src/api/client.ts`

**Interfaces:**
- Produces: `excluirCurso(db, config, drive, id): Promise<void>` em `routes/courses.ts` (corpo atual do `DELETE /api/courses/:id`); `GET /api/collections/:id/conteudo` → `{ cursos: number; pdfs: number; flashcards: number }`.

- [ ] v19: se existir curso, documento ou flashcard geral (`course_id`, `documento_id` nulos) com `collection_id IS NULL`, cria `collections` "Geral" (`randomUUID` via `lower(hex(randomblob(16)))`) e move tudo. Gatilhos `AFTER INSERT` e `AFTER UPDATE OF collection_id` em `courses`, `documentos` e `flashcards` (só os gerais) que, com `collection_id` nulo, criam "Geral" se não há categoria e põem a mais recente (`ORDER BY acessado_em IS NULL, acessado_em DESC, created_at DESC LIMIT 1`).
- [ ] `DELETE /api/collections/:id`: `excluirCurso` para cada curso, apaga documentos (e capas) e flashcards da categoria (só no banco, Anki fica), depois a categoria. `collectionsRoutes` recebe `{ db, config, drive }`.
- [ ] Sai `adotarSemCategoria` e os ramos `'sem'` de courses/documentos/estudo.
- [ ] Web: sai o cartão, ⌘⇧., `SEM`, `/c/sem` (redireciona para `/`), a opção do pomodoro, o "Sem categoria" do seletor de PDF e da busca. Confirmação de apagar (Categorias e Settings) busca `/conteudo` e diz "Saem N cursos, N PDFs e N flashcards. Os arquivos no seu computador e os downloads ficam." Ajuda atualizada.
- [ ] AGENTS.md: trocar o trecho de "Sem categoria" e a pasta de downloads.

### Task 6: Painel Estudo só com dados

**Files:** Modify `web/src/components/Pomodoro.tsx`

- [ ] `temDados(n) = n.pomodoros > 0 || n.segundosAula >= 60`. Sem dados no `total`: só o botão do pomodoro (se `p.ativo`, ou o mostrador se há estado), sem título nem quadros; nem isso com pomodoro desligado → `null`.
- [ ] Período vazio: `<p>Nada registrado {vazioNoPeriodo}.</p>` no lugar da grade. Um lado vazio: só o outro, sem `md:grid-cols-2`.

### Task 7: Build, commit, push

- [ ] `pnpm build`; conferir o instalador em `desktop/src-tauri/target/release/bundle`.
- [ ] Commit único (spec, plano, código, versão) com a atribuição; push na `main`; abrir o `.dmg`.
