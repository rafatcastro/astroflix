import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db';
import { diaLocal } from './estudo';

// A lista de revisão do menu principal: o que foi concluído ontem, na semana passada
// e no mês passado, para a pessoa lembrar de revisar. As listas não são guardadas:
// saem de `progress.completed_at` a cada pedido, então o período que passou some
// sozinho (a pessoa escolheu assim: a lista pulada não acumula, a semanal e a mensal
// cobrem depois) e o histórico de antes da v18 já entra. Só a marcação fica no banco.

export type TipoRevisao = 'dia' | 'semana' | 'mes';
export interface Periodo {
  /** A chave gravada em `revisoes.periodo`: `dia:2026-11-28`, `semana:2026-11-23` (a segunda), `mes:2026-10`. */
  chave: string;
  /** Primeiro e último dia local, inclusivos. */
  de: string;
  ate: string;
}

const PERIODO_VALIDO = /^(dia:\d{4}-\d{2}-\d{2}|semana:\d{4}-\d{2}-\d{2}|mes:\d{4}-\d{2})$/;
const MAX_AULAS_POR_PEDIDO = 2000;

/** Ontem, a semana passada (segunda a domingo, como no painel de estudo) e o mês passado, no relógio da pessoa. */
export function periodosDe(agora: Date): Record<TipoRevisao, Periodo> {
  const hoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
  const somar = (d: Date, dias: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + dias);
  const ontem = somar(hoje, -1);
  const segundaPassada = somar(hoje, -((hoje.getDay() + 6) % 7) - 7);
  const inicioMes = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
  const fimMes = new Date(hoje.getFullYear(), hoje.getMonth(), 0);
  return {
    dia: { chave: `dia:${diaLocal(ontem)}`, de: diaLocal(ontem), ate: diaLocal(ontem) },
    semana: { chave: `semana:${diaLocal(segundaPassada)}`, de: diaLocal(segundaPassada), ate: diaLocal(somar(segundaPassada, 6)) },
    mes: { chave: `mes:${diaLocal(inicioMes).slice(0, 7)}`, de: diaLocal(inicioMes), ate: diaLocal(fimMes) },
  };
}

/** O id junta período, curso e aula: a mesma marcação tem o mesmo id em toda máquina. */
export const idDaRevisao = (periodo: string, curso: string, rel: string) =>
  createHash('sha256').update(`${periodo}|${curso}|${rel}`).digest('hex').slice(0, 32);

interface Concluida {
  id: string;
  titulo: string;
  modulo: string | null;
  rel_path: string;
  course_id: string;
  curso: string;
  completed_at: string;
}

export interface ListaRevisao {
  tipo: TipoRevisao;
  periodo: string;
  de: string;
  ate: string;
  cursos: Array<{ id: string; titulo: string; modulos: Array<{ nome: string | null; aulas: Array<{ id: string; titulo: string; revisada: boolean }> }> }>;
}

/** As listas do momento (só as que têm aula), montadas das aulas concluídas. */
export function listasDeRevisao(db: Db, agora: Date = new Date()): ListaRevisao[] {
  const p = periodosDe(agora);
  // O corte grosso em UTC (um dia antes do começo do mês passado) só poupa linhas;
  // quem decide o dia é o diaLocal, porque o SQLite não sabe o fuso da pessoa.
  const [a, m, d] = p.mes.de.split('-').map(Number);
  const corte = new Date(a, m - 1, d - 1).toISOString();
  const concluidas = db
    .prepare(
      `SELECT l.id, COALESCE(l.titulo_editado, l.title) AS titulo, l.module AS modulo, l.rel_path, l.course_id,
              c.title AS curso, p.completed_at
       FROM progress p JOIN lessons l ON l.id = p.lesson_id JOIN courses c ON c.id = l.course_id
       WHERE p.completed = 1 AND p.completed_at IS NOT NULL AND p.completed_at >= ?
       ORDER BY l.module_order, l.order_index`,
    )
    .all(corte) as unknown as Concluida[];
  const marcadas = new Set(
    (
      db
        .prepare('SELECT periodo, course_id, rel_path FROM revisoes WHERE revisada = 1 AND periodo IN (?, ?, ?)')
        .all(p.dia.chave, p.semana.chave, p.mes.chave) as Array<{ periodo: string; course_id: string; rel_path: string }>
    ).map((r) => idDaRevisao(r.periodo, r.course_id, r.rel_path)),
  );
  const comDia = concluidas.map((c) => ({ ...c, dia: diaLocal(new Date(c.completed_at)) }));
  const listas = (['dia', 'semana', 'mes'] as const).flatMap((tipo) => {
    const per = p[tipo];
    const cursos = new Map<string, { id: string; titulo: string; modulos: Map<string, { nome: string | null; aulas: Array<{ id: string; titulo: string; revisada: boolean }> }> }>();
    for (const c of comDia) {
      if (c.dia < per.de || c.dia > per.ate) continue;
      let curso = cursos.get(c.course_id);
      if (!curso) cursos.set(c.course_id, (curso = { id: c.course_id, titulo: c.curso, modulos: new Map() }));
      const chave = c.modulo ?? '';
      let mod = curso.modulos.get(chave);
      if (!mod) curso.modulos.set(chave, (mod = { nome: c.modulo, aulas: [] }));
      mod.aulas.push({ id: c.id, titulo: c.titulo, revisada: marcadas.has(idDaRevisao(per.chave, c.course_id, c.rel_path)) });
    }
    if (!cursos.size) return [];
    return [
      {
        tipo,
        periodo: per.chave,
        de: per.de,
        ate: per.ate,
        cursos: [...cursos.values()]
          .sort((x, y) => x.titulo.localeCompare(y.titulo, 'pt-BR', { numeric: true }))
          .map((c) => ({ id: c.id, titulo: c.titulo, modulos: [...c.modulos.values()] })),
      },
    ];
  });
  return listas;}

/** Marca ou desmarca aulas numa lista (pelo id da aula desta máquina). */
export function marcarAulas(db: Db, periodo: string, aulas: string[], revisada: boolean): void {
  const aula = db.prepare('SELECT course_id, rel_path FROM lessons WHERE id=?');
  const gravar = db.prepare(
    `INSERT INTO revisoes (id, periodo, course_id, rel_path, revisada, alterado_em) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET revisada = excluded.revisada, alterado_em = excluded.alterado_em`,
  );
  const agora = new Date().toISOString();
  for (const id of aulas) {
    const a = aula.get(id) as { course_id: string; rel_path: string } | undefined;
    if (a) gravar.run(idDaRevisao(periodo, a.course_id, a.rel_path), periodo, a.course_id, a.rel_path, revisada ? 1 : 0, agora);
  }
}

export async function revisaoRoutes(app: FastifyInstance, opts: { db: Db; aoMarcar?: () => void }): Promise<void> {
  const { db } = opts;

  app.get('/api/revisao', async () => ({ listas: listasDeRevisao(db) }));

  app.put('/api/revisao', async (req, reply) => {
    const b = (req.body ?? {}) as { periodo?: unknown; aulas?: unknown; revisada?: unknown };
    if (
      typeof b.periodo !== 'string' || !PERIODO_VALIDO.test(b.periodo) || !Array.isArray(b.aulas) || !b.aulas.length ||
      b.aulas.length > MAX_AULAS_POR_PEDIDO || !b.aulas.every((x) => typeof x === 'string') || typeof b.revisada !== 'boolean'
    ) {
      return reply.code(400).send({ error: 'invalido' });
    }
    marcarAulas(db, b.periodo, b.aulas as string[], b.revisada);
    // O Obsidian (se ligado) recebe a mudança logo, sem esperar o minuto.
    opts.aoMarcar?.();
    return reply.code(204).send();
  });
}
