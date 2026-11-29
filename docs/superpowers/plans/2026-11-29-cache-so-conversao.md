# Cache só para conversão — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** aula do Drive/Telegram que toca na janela vem sempre da origem; só a que precisa de conversão vai para o cache, e sai de lá ao ser concluída ou após 24 h sem uso.

**Architecture:** o stream já cai na origem quando não há arquivo (`routes/stream.ts`). Muda quem entra no cache (`baixador.pedirAula` em `drive/baixar.ts`: só a aula aberta, e só se `lessons.playable=0`), um caminho para o player pedir a conversão quando um vídeo "tocável" falha, e a limpeza (`cache-aulas.ts`).

**Tech Stack:** Node 22 + Fastify + `node:sqlite` (servidor), React 18 + TanStack Query (web).

**Spec:** `docs/superpowers/specs/2026-11-29-cache-so-conversao-design.md`

## Global Constraints

- Sem testes automatizados (a suíte foi removida a pedido, ver AGENTS.md): cada tarefa verifica com `pnpm build:servidor` (roda o `tsc --noEmit` de web, extension e server) e checagem manual. Não recriar o Vitest.
- Prazo de inatividade: **24 h** (`24 * 60 * 60 * 1000`), varredura ao abrir o app e **a cada hora**.
- Concluída sai do cache "assim que" concluída, mas **nunca a aula aberta** (ver Review Focus 1).
- "Baixar", pasta conectada e `baixados` não mudam. O limite de tamanho (`liberarCache`) continua.
- Código e comentários em português, comentário explica o porquê.
- No fim: `pnpm build`, um commit só na `main` com push, e atualizar o trecho do cache automático no AGENTS.md (`drive/`) e o texto das Configurações.

## Review Focus

1. **Concluir a aula enquanto ela toca** (a autoconclusão a 90%): apagar o `.mp4` convertido no meio faria os próximos pedidos de Range irem à origem, que não toca → o fim da aula quebra. A aula aberta (`ultimaPedida`/protegidas) só sai quando outra aula é aberta. Coberto na Tarefa 2.
2. **`.mp4` com codec que a janela não lê (HEVC)**: o flag diz tocável, então `pedirAula` não o põe no cache; sem a rota da Tarefa 3 ele fica preso em "esperando a aula" para sempre.
3. **Aula concluída reaberta para rever**: precisa entrar no cache de novo (o filtro de "não concluída" da janela antiga não pode valer para a aula aberta).
4. **Aula convertida que saiu do cache**: `esquecer` já volta `playable=0`; ao reabrir, deve ser baixada e convertida de novo (não abrir player quebrado).
5. **Concluída em outra máquina** (descida da nuvem marca `completed` sem passar pela rota): sai pela varredura de 24 h; aceitável, não precisa de gancho na sincronização.

---

### Tarefa 1: `pedirAula` só põe no cache a aula aberta que precisa de conversão

**Files:**
- Modify: `server/src/drive/baixar.ts` (`pedirAula`, ~linha 573; comentário do topo sobre `JANELA`, ~linha 33; a constante `JANELA` na linha 47)
- Modify: `server/src/app.ts:~200` (onReady) e `server/src/cache-aulas.ts`

**Interfaces:**
- Produces: `descartarNaoConvertidos(db: Db): void` em `cache-aulas.ts`.

- [ ] **Passo 1:** em `pedirAula`, a consulta passa a trazer só a própria aula (`WHERE l.id=? AND l.playable=0 AND l.missing=0 AND l.remote_id IS NOT NULL`), sem `order_index >=`, sem o filtro de concluída e sem `LIMIT JANELA + 1`. `ultimaPedida = lessonId` continua sendo gravado **sempre** (mesmo para aula tocável), porque é o que protege a aula aberta. O resto (avulsas, `janelas`, passar na frente) fica igual; com a janela vazia, `return` como hoje.
- [ ] **Passo 2:** remover `JANELA` (export e o uso) e reescrever o comentário do topo: abrir uma aula só baixa quando o formato não toca na janela; o resto toca da origem.
- [ ] **Passo 3:** `descartarNaoConvertidos(db)` em `cache-aulas.ts`: apaga (com `apagarLinha`) as linhas de `cache_aulas` com `convertido=0` cuja aula tem `playable=1`. Chamar no `onReady` do `app.ts`, antes do `varrerCache`. Roda a cada abertura, sem flag: pelas regras novas essas linhas nunca têm motivo para existir.
- [ ] **Passo 4:** `pnpm build:servidor` → termina sem erro de tipo.
- [ ] **Passo 5 (manual):** `pnpm dev`, abrir uma aula `.mp4` do Telegram: nada novo em `~/.astroflix/cache` e o vídeo toca. Abrir uma `.ts`/`.mkv`: só ela aparece no cache e vira `.mp4`. Na abertura, os `.mp4` antigos não convertidos somem do cache.

### Tarefa 2: limpeza ao concluir e após 24 h

**Files:**
- Modify: `server/src/cache-aulas.ts`, `server/src/drive/baixar.ts` (interface `Baixador` ~linha 134 e o objeto `baixador`), `server/src/routes/lessons.ts:92` (`/complete`), `server/src/app.ts` (onReady e intervalo)

**Interfaces:**
- Consumes: `apagarLinha`, `protegidas()` (já existem).
- Produces:
  - `varrerCacheInativo(db: Db, protegidas: Set<string>, agora?: number): void` em `cache-aulas.ts` — apaga as linhas com `usado_em < agora - 24h` e as de aula `completed=1`, fora das protegidas.
  - `Baixador.aulaConcluida(lessonId: string): void` — sai do cache já, ou, se protegida, quando deixar de ser.
  - `Baixador.varrerInativos(): void` — chama `varrerCacheInativo(db, protegidas())`.

- [ ] **Passo 1:** `varrerCacheInativo` em `cache-aulas.ts`, com a constante `INATIVO_MS = 24 * 60 * 60 * 1000`.
- [ ] **Passo 2:** no baixador, `aulaConcluida(id)`: se a aula está no cache e não está em `protegidas()`, `apagarLinha`; se está protegida, não faz nada agora. Em `pedirAula`, depois de trocar `ultimaPedida`, chamar `varrerInativos()`: a aula concluída que acabou de deixar de ser a aberta sai nesse momento (é o "assim que concluir" sem quebrar o fim do vídeo). Se a aula concluída estava sendo gravada no cache (`atual`), abortar com `PARAR` como em `esquecerAula`.
- [ ] **Passo 3:** na rota `POST /api/lessons/:id/complete`, quando `b.completed` e a origem é `drive`/`telegram`, chamar `drive?.baixador.aulaConcluida(id)` depois do INSERT.
- [ ] **Passo 4:** no `onReady` do `app.ts`, `drive.baixador.varrerInativos()` depois do `varrerCache`, e um `setInterval(..., 60 * 60 * 1000)` com `.unref()` chamando o mesmo, limpo no `onClose` como os outros intervalos do arquivo.
- [ ] **Passo 5:** `pnpm build:servidor` → sem erro.
- [ ] **Passo 6 (manual):** aula `.ts` convertida e aberta, marcar como concluída: o arquivo continua no cache e o vídeo segue tocando até o fim; abrir outra aula: o arquivo sai. Ajustar `usado_em` de uma linha para 25 h atrás no `app.db` e reabrir o app: a linha e o arquivo saem.

### Tarefa 3: vídeo "tocável" que falha pede a conversão

**Files:**
- Modify: `server/src/routes/lessons.ts` (rota nova), `web/src/api/client.ts`, `web/src/pages/Lesson.tsx` (`onVideoError`, ~linha 545)

**Interfaces:**
- Consumes: `baixador.pedirAula(lessonId)` (Tarefa 1).
- Produces: `POST /api/lessons/:id/preparar` → 204 (aula remota) ou 404/409; `api.prepararAula(id: string): Promise<void>`.

- [ ] **Passo 1:** rota `POST /api/lessons/:id/preparar`: aula de curso `drive`/`telegram`, senão 409 `so-remoto`. Grava `playable=0` e chama `drive?.baixador.pedirAula(id)`; 204. O comentário explica o caso: `.mp4` com HEVC ou MPEG-TS renomeado, que o flag pela extensão dizia tocável.
- [ ] **Passo 2:** `api.prepararAula` no `client.ts`.
- [ ] **Passo 3:** em `onVideoError`, no ramo remoto em que o stream **não** devolveu JSON (é formato, não rede/autorização), chamar `await api.prepararAula(id)` antes do `verifyPlayback()`. O fluxo existente (`semArquivo` → espera a cada 4 s → toca sozinho quando chega) cuida do resto.
- [ ] **Passo 4:** `pnpm build:servidor` → sem erro.
- [ ] **Passo 5 (manual):** aula remota `.mp4` em HEVC (ou forçar o erro do `<video>`): a tela mostra a espera, a aula aparece no cache, é convertida e começa a tocar.

### Tarefa 4: textos, AGENTS.md, build e commit

**Files:**
- Modify: `web/src/pages/Settings.tsx:539` e o comentário em `:386`, `AGENTS.md` (trecho "Abrir uma aula … cache automático" em `drive/`), `server/src/cache-aulas.ts` (comentário do topo)

- [ ] **Passo 1:** texto das Configurações: "Guarda só as aulas que precisam ser convertidas para tocar. Saem quando você conclui a aula ou depois de 24 h sem abrir." (o resto das aulas toca direto da origem).
- [ ] **Passo 2:** AGENTS.md e o comentário do topo de `cache-aulas.ts`: o cache só guarda a aula aberta que não toca na janela (ou que falhou no player, `/preparar`); sai ao concluir (a aberta só quando outra abre) ou após 24 h sem uso; a janela das próximas saiu.
- [ ] **Passo 3:** `pnpm build` → instalador em `desktop/src-tauri/target/release/bundle`.
- [ ] **Passo 4:** um commit na `main` com tudo (inclui os arquivos de versão que o `pnpm build` grava) e push.
