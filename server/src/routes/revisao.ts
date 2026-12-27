import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db';
import { diaLocal } from './estudo';

// A lista de revisão do menu principal. A pessoa marca "Revisar" numa aula e escolhe
// o prazo (amanhã, em 1 semana, em 1 mês); a lista junta as aulas por curso e
// módulo, com uma caixinha por módulo. O que passou do prazo sem revisão vai para
// "Não revisadas", com um alerta vermelho que só sai revisando. O que foi revisado
// fica como histórico, com a data.
//
// Cada marcação é uma linha de `revisoes` (v18, sincronizada): a aula é curso +
// rel_path (o id da aula é de cada máquina), `periodo` guarda o prazo
// ("prazo:2026-12-08") ou "fora" (a pessoa tirou da revisão), `revisada` diz se foi
// feita e `alterado_em`, quando (vale o mais novo entre máquinas). Marcar de novo uma
// aula já revisada cria outra linha: o histórico fica. As linhas antigas, das listas
// automáticas ("dia:", "semana:", "mes:"), ficam de fora.

export type Prazo = 'dia' | 'semana' | 'mes';
const DIAS_DO_HISTORICO = 30;
const MAX_AULAS_POR_PEDIDO = 2000;

export interface AulaRevisao {
  id: string;
  titulo: string;
}
export interface GrupoRevisao {
  /** Curso + módulo (+ o dia, no histórico): o que a caixinha marca e o 🆔 da tarefa no Obsidian. */
  chave: string;
  cursoId: string;
  curso: string;
  modulo: string | null;
  /** O prazo mais curto entre as aulas do grupo. */
  prazo: string;
  /** No histórico: o dia em que foi revisado. */
  revisadaEm: string | null;
  aulas: AulaRevisao[];
}
export interface ListasRevisao {
  pendentes: GrupoRevisao[];
  atrasadas: GrupoRevisao[];
  revisadas: GrupoRevisao[];
}

export function prazoDe(p: Prazo, agora = new Date()): string {
  const hoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
  if (p === 'dia') return diaLocal(new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 1));
  if (p === 'semana') return diaLocal(new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 7));
  return diaLocal(new Date(hoje.getFullYear(), hoje.getMonth() + 1, hoje.getDate()));
}

export const chaveDoGrupo = (cursoId: string, modulo: string | null, dia = '') =>
  'rv' + createHash('sha256').update(`${cursoId}|${modulo ?? ''}|${dia}`).digest('hex').slice(0, 10);

interface Linha {
  id: string;
  periodo: string;
  course_id: string;
  rel_path: string;
  revisada: number;
  alterado_em: string;
  aula: string;
  titulo: string;
  modulo: string | null;
  curso: string;
}

/** As três listas do momento. */
export function listasDeRevisao(db: Db, agora = new Date()): ListasRevisao {
  const hoje = diaLocal(agora);
  const corte = new Date(agora.getTime() - (DIAS_DO_HISTORICO + 1) * 86_400_000).toISOString();
  const linhas = db
    .prepare(
      `SELECT r.id, r.periodo, r.course_id, r.rel_path, r.revisada, r.alterado_em,
              l.id AS aula, COALESCE(l.titulo_editado, l.title) AS titulo, l.module AS modulo, c.title AS curso
       FROM revisoes r
       JOIN lessons l ON l.course_id = r.course_id AND l.rel_path = r.rel_path
       JOIN courses c ON c.id = r.course_id
       WHERE r.periodo LIKE 'prazo:%' AND (r.revisada = 0 OR r.alterado_em >= ?)
       ORDER BY c.title COLLATE NOCASE, l.module_order, l.order_index`,
    )
    .all(corte) as unknown as Linha[];

  const juntar = (lista: Linha[], diaDoGrupo: (l: Linha) => string) => {
    const grupos = new Map<string, GrupoRevisao>();
    for (const l of lista) {
      const prazo = l.periodo.slice('prazo:'.length);
      const dia = diaDoGrupo(l);
      const chave = chaveDoGrupo(l.course_id, l.modulo, dia);
      let g = grupos.get(chave);
      if (!g) {
        grupos.set(chave, (g = { chave, cursoId: l.course_id, curso: l.curso, modulo: l.modulo, prazo, revisadaEm: dia || null, aulas: [] }));
      }
      if (prazo < g.prazo) g.prazo = prazo;
      if (!g.aulas.some((a) => a.id === l.aula)) g.aulas.push({ id: l.aula, titulo: l.titulo });
    }
    return [...grupos.values()];
  };

  const abertas = juntar(
    linhas.filter((l) => !l.revisada),
    () => '',
  );
  return {
    pendentes: abertas.filter((g) => g.prazo >= hoje).sort((a, b) => a.prazo.localeCompare(b.prazo)),
    atrasadas: abertas.filter((g) => g.prazo < hoje).sort((a, b) => a.prazo.localeCompare(b.prazo)),
    revisadas: juntar(
      linhas.filter((l) => l.revisada),
      (l) => diaLocal(new Date(l.alterado_em)),
    ).sort((a, b) => (b.revisadaEm ?? '').localeCompare(a.revisadaEm ?? '')),
  };
}

const gravar = (db: Db) =>
  db.prepare(
    `INSERT INTO revisoes (id, periodo, course_id, rel_path, revisada, alterado_em) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET periodo = excluded.periodo, revisada = excluded.revisada, alterado_em = excluded.alterado_em`,
  );

/** A marcação aberta (não revisada) de uma aula, se houver. */
function aberta(db: Db, courseId: string, rel: string) {
  return db
    .prepare("SELECT id, periodo FROM revisoes WHERE course_id=? AND rel_path=? AND revisada=0 AND periodo LIKE 'prazo:%' ORDER BY alterado_em DESC LIMIT 1")
    .get(courseId, rel) as { id: string; periodo: string } | undefined;
}

/** "Revisar" na aula: põe na lista com o prazo, troca o prazo, ou tira (prazo null). */
export function marcarParaRevisar(db: Db, aulas: string[], prazo: Prazo | null): void {
  const aula = db.prepare('SELECT course_id, rel_path FROM lessons WHERE id=?');
  const agora = new Date().toISOString();
  for (const id of aulas) {
    const a = aula.get(id) as { course_id: string; rel_path: string } | undefined;
    if (!a) continue;
    const atual = aberta(db, a.course_id, a.rel_path);
    if (prazo === null) {
      if (atual) gravar(db).run(atual.id, 'fora', a.course_id, a.rel_path, 0, agora);
      continue;
    }
    // O id é novo a cada marcação: a aula revisada e marcada de novo não apaga o histórico.
    const rid = atual?.id ?? createHash('sha256').update(`${a.course_id}|${a.rel_path}|${randomUUID()}`).digest('hex').slice(0, 32);
    gravar(db).run(rid, `prazo:${prazoDe(prazo)}`, a.course_id, a.rel_path, 0, agora);
  }
}

/** A caixinha do grupo: revisa (ou desfaz) as aulas dele. */
export function marcarRevisadas(db: Db, aulas: string[], revisada: boolean): void {
  const aula = db.prepare('SELECT course_id, rel_path FROM lessons WHERE id=?');
  const agora = new Date().toISOString();
  for (const id of aulas) {
    const a = aula.get(id) as { course_id: string; rel_path: string } | undefined;
    if (!a) continue;
    if (revisada) {
      const atual = aberta(db, a.course_id, a.rel_path);
      if (atual) gravar(db).run(atual.id, atual.periodo, a.course_id, a.rel_path, 1, agora);
    } else {
      // Desfazer: a revisão mais recente dela volta a ficar aberta.
      const ultima = db
        .prepare("SELECT id, periodo FROM revisoes WHERE course_id=? AND rel_path=? AND revisada=1 AND periodo LIKE 'prazo:%' ORDER BY alterado_em DESC LIMIT 1")
        .get(a.course_id, a.rel_path) as { id: string; periodo: string } | undefined;
      if (ultima && !aberta(db, a.course_id, a.rel_path)) gravar(db).run(ultima.id, ultima.periodo, a.course_id, a.rel_path, 0, agora);
    }
  }
}

/** O prazo aberto da aula (para o botão "Revisar" do player e da lista). */
export function prazoDaAula(db: Db, lessonId: string): string | null {
  const a = db.prepare('SELECT course_id, rel_path FROM lessons WHERE id=?').get(lessonId) as { course_id: string; rel_path: string } | undefined;
  if (!a) return null;
  return aberta(db, a.course_id, a.rel_path)?.periodo.slice('prazo:'.length) ?? null;
}

const aulasValidas = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= MAX_AULAS_POR_PEDIDO && v.every((x) => typeof x === 'string');

export async function revisaoRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    aoMarcar?: () => void;
    mandarParaObsidian?: (chave: string) => Promise<boolean>;
    /** Se o Obsidian está ligado (o botão aparece) e o que já foi mandado. */
    noObsidian?: () => { ativo: boolean; mandados: string[] };
  },
): Promise<void> {
  const { db } = opts;

  app.get('/api/revisao', async () => ({ ...listasDeRevisao(db), obsidian: opts.noObsidian?.() ?? { ativo: false, mandados: [] } }));

  app.get('/api/revisao/aulas/:id', async (req) => ({ prazo: prazoDaAula(db, (req.params as { id: string }).id) }));

  // "Revisar" na aula (prazo) ou tirar da lista (prazo null).
  app.put('/api/revisao/aulas', async (req, reply) => {
    const b = (req.body ?? {}) as { aulas?: unknown; prazo?: unknown };
    if (!aulasValidas(b.aulas) || !(b.prazo === null || b.prazo === 'dia' || b.prazo === 'semana' || b.prazo === 'mes')) {
      return reply.code(400).send({ error: 'invalido' });
    }
    marcarParaRevisar(db, b.aulas, b.prazo as Prazo | null);
    opts.aoMarcar?.();
    return reply.code(204).send();
  });

  // A caixinha do grupo.
  app.put('/api/revisao', async (req, reply) => {
    const b = (req.body ?? {}) as { aulas?: unknown; revisada?: unknown };
    if (!aulasValidas(b.aulas) || typeof b.revisada !== 'boolean') return reply.code(400).send({ error: 'invalido' });
    marcarRevisadas(db, b.aulas, b.revisada);
    // O Obsidian recebe a mudança logo, sem esperar o minuto.
    opts.aoMarcar?.();
    return reply.code(204).send();
  });

  // Mandar um grupo para o Obsidian (só quando a pessoa pede).
  app.post('/api/revisao/obsidian', async (req, reply) => {
    const chave = (req.body as { chave?: unknown } | undefined)?.chave;
    if (typeof chave !== 'string' || !/^rv[0-9a-f]{10}$/.test(chave)) return reply.code(400).send({ error: 'invalido' });
    if (!opts.mandarParaObsidian) return reply.code(503).send({ error: 'sem-obsidian' });
    const ok = await opts.mandarParaObsidian(chave);
    return ok ? reply.code(204).send() : reply.code(409).send({ error: 'obsidian-indisponivel' });
  });
}
