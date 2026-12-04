import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { transaction, type Db } from '../db';
import { PLAYABLE_EXTS } from '../scan/derive';
import { maquinaId as maquinaDoBanco } from './maquina';
import { FalhaNuvem, type ClienteSupabase } from './cliente';

// A nuvem é a fonte da verdade da conta; o SQLite é o cache em que as rotas leem.
// Subida: os gatilhos da v5 anotam em nuvem_fila o que mudou, e aqui a fila vira
// upserts no Supabase. Descida: o que o banco carimbou depois da última marca de
// cada tabela é aplicado no cache, com os gatilhos calados (sem eco).
//
// A identidade de cada coisa é a mesma do backup: curso pelo id (o mesmo uuid aqui
// e lá), aula e progresso pelo rel_path dentro do curso (o id local da aula muda
// de máquina para máquina). O caminho da pasta de um curso local é desta máquina:
// cada computador grava o seu em pastas_por_maquina.

export interface EstadoNuvem {
  sincronizando: boolean;
  ultimaSincronizacao: string | null;
  pendentes: number;
  erro: 'sem-conexao' | 'sessao-expirada' | 'recusado' | null;
}

export interface Sincronizador {
  /** Sobe a fila e desce o que mudou. Uma de cada vez; nunca rejeita. */
  sincronizar(): Promise<EstadoNuvem>;
  estado(): EstadoNuvem;
  /** Entrou uma conta: troca de dono limpa o cache; primeira entrada sobe tudo o que já existe. */
  aoEntrar(userId: string): void;
  /** Saiu da conta: esquece as marcas de descida (a próxima conta começa do zero). */
  aoSair(): void;
  /** Liga a sincronização periódica (só o app de verdade; os testes chamam sincronizar()). */
  iniciar(intervaloMs?: number): void;
  parar(): void;
}

const LOTE = 500;
const PAGINA = 1000;
// Ordem importa: aula e progresso apontam para o curso (chave estrangeira lá).
const ORDEM = ['colecao', 'curso', 'aula', 'progresso', 'documento', 'flashcard', 'pomodoro', 'tempo_aula', 'revisao'] as const;
type Item = (typeof ORDEM)[number];

const TABELA_NUVEM: Record<Item, { tabela: string; conflito: string }> = {
  colecao: { tabela: 'colecoes', conflito: 'id' },
  curso: { tabela: 'cursos', conflito: 'id' },
  aula: { tabela: 'aulas', conflito: 'curso_id,rel_path' },
  progresso: { tabela: 'progresso', conflito: 'curso_id,rel_path' },
  flashcard: { tabela: 'flashcards', conflito: 'id' },
  documento: { tabela: 'documentos', conflito: 'id' },
  pomodoro: { tabela: 'pomodoros', conflito: 'id' },
  tempo_aula: { tabela: 'tempo_aula', conflito: 'id' },
  revisao: { tabela: 'revisoes', conflito: 'id' },
};
// Documentos antes dos flashcards: o card de um PDF aponta para ele.
const DESCIDA = ['colecoes', 'cursos', 'aulas', 'progresso', 'pastas_por_maquina', 'documentos', 'documentos_por_maquina', 'flashcards', 'pomodoros', 'tempo_aula', 'revisoes'] as const;
// Os PDFs chegaram depois da conta: um projeto em que o schema.sql novo ainda não
// foi aplicado não tem essas tabelas (404). Nesse caso elas esperam na fila, sem
// derrubar a sincronização dos cursos.
const TABELAS_NOVAS = new Set(['documentos', 'documentos_por_maquina', 'pomodoros', 'tempo_aula', 'revisoes']);
const tabelaAusente = (tabela: string, e: unknown) => TABELAS_NOVAS.has(tabela) && e instanceof FalhaNuvem && e.status === 404;

const tipoDaFalha = (e: unknown): EstadoNuvem['erro'] => (e instanceof FalhaNuvem ? e.tipo : 'sem-conexao');
const bool = (v: unknown) => v === true || v === 1;

export function criarSincronizador(deps: {
  db: Db;
  supabase: ClienteSupabase;
  token: () => Promise<string>;
  /** Avisa as rotas quando a descida mexeu no cache (para nada ficar velho na tela). */
  aoMudarCache?: () => void;
  /** Curso excluído em outra máquina: os downloads dele aqui saem junto. */
  aoExcluirCurso?: (courseId: string) => void;
}): Sincronizador {
  const { db, supabase } = deps;
  let rodando: Promise<EstadoNuvem> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const est: EstadoNuvem = { sincronizando: false, ultimaSincronizacao: null, pendentes: 0, erro: null };

  const lerEstado = (k: string) =>
    (db.prepare('SELECT valor FROM nuvem_estado WHERE chave=?').get(k) as { valor: string | null } | undefined)?.valor ?? null;
  const gravarEstado = (k: string, v: string | null) =>
    db.prepare('INSERT INTO nuvem_estado (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor').run(k, v);
  const apagarEstado = (k: string) => db.prepare('DELETE FROM nuvem_estado WHERE chave=?').run(k);

  const maquinaId = () => maquinaDoBanco(db);

  /** Escreve no cache sem acordar os gatilhos (o que veio da nuvem não sobe de volta). */
  function aplicando(fn: () => void): void {
    transaction(db, () => {
      gravarEstado('aplicando', '1');
      try {
        fn();
      } finally {
        apagarEstado('aplicando');
      }
    });
  }

  const pendentes = () => (db.prepare('SELECT COUNT(*) AS n FROM nuvem_fila').get() as { n: number }).n;

  // ---------- subida ----------

  function linhaDe(item: Item, chave: string): { linha: Record<string, unknown>; pasta?: Record<string, unknown> } | null {
    switch (item) {
      case 'colecao': {
        const c = db.prepare('SELECT * FROM collections WHERE id=?').get(chave) as any;
        return c
          ? { linha: { id: c.id, nome: c.name, emoji: c.emoji ?? null, sort_index: c.sort_index, criado_em: c.created_at, excluido: false } }
          : { linha: { id: chave, nome: '', emoji: null, sort_index: null, criado_em: new Date().toISOString(), excluido: true } };
      }
      case 'curso': {
        const c = db
          .prepare('SELECT c.*, (SELECT rel_path FROM lessons WHERE id = c.poster_lesson_id) AS capa FROM courses c WHERE c.id=?')
          .get(chave) as any;
        if (!c) {
          return {
            linha: {
              id: chave, titulo: '', origem: 'local', raiz: '', drive_folder_id: null, drive_resource_key: null, telegram_peer: null,
              estrutura: 'flat', arquivado: false, sort_index: null, colecao_id: null, capa_rel_path: null,
              criado_em: new Date().toISOString(), excluido: true,
            },
          };
        }
        const origem = c.source === 'drive' || c.source === 'telegram' ? c.source : 'local';
        return {
          linha: {
            id: c.id, titulo: c.title, origem, raiz: c.root_path, drive_folder_id: c.drive_folder_id ?? null,
            drive_resource_key: c.drive_resource_key ?? null, telegram_peer: c.telegram_peer ?? null, estrutura: c.structure,
            arquivado: !!c.archived, sort_index: c.sort_index, colecao_id: c.collection_id, capa_rel_path: c.capa ?? null,
            criado_em: c.created_at, excluido: false,
          },
          pasta: origem === 'local' ? { curso_id: c.id, maquina_id: maquinaId(), caminho: c.root_path } : undefined,
        };
      }
      case 'aula': {
        let k: { curso: string; rel: string };
        try {
          k = JSON.parse(chave);
        } catch {
          return null;
        }
        // Curso apagado leva as aulas em cascata: o "excluído" do curso já conta isso.
        if (!db.prepare('SELECT 1 FROM courses WHERE id=?').get(k.curso)) return null;
        const l = db.prepare('SELECT * FROM lessons WHERE course_id=? AND rel_path=?').get(k.curso, k.rel) as any;
        return l
          ? {
              linha: {
                curso_id: l.course_id, rel_path: l.rel_path, titulo: l.title, modulo: l.module, order_index: l.order_index,
                module_order: l.module_order, duracao_sec: l.duration_sec, remote_id: l.remote_id ?? null, excluido: false,
                mapeada: !!l.mapeada, descricao_rel: l.descricao_rel ?? null, descricao_texto: l.descricao_texto ?? null,
              },
            }
          : {
              linha: {
                curso_id: k.curso, rel_path: k.rel, titulo: '', modulo: null, order_index: 0, module_order: 0, duracao_sec: null,
                remote_id: null, excluido: true,
              },
            };
      }
      case 'progresso': {
        const p = db
          .prepare('SELECT p.*, l.course_id, l.rel_path FROM progress p JOIN lessons l ON l.id = p.lesson_id WHERE p.lesson_id=?')
          .get(chave) as any;
        // Sem linha: a aula sumiu (já tratada na aula) ou o progresso foi zerado. Zerar
        // não desce para as outras máquinas: na nuvem o progresso só anda para a frente.
        if (!p) return null;
        return {
          linha: {
            curso_id: p.course_id, rel_path: p.rel_path, posicao_sec: p.position_sec, mais_longe_sec: p.furthest_sec,
            duracao_sec: p.duration_sec, concluida: !!p.completed, concluida_em: p.completed_at, auto_concluida: !!p.auto_completed,
            alterado_em: p.updated_at,
          },
        };
      }
      case 'flashcard': {
        const f = db
          .prepare('SELECT f.*, l.rel_path FROM flashcards f LEFT JOIN lessons l ON l.id = f.lesson_id WHERE f.id=?')
          .get(chave) as any;
        return f
          ? {
              linha: {
                id: f.id, curso_id: f.course_id, aula_rel_path: f.rel_path ?? null, minuto_sec: f.minuto_sec, frente: f.frente,
                verso: f.verso, anki_note_id: f.anki_note_id, criado_em: f.criado_em, excluido: f.pendente === 'apagar',
                documento_id: f.documento_id ?? null, pagina: f.pagina ?? null, colecao_id: f.collection_id ?? null,
              },
            }
          : {
              linha: {
                id: chave, curso_id: null, aula_rel_path: null, minuto_sec: null, frente: '', verso: '', anki_note_id: null,
                criado_em: new Date().toISOString(), excluido: true, documento_id: null, pagina: null, colecao_id: null,
              },
            };
      }
      case 'documento': {
        const d = db.prepare('SELECT * FROM documentos WHERE id=?').get(chave) as any;
        if (!d) {
          return {
            linha: {
              id: chave, titulo: '', tipo: null, colecao_id: null, origem: 'local', drive_id: null, drive_resource_keys: null, tamanho: 0, paginas: null, pagina: 1, lido: false, lido_em: null,
              leitura_em: null, criado_em: new Date().toISOString(), excluido: true,
            },
          };
        }
        return {
          linha: {
            id: d.id, titulo: d.titulo, tipo: d.tipo, colecao_id: d.collection_id, tamanho: d.tamanho,
            origem: d.origem ?? 'local', drive_id: d.drive_id ?? null, drive_resource_keys: d.drive_resource_keys ?? null, paginas: d.paginas, pagina: d.pagina,
            lido: !!d.lido, lido_em: d.lido_em, leitura_em: d.leitura_em, criado_em: d.criado_em, excluido: false,
          },
          // O arquivo é desta máquina, como a pasta de um curso local.
          pasta: d.caminho ? { documento_id: d.id, maquina_id: maquinaId(), caminho: d.caminho } : undefined,
        };
      }
      case 'pomodoro': {
        const p = db.prepare('SELECT * FROM pomodoros WHERE id=?').get(chave) as any;
        return p ? { linha: { id: p.id, colecao_id: p.collection_id, inicio: p.inicio, fim: p.fim, minutos: p.minutos, dia: p.dia } } : null;
      }
      case 'tempo_aula': {
        const t = db.prepare('SELECT * FROM tempo_aula WHERE id=?').get(chave) as any;
        return t ? { linha: { id: t.id, dia: t.dia, curso_id: t.course_id, colecao_id: t.collection_id, segundos: t.segundos } } : null;
      }
      case 'revisao': {
        const r = db.prepare('SELECT * FROM revisoes WHERE id=?').get(chave) as any;
        return r
          ? { linha: { id: r.id, curso_id: r.course_id, rel_path: r.rel_path, periodo: r.periodo, revisada: !!r.revisada, alterado_em: r.alterado_em } }
          : null;
      }
    }
  }

  // O projeto que ainda não rodou o schema.sql da v16 não tem as colunas do
  // mapeamento em `aulas`: o PostgREST recusa a linha inteira (400, "Could not find
  // the 'mapeada' column"), e nenhuma aula subiria mais. Sem elas, a aula sobe como
  // antes; o mapeamento fica só nesta máquina até o schema ser aplicado.
  let semColunasDoMapa = false;
  // A v20 (descrição escrita) tem a sua: sem ela na nuvem, só ela fica de fora, e o
  // mapeamento continua subindo.
  let semDescricaoTexto = false;
  const COLUNAS_DO_MAPA = ['mapeada', 'descricao_rel'];
  const sem = (linhas: Record<string, unknown>[], colunas: string[]) =>
    linhas.map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !colunas.includes(k))));
  async function enviar(token: string, item: Item, tabela: string, linhas: Record<string, unknown>[], conflito: string): Promise<void> {
    if (item !== 'aula') return supabase.upsert(token, tabela, linhas, conflito);
    for (;;) {
      const fora = [...(semColunasDoMapa ? COLUNAS_DO_MAPA : []), ...(semDescricaoTexto ? ['descricao_texto'] : [])];
      try {
        return await supabase.upsert(token, tabela, fora.length ? sem(linhas, fora) : linhas, conflito);
      } catch (e) {
        if (!(e instanceof FalhaNuvem && e.status === 400)) throw e;
        if (!semDescricaoTexto && /descricao_texto/.test(e.message)) semDescricaoTexto = true;
        else if (!semColunasDoMapa && /mapeada|descricao_rel/.test(e.message)) semColunasDoMapa = true;
        else throw e;
      }
    }
  }

  async function subir(token: string): Promise<void> {
    for (const item of ORDEM) {
      for (;;) {
        const fila = db
          .prepare('SELECT seq, chave FROM nuvem_fila WHERE tabela=? ORDER BY seq LIMIT ?')
          .all(item, LOTE) as Array<{ seq: number; chave: string }>;
        if (!fila.length) break;
        const linhas: Record<string, unknown>[] = [];
        const pastas: Record<string, unknown>[] = [];
        for (const f of fila) {
          const r = linhaDe(item, f.chave);
          if (!r) continue;
          linhas.push(r.linha);
          if (r.pasta) pastas.push(r.pasta);
        }
        const { tabela, conflito } = TABELA_NUVEM[item];
        try {
          await enviar(token, item, tabela, linhas, conflito);
          if (pastas.length) {
            if (item === 'documento') await supabase.upsert(token, 'documentos_por_maquina', pastas, 'documento_id,maquina_id');
            else await supabase.upsert(token, 'pastas_por_maquina', pastas, 'curso_id,maquina_id');
          }
        } catch (e) {
          if (tabelaAusente(tabela, e)) break;
          throw e;
        }
        // Só os seqs lidos: uma mudança anotada durante o envio ganhou seq novo e fica.
        const apagar = db.prepare('DELETE FROM nuvem_fila WHERE seq=?');
        transaction(db, () => {
          for (const f of fila) apagar.run(f.seq);
        });
        if (fila.length < LOTE) break;
      }
    }
  }

  // ---------- descida ----------

  const extensao = (rel: string) => path.extname(rel).toLowerCase();
  // Capa vem por rel_path e só dá para resolver depois que as aulas do curso desceram.
  const capas = new Map<string, string>();
  // O que desceu sem categoria (de uma versão antiga, ou a categoria não está aqui):
  // os gatilhos da v19 põem numa categoria, mas calados pela descida. Depois dela,
  // isso entra na fila para a escolha (e a "Geral" criada) subir e valer em toda máquina.
  const semCategoria: Array<{ fila: 'curso' | 'documento' | 'flashcard'; id: string }> = [];

  function aplicar(tabela: (typeof DESCIDA)[number], r: any, cursosTocados: Set<string>): void {
    switch (tabela) {
      case 'colecoes':
        if (bool(r.excluido)) db.prepare('DELETE FROM collections WHERE id=?').run(r.id);
        else
          db.prepare(
            `INSERT INTO collections (id, name, created_at, sort_index, emoji) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, sort_index=excluded.sort_index, emoji=excluded.emoji`,
          ).run(r.id, r.nome, r.criado_em, r.sort_index ?? null, r.emoji ?? null);
        return;
      case 'cursos': {
        if (bool(r.excluido)) {
          deps.aoExcluirCurso?.(r.id);
          db.prepare('DELETE FROM courses WHERE id=?').run(r.id);
          return;
        }
        const colecao = r.colecao_id && db.prepare('SELECT 1 FROM collections WHERE id=?').get(r.colecao_id) ? r.colecao_id : null;
        if (!colecao) semCategoria.push({ fila: 'curso', id: r.id });
        const agora = new Date().toISOString();
        const existe = db.prepare('SELECT 1 FROM courses WHERE id=?').get(r.id);
        if (existe) {
          // A pasta de um curso local é desta máquina: nunca vem da nuvem num curso que já existe aqui.
          db.prepare(
            `UPDATE courses SET title=?, structure=?, archived=?, sort_index=?, collection_id=?, drive_folder_id=?,
               drive_resource_key=?, telegram_peer=?, updated_at=?,
               root_path = CASE WHEN source = 'local' THEN root_path ELSE ? END
             WHERE id=?`,
          ).run(
            r.titulo, r.estrutura, bool(r.arquivado) ? 1 : 0, r.sort_index ?? null, colecao, r.drive_folder_id ?? null,
            r.drive_resource_key ?? null, r.telegram_peer ?? null, agora, r.raiz, r.id,
          );
        } else {
          db.prepare(
            `INSERT INTO courses (id, title, root_path, structure, archived, sort_index, collection_id, created_at, updated_at,
               source, drive_folder_id, drive_resource_key, telegram_peer)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            r.id, r.titulo, r.raiz, r.estrutura, bool(r.arquivado) ? 1 : 0, r.sort_index ?? null, colecao, r.criado_em, agora,
            r.origem, r.drive_folder_id ?? null, r.drive_resource_key ?? null, r.telegram_peer ?? null,
          );
        }
        if (r.capa_rel_path) capas.set(r.id, r.capa_rel_path);
        cursosTocados.add(r.id);
        return;
      }
      case 'aulas': {
        const curso = db.prepare('SELECT source, root_path FROM courses WHERE id=?').get(r.curso_id) as
          | { source: string; root_path: string }
          | undefined;
        if (!curso) return;
        if (bool(r.excluido)) {
          db.prepare('DELETE FROM lessons WHERE course_id=? AND rel_path=?').run(r.curso_id, r.rel_path);
          return;
        }
        // Só o Telegram mapeia (v17). Num curso local ou do Drive, a aula que chega
        // mapeada veio de uma máquina com a versão antiga: o módulo e a ordem dela são
        // os do mapeamento desfeito, e aplicá-los devolveria o curso ao mapeamento.
        const mapaDeFora = curso.source !== 'telegram' && r.mapeada === true;
        const existe = db.prepare('SELECT id FROM lessons WHERE course_id=? AND rel_path=?').get(r.curso_id, r.rel_path);
        if (existe && mapaDeFora) {
          db.prepare(
            `UPDATE lessons SET title=COALESCE(titulo_editado, ?), duration_sec=COALESCE(?, duration_sec), remote_id=COALESCE(?, remote_id)
             WHERE course_id=? AND rel_path=?`,
          ).run(r.titulo, r.duracao_sec ?? null, r.remote_id ?? null, r.curso_id, r.rel_path);
        } else if (existe) {
          db.prepare(
            `UPDATE lessons SET title=COALESCE(titulo_editado, ?), module=?, order_index=?, module_order=?, duration_sec=COALESCE(?, duration_sec),
               remote_id=COALESCE(?, remote_id)
             WHERE course_id=? AND rel_path=?`,
          ).run(r.titulo, r.modulo ?? null, r.order_index, r.module_order, r.duracao_sec ?? null, r.remote_id ?? null, r.curso_id, r.rel_path);
        } else {
          const ext = extensao(r.rel_path);
          // Aula local que esta máquina ainda não tem no disco entra como ausente: o
          // "Re-apontar pasta…" a reata, como no import de um backup.
          const ausente =
            curso.source === 'local' && !fs.existsSync(path.join(curso.root_path, ...String(r.rel_path).split('/'))) ? 1 : 0;
          db.prepare(
            `INSERT INTO lessons (id, course_id, rel_path, module, title, order_index, module_order, duration_sec, size_bytes, mtime,
               container, playable, missing, remote_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
          ).run(
            randomUUID(), r.curso_id, r.rel_path, r.modulo ?? null, r.titulo, r.order_index, r.module_order, r.duracao_sec ?? null,
            ext.replace('.', '') || 'mp4', PLAYABLE_EXTS.has(ext) ? 1 : 0, ausente, r.remote_id ?? null,
          );
        }
        // O mapeamento feito em outra máquina (módulo e ordem já vieram acima). O
        // título é o que a pessoa deu, e fica: o re-escaneio daqui não o recalcula.
        // Sem a coluna na nuvem (schema antigo), o mapeamento local fica como está.
        // A aula nova de um curso local ou do Drive entra com o módulo que veio (não
        // há outro ainda), mas sem `mapeada`: o próximo re-escaneio a devolve às pastas.
        if (typeof r.mapeada === 'boolean') {
          if (r.mapeada && !mapaDeFora)
            db.prepare('UPDATE lessons SET mapeada=1, title=?, descricao_rel=? WHERE course_id=? AND rel_path=?').run(
              r.titulo, r.descricao_rel ?? null, r.curso_id, r.rel_path,
            );
          else db.prepare('UPDATE lessons SET mapeada=0, descricao_rel=? WHERE course_id=? AND rel_path=?').run(r.descricao_rel ?? null, r.curso_id, r.rel_path);
        }
        if (r.descricao_texto !== undefined)
          db.prepare('UPDATE lessons SET descricao_texto=? WHERE course_id=? AND rel_path=?').run(r.descricao_texto ?? null, r.curso_id, r.rel_path);
        cursosTocados.add(r.curso_id);
        return;
      }
      case 'progresso': {
        const aula = db.prepare('SELECT id FROM lessons WHERE course_id=? AND rel_path=?').get(r.curso_id, r.rel_path) as
          | { id: string }
          | undefined;
        if (!aula) return;
        const local = db.prepare('SELECT * FROM progress WHERE lesson_id=?').get(aula.id) as any;
        // A mesma regra da nuvem (mesclar_progresso): nunca andar para trás; concluir
        // ou desmarcar vale a escolha mais recente.
        const longe = !local || r.mais_longe_sec >= local.furthest_sec;
        const recente = !local || String(r.alterado_em) >= String(local.updated_at);
        db.prepare(
          `INSERT INTO progress (lesson_id, position_sec, furthest_sec, duration_sec, completed, completed_at, auto_completed, updated_at)
           VALUES (@id, @pos, @longe, @dur, @conc, @concEm, @auto, @em)
           ON CONFLICT(lesson_id) DO UPDATE SET position_sec=@pos, furthest_sec=@longe, duration_sec=COALESCE(@dur, duration_sec),
             completed=@conc, completed_at=@concEm, auto_completed=@auto, updated_at=@em`,
        ).run({
          id: aula.id,
          pos: longe ? r.posicao_sec : local.position_sec,
          longe: longe ? r.mais_longe_sec : local.furthest_sec,
          dur: r.duracao_sec ?? null,
          conc: (recente ? bool(r.concluida) : !!local.completed) ? 1 : 0,
          concEm: recente ? (r.concluida_em ?? null) : local.completed_at,
          auto: (recente ? bool(r.auto_concluida) : !!local.auto_completed) ? 1 : 0,
          em: recente ? String(r.alterado_em) : local.updated_at,
        });
        return;
      }
      case 'flashcards': {
        if (bool(r.excluido)) {
          db.prepare('DELETE FROM flashcards WHERE id=?').run(r.id);
          return;
        }
        const curso = r.curso_id && db.prepare('SELECT 1 FROM courses WHERE id=?').get(r.curso_id) ? r.curso_id : null;
        if (r.curso_id && !curso) return; // curso que não está aqui (ainda): desce na próxima volta
        const documento = r.documento_id && db.prepare('SELECT 1 FROM documentos WHERE id=?').get(r.documento_id) ? r.documento_id : null;
        if (r.documento_id && !documento) return;
        const colecao = r.colecao_id && db.prepare('SELECT 1 FROM collections WHERE id=?').get(r.colecao_id) ? r.colecao_id : null;
        if (!colecao && !curso && !documento) semCategoria.push({ fila: 'flashcard', id: r.id });
        const aula =
          curso && r.aula_rel_path
            ? ((db.prepare('SELECT id FROM lessons WHERE course_id=? AND rel_path=?').get(curso, r.aula_rel_path) as { id: string } | undefined)?.id ?? null)
            : null;
        // O Anki é de cada máquina, mas a conta do AnkiWeb é a mesma: quem criou o
        // card manda ao Anki dele. Card que desce não fica pendente aqui (viraria
        // nota duplicada); um pendente local (edição feita aqui) continua.
        db.prepare(
          `INSERT INTO flashcards (id, course_id, lesson_id, minuto_sec, documento_id, pagina, collection_id, frente, verso, anki_note_id, pendente,
             criado_em, atualizado_em)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
           ON CONFLICT(id) DO UPDATE SET course_id=excluded.course_id, lesson_id=excluded.lesson_id, minuto_sec=excluded.minuto_sec,
             documento_id=excluded.documento_id, pagina=excluded.pagina, collection_id=excluded.collection_id,
             frente=excluded.frente, verso=excluded.verso, anki_note_id=COALESCE(excluded.anki_note_id, anki_note_id),
             atualizado_em=excluded.atualizado_em`,
        ).run(r.id, curso, aula, r.minuto_sec ?? null, documento, r.pagina ?? null, colecao, r.frente, r.verso, r.anki_note_id ?? null, r.criado_em, String(r.atualizado_em));
        return;
      }
      case 'pastas_por_maquina':
        if (r.maquina_id !== maquinaId()) return;
        db.prepare("UPDATE courses SET root_path=? WHERE id=? AND source='local'").run(r.caminho, r.curso_id);
        return;
      case 'documentos': {
        if (bool(r.excluido)) {
          db.prepare('DELETE FROM documentos WHERE id=?').run(r.id);
          return;
        }
        const local = db.prepare('SELECT leitura_em FROM documentos WHERE id=?').get(r.id) as { leitura_em: string | null } | undefined;
        const agora = new Date().toISOString();
        const colecaoDoc = r.colecao_id && db.prepare('SELECT 1 FROM collections WHERE id=?').get(r.colecao_id) ? r.colecao_id : null;
        if (!colecaoDoc) semCategoria.push({ fila: 'documento', id: r.id });
        if (!local) {
          // Sem caminho: o PDF é de outra máquina até a pessoa re-apontar (ou até a
          // linha de documentos_por_maquina desta máquina descer, logo depois).
          db.prepare(
            `INSERT INTO documentos (id, titulo, tipo, collection_id, caminho, tamanho, paginas, pagina, lido, lido_em, leitura_em, criado_em, atualizado_em,
               origem, drive_id, drive_resource_keys)
             VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            r.id, r.titulo, r.tipo ?? null, colecaoDoc, r.tamanho ?? 0, r.paginas ?? null, r.pagina ?? 1, bool(r.lido) ? 1 : 0,
            r.lido_em ?? null, r.leitura_em ?? null, r.criado_em, agora,
            r.origem === 'drive' ? 'drive' : 'local', r.drive_id ?? null, r.drive_resource_keys ?? null,
          );
          return;
        }
        // A leitura vale a mais recente (a mesma regra de mesclar_leitura na nuvem).
        const recente = !local.leitura_em || (r.leitura_em != null && String(r.leitura_em) >= local.leitura_em);
        db.prepare(
          `UPDATE documentos SET titulo=?, tipo=?, collection_id=?, paginas=COALESCE(?, paginas), atualizado_em=? WHERE id=?`,
        ).run(r.titulo, r.tipo ?? null, colecaoDoc, r.paginas ?? null, agora, r.id);
        if (recente) {
          db.prepare('UPDATE documentos SET pagina=?, lido=?, lido_em=?, leitura_em=? WHERE id=?').run(
            r.pagina ?? 1, bool(r.lido) ? 1 : 0, r.lido_em ?? null, r.leitura_em ?? null, r.id,
          );
        }
        return;
      }
      case 'documentos_por_maquina':
        if (r.maquina_id !== maquinaId()) return;
        db.prepare('UPDATE documentos SET caminho=? WHERE id=?').run(r.caminho, r.documento_id);
        return;
      case 'pomodoros': {
        const col = r.colecao_id && db.prepare('SELECT 1 FROM collections WHERE id=?').get(r.colecao_id) ? r.colecao_id : null;
        db.prepare(
          `INSERT INTO pomodoros (id, collection_id, inicio, fim, minutos, dia) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET collection_id=excluded.collection_id`,
        ).run(r.id, col, r.inicio, r.fim, r.minutos, String(r.dia).slice(0, 10));
        return;
      }
      case 'tempo_aula': {
        const col = r.colecao_id && db.prepare('SELECT 1 FROM collections WHERE id=?').get(r.colecao_id) ? r.colecao_id : null;
        // O tempo só cresce: a linha desta máquina aqui pode estar à frente da nuvem.
        db.prepare(
          `INSERT INTO tempo_aula (id, dia, course_id, collection_id, segundos) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET segundos=MAX(segundos, excluded.segundos), collection_id=excluded.collection_id`,
        ).run(r.id, String(r.dia).slice(0, 10), r.curso_id ?? null, col, r.segundos ?? 0);
        return;
      }
      case 'revisoes': {
        if (!db.prepare('SELECT 1 FROM courses WHERE id=?').get(r.curso_id)) return;
        // Marcar e desmarcar valem a escolha mais recente, nos dois sentidos (a mesma regra de mesclar_revisao na nuvem).
        const local = db.prepare('SELECT alterado_em FROM revisoes WHERE id=?').get(r.id) as { alterado_em: string } | undefined;
        if (local && Date.parse(local.alterado_em) > Date.parse(String(r.alterado_em))) return;
        db.prepare(
          `INSERT INTO revisoes (id, periodo, course_id, rel_path, revisada, alterado_em) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET periodo=excluded.periodo, revisada=excluded.revisada, alterado_em=excluded.alterado_em`,
        ).run(r.id, r.periodo, r.curso_id, r.rel_path, bool(r.revisada) ? 1 : 0, new Date(String(r.alterado_em)).toISOString());
        return;
      }
    }
  }

  async function descer(token: string): Promise<boolean> {
    let mudou = false;
    const cursosTocados = new Set<string>();
    for (const tabela of DESCIDA) {
      for (;;) {
        const marca = lerEstado(`marca.${tabela}`);
        let linhas: Array<Record<string, unknown>>;
        try {
          linhas = await supabase.mudancas(token, tabela, marca, PAGINA);
        } catch (e) {
          if (tabelaAusente(tabela, e)) break;
          throw e;
        }
        if (!linhas.length) break;
        aplicando(() => {
          for (const r of linhas) aplicar(tabela, r, cursosTocados);
          gravarEstado(`marca.${tabela}`, String(linhas[linhas.length - 1].atualizado_em));
        });
        mudou = true;
        if (linhas.length < PAGINA) break;
      }
    }
    if (capas.size) {
      aplicando(() => {
        for (const [curso, rel] of capas) {
          db.prepare('UPDATE courses SET poster_lesson_id=(SELECT id FROM lessons WHERE course_id=? AND rel_path=?) WHERE id=?').run(
            curso,
            rel,
            curso,
          );
        }
      });
      capas.clear();
    }
    if (semCategoria.length) {
      const tabelaDe = { curso: 'courses', documento: 'documentos', flashcard: 'flashcards' } as const;
      const fila = db.prepare('INSERT OR IGNORE INTO nuvem_fila (tabela, chave) VALUES (?, ?)');
      transaction(db, () => {
        for (const { fila: f, id } of semCategoria) {
          const c = db.prepare(`SELECT collection_id FROM ${tabelaDe[f]} WHERE id=?`).get(id) as { collection_id: string | null } | undefined;
          if (!c?.collection_id) continue;
          fila.run('colecao', c.collection_id);
          fila.run(f, id);
        }
      });
      semCategoria.length = 0;
    }
    return mudou;
  }

  async function rodar(): Promise<EstadoNuvem> {
    est.sincronizando = true;
    try {
      const token = await deps.token();
      await subir(token);
      if (await descer(token)) deps.aoMudarCache?.();
      est.erro = null;
      est.ultimaSincronizacao = new Date().toISOString();
    } catch (e) {
      est.erro = tipoDaFalha(e);
    } finally {
      est.sincronizando = false;
      est.pendentes = pendentes();
    }
    return { ...est };
  }

  const sinc: Sincronizador = {
    sincronizar() {
      rodando ??= rodar().finally(() => {
        rodando = null;
      });
      return rodando;
    },
    estado: () => ({ ...est, pendentes: pendentes() }),
    aoEntrar(userId) {
      const dono = lerEstado('dono');
      if (dono && dono !== userId) {
        // Outra conta nesta máquina: a biblioteca da anterior não pode aparecer
        // para ela. Downloads e conversões ficam (são arquivos desta máquina).
        aplicando(() => {
          db.prepare('DELETE FROM flashcards').run();
          db.prepare('DELETE FROM pomodoros').run();
          db.prepare('DELETE FROM tempo_aula').run();
          db.prepare('DELETE FROM revisoes').run();
          db.prepare('DELETE FROM documentos').run();
          db.prepare('DELETE FROM courses').run();
          db.prepare('DELETE FROM collections').run();
          db.prepare('DELETE FROM nuvem_fila').run();
          db.prepare("DELETE FROM nuvem_estado WHERE chave LIKE 'marca.%'").run();
        });
      } else if (!dono) {
        // Primeira conta nesta máquina: tudo o que já existe aqui sobe para ela.
        transaction(db, () => {
          db.exec(`
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'colecao', id FROM collections;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'curso', id FROM courses;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave)
              SELECT 'aula', json_object('curso', course_id, 'rel', rel_path) FROM lessons;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'progresso', lesson_id FROM progress;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'flashcard', id FROM flashcards;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'documento', id FROM documentos;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'pomodoro', id FROM pomodoros;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'tempo_aula', id FROM tempo_aula;
            INSERT OR IGNORE INTO nuvem_fila (tabela, chave) SELECT 'revisao', id FROM revisoes;
          `);
        });
      }
      gravarEstado('dono', userId);
      void sinc.sincronizar();
    },
    aoSair() {
      est.erro = null;
      est.ultimaSincronizacao = null;
    },
    iniciar(intervaloMs = 60_000) {
      if (timer) return;
      void sinc.sincronizar();
      timer = setInterval(() => void sinc.sincronizar(), intervaloMs);
      timer.unref();
    },
    parar() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
  return sinc;
}
