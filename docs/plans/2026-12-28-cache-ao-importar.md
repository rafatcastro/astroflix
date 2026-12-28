# Cache ao importar: plano de implementação

> **Para agentes:** sub-skill: superpowers:executing-plans. Os passos usam checkbox (`- [ ]`).

**Objetivo:** importar do Drive/Telegram volta a usar o cache automático (as próximas aulas adiantadas e
apagadas ao concluir) em vez de baixar o curso inteiro, e a aula remota só vira transmissão quando o formato
não toca.

**Arquitetura:** tirar o `baixarCurso` das rotas de importação, desacoplar o "ao vivo" do adiantamento no
`pedirAula`, restringir em `Lesson.tsx` a troca para o ao vivo ao erro de formato e limpar uma vez a fila
de cursos inteiros.

**Stack:** Fastify + `node:sqlite` (server), React (web).

**Spec:** `docs/specs/2026-12-28-cache-ao-importar-design.md`

## Restrições globais

- Sem testes automatizados (AGENTS.md). A verificação é `pnpm build:servidor` (tipos) e, no fim, `pnpm build`.
- Código e comentários em português, e os comentários explicam o porquê.
- Commit único direto na `main`, só quando o dono pedir. A árvore tem mudanças alheias (renomeação), então
  o commit é feito por caminho.

## Foco da revisão

1. Uma queda de rede na aula do Drive mantém o player normal (barra e velocidade) e mostra o erro de conexão.
2. Um `.mp4` HEVC do Drive (erro 3/4 com o vídeo chegando) ainda cai no ao vivo/conversão, como antes.
3. Aula `.ts`/`.mkv` (`playable=0`) abre no ao vivo e as 2 seguintes vão para o cache, sem a aberta.
4. Um curso já baixado inteiro continua tocando do disco (o stream prefere `baixados`).
5. Um "Baixar" manual pela metade sai da fila uma vez (limite aceito na spec). Pedir de novo continua do `.part`.

---

### Tarefa 1: servidor

**Arquivos:**
- Modificar: `server/src/routes/drive.ts` (`ingestaoQueBaixa` → `drive.ingestao(...)` puro; o nome e o
  comentário de 12/2026 saem)
- Modificar: `server/src/routes/telegram.ts` (`criar` não chama `baixarCurso`; a opção `baixarCurso` sai e,
  com ela, o argumento em `app.ts:193`)
- Modificar: `server/src/drive/baixar.ts`
- Modificar: `server/src/routes/lessons.ts:33`

**Interfaces:**
- Produz: `Baixador.pedirAula(lessonId: string, opcoes?: { semAberta?: boolean }): void`

- [ ] **Passo 1:** `pedirAula` com `semAberta: true` troca, no SQL, `(l.id = ? AND l.playable=0)` por nada
  (a aberta nunca entra). Sem a opção, o comportamento fica igual.
- [ ] **Passo 2:** em `lessons.ts`, a aula remota sempre chama `pedirAula(id, { semAberta: aoVivo })`. O
  comentário diz que o ao vivo já lê a aberta, e por isso só ela fica de fora.
- [ ] **Passo 3:** em `retomar()`, antes de ler os pendentes, uma vez por `settings` `downloads.semAutomatico`:
  `gravarPendentes([])` e grava a chave. Os pausados não mudam, porque foram escolha da pessoa.
- [ ] **Passo 4:** `pnpm build:servidor`. Deve terminar sem erro de tipo.

### Tarefa 2: interface

**Arquivos:**
- Modificar: `web/src/pages/Lesson.tsx` (`onVideoError` e `verifyPlayback`)

- [ ] **Passo 1:** no ramo remoto de `onVideoError`, `verifyPlayback()` só roda dentro de
  `if (chegou && !ehFoto && (codigo === 3 || codigo === 4))`, depois do `prepararAula`. Fora disso (rede, JSON
  sem erro), nada muda no veredito.
- [ ] **Passo 2:** o ajuste `semArquivo ⇒ playable:false` em `verifyPlayback` continua, porque agora só é
  alcançado pelo caminho de formato. O comentário passa a dizer isso.
- [ ] **Passo 3:** `pnpm build:servidor` (compila a web junto). Deve terminar sem erro.

### Tarefa 3: documentação, build e checagem manual

- [ ] **Passo 1:** no AGENTS.md, trocar "**Importar por link baixa o curso inteiro**: …" por: importar cria o
  curso e as aulas vêm pelo cache automático (o "Baixar" é manual). Remover também a menção a
  `depoisDeLer → baixarCurso`.
- [ ] **Passo 2:** `pnpm build`. O instalador sai em `desktop/src-tauri/target/release/bundle`.
- [ ] **Passo 3:** checagem manual: abrir uma aula do Drive mostra a barra e a velocidade, e em
  `DATA_DIR/cache` aparecem as 2 seguintes. Importar um link novo não cria entrada em Configurações → Downloads.
