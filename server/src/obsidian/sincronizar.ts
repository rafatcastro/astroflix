import { createHash } from 'node:crypto';
import type { Db } from '../db';
import { diaLocal } from '../routes/estudo';
import { listasDeRevisao, marcarAulas, type ListaRevisao } from '../routes/revisao';
import { FalhaObsidian, type CliObsidian } from './cli';

// A lista de revisão no Obsidian, em ida e volta (a pessoa revisa pelo plugin Tasks).
// Cada módulo de cada lista vira uma tarefa com data final e um `🆔`, que é como ela
// é reconhecida depois. O que mudou de cada lado se descobre comparando com o último
// estado combinado (`obsidian.tarefas` em settings): mudou no Obsidian, as aulas do
// módulo são marcadas aqui; mudou aqui, a tarefa é marcada lá. A tarefa que a pessoa
// apagou da nota não volta: só vai o que nunca foi mandado.

export interface ConfigObsidian {
  ativo: boolean;
  /** O nome do cofre (`vault=`); null = o que estiver aberto. */
  cofre: string | null;
  /** O caminho da nota dentro do cofre. */
  nota: string;
}
export type ErroObsidian = 'sem-cli' | 'fechado' | 'falhou' | null;
export interface EstadoObsidian {
  config: ConfigObsidian;
  temCli: boolean;
  aberto: boolean;
  ultima: string | null;
  erro: ErroObsidian;
  mensagem: string | null;
}

const CHAVE_CONFIG = 'obsidian.config';
const CHAVE_TAREFAS = 'obsidian.tarefas';
const CHAVE_TITULOS = 'obsidian.titulos';
export const NOTA_PADRAO = 'Revisões.md';

type Combinado = Record<string, { periodo: string; feito: boolean }>;

function ler<T>(db: Db, chave: string, padrao: T): T {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(chave) as { value: string } | undefined;
  if (!r) return padrao;
  try {
    return JSON.parse(r.value) as T;
  } catch {
    return padrao;
  }
}
function gravar(db: Db, chave: string, valor: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(chave, JSON.stringify(valor));
}

export const lerConfig = (db: Db): ConfigObsidian => ({ ativo: false, cofre: null, nota: NOTA_PADRAO, ...ler<Partial<ConfigObsidian>>(db, CHAVE_CONFIG, {}) });
export const gravarConfig = (db: Db, c: ConfigObsidian) => gravar(db, CHAVE_CONFIG, c);

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const dataBr = (dia: string, comAno = true) => {
  const [a, m, d] = dia.split('-');
  return comAno ? `${d}/${m}/${a}` : `${d}/${m}`;
};
const mais = (dia: string, n: number) => {
  const [a, m, d] = dia.split('-').map(Number);
  return diaLocal(new Date(a, m - 1, d + n));
};

/** A data final da lista: ontem vence hoje, a semana passada no domingo desta, o mês passado no fim deste. */
export function dataFinal(l: ListaRevisao): string {
  if (l.tipo === 'dia') return mais(l.ate, 1);
  if (l.tipo === 'semana') return mais(l.ate, 7);
  const [a, m] = l.ate.split('-').map(Number);
  return diaLocal(new Date(a, m + 1, 0));
}

export function tituloDoPeriodo(l: ListaRevisao): string {
  if (l.tipo === 'dia') return `Revisão de ontem · ${dataBr(l.de)}`;
  if (l.tipo === 'semana') return `Revisão da semana · ${dataBr(l.de, false)} a ${dataBr(l.ate)}`;
  const [a, m] = l.de.split('-').map(Number);
  return `Revisão do mês · ${MESES[m - 1]} de ${a}`;
}

// O `\` e a quebra de linha teriam sentido para a CLI ("Use \n for newline").
const limpo = (t: string) => t.replace(/[\\\r\n]+/g, ' ').trim();

interface Unidade {
  id: string;
  lista: ListaRevisao;
  aulas: string[];
  feito: boolean;
  linha: string;
}

function unidadesDe(listas: ListaRevisao[]): Unidade[] {
  const r: Unidade[] = [];
  for (const l of listas) {
    const vence = dataFinal(l);
    for (const c of l.cursos) {
      for (const m of c.modulos) {
        const id = 'rv' + createHash('sha256').update(`${l.periodo}|${c.id}|${m.nome ?? ''}`).digest('hex').slice(0, 10);
        const n = m.aulas.length;
        // Módulo meio revisado ainda não está revisado.
        const feito = m.aulas.every((a) => a.revisada);
        const nome = m.nome ? `${limpo(c.titulo)} — ${limpo(m.nome.split('/').filter(Boolean).pop() ?? m.nome)}` : limpo(c.titulo);
        r.push({
          id,
          lista: l,
          aulas: m.aulas.map((a) => a.id),
          feito,
          linha: `- [${feito ? 'x' : ' '}] Revisar ${nome} (${n} aula${n === 1 ? '' : 's'}) 📅 ${vence} 🆔 ${id}`,
        });
      }
    }
  }
  return r;
}

interface TarefaNaNota {
  linha: string;
  feito: boolean;
}

export function criarServicoObsidian(db: Db, cli: CliObsidian | null) {
  let ultima: string | null = null;
  let erro: ErroObsidian = null;
  let mensagem: string | null = null;
  let rodando: Promise<void> | null = null;
  let agendado: NodeJS.Timeout | undefined;
  let intervalo: NodeJS.Timeout | undefined;

  async function rodar(): Promise<void> {
    const cfg = lerConfig(db);
    if (!cfg.ativo) return;
    if (!cli) return void (erro = 'sem-cli');
    if (!cli.aberto()) return void (erro = 'fechado');
    const cofre = cfg.cofre ? [`vault=${cfg.cofre}`] : [];
    try {
      let notaExiste = true;
      let lidas: Array<{ status: string; text: string; line: string | number }> = [];
      try {
        lidas = JSON.parse(await cli.rodar([...cofre, 'tasks', `path=${cfg.nota}`, 'format=json'])) as typeof lidas;
      } catch (e) {
        if (!(e instanceof FalhaObsidian && /not found/i.test(e.message) && !/vault/i.test(e.message))) throw e;
        notaExiste = false;
      }
      const naNota = new Map<string, TarefaNaNota>();
      for (const t of Array.isArray(lidas) ? lidas : []) {
        const id = /🆔\s*([A-Za-z0-9_-]+)/u.exec(t.text ?? '')?.[1];
        if (id) naNota.set(id, { linha: String(t.line), feito: /^[xX]$/.test(t.status) });
      }

      const unidades = unidadesDe(listasDeRevisao(db));
      const combinado = ler<Combinado>(db, CHAVE_TAREFAS, {});
      const novos: Unidade[] = [];
      for (const u of unidades) {
        const antes = combinado[u.id];
        const la = naNota.get(u.id);
        if (!la) {
          // Nunca mandada: vai agora. Mandada e sumida: a pessoa apagou, fica assim.
          if (!antes) {
            novos.push(u);
            combinado[u.id] = { periodo: u.lista.periodo, feito: u.feito };
          }
          continue;
        }
        // Vista pela primeira vez aqui (criada por outra máquina, com o cofre sincronizado):
        // o ponto de partida é o estado do app.
        const base = antes?.feito ?? u.feito;
        if (la.feito !== base) {
          marcarAulas(db, u.lista.periodo, u.aulas, la.feito);
          combinado[u.id] = { periodo: u.lista.periodo, feito: la.feito };
        } else if (u.feito !== base) {
          await cli.rodar([...cofre, 'task', `ref=${cfg.nota}:${la.linha}`, u.feito ? 'done' : 'todo']);
          combinado[u.id] = { periodo: u.lista.periodo, feito: u.feito };
        } else {
          combinado[u.id] = { periodo: u.lista.periodo, feito: base };
        }
      }

      // Depois das marcações, porque acrescentar no fim não muda as linhas de cima.
      if (novos.length) {
        if (!notaExiste) {
          await cli.rodar([...cofre, 'create', `path=${cfg.nota}`, `content=# Revisões\\n\\nTarefas criadas pelo Astroflix a partir das aulas concluídas.`]);
        }
        const titulos = new Set(ler<string[]>(db, CHAVE_TITULOS, []));
        const porLista = new Map<string, Unidade[]>();
        for (const u of novos) porLista.set(u.lista.periodo, [...(porLista.get(u.lista.periodo) ?? []), u]);
        for (const [periodo, us] of porLista) {
          const titulo = tituloDoPeriodo(us[0].lista);
          // O título do período vai uma vez; o que chega depois (aula concluída noutra
          // máquina) entra embaixo dele.
          const comTitulo = !titulos.has(periodo) || !notaExiste;
          const linhas = us.map((u) => u.linha).join('\\n');
          if (comTitulo) await cli.rodar([...cofre, 'append', `path=${cfg.nota}`, `content=\\n## ${titulo}\\n${linhas}`]);
          else await cli.rodar([...cofre, 'append', `path=${cfg.nota}`, `heading=${titulo}`, `content=${linhas}`]);
          titulos.add(periodo);
        }
        const vivos = new Set(unidades.map((u) => u.lista.periodo));
        gravar(db, CHAVE_TITULOS, [...titulos].filter((p) => vivos.has(p)));
      }

      // Só os períodos de agora: os que passaram não voltam a ser listados.
      const vivos = new Set(unidades.map((u) => u.lista.periodo));
      gravar(db, CHAVE_TAREFAS, Object.fromEntries(Object.entries(combinado).filter(([, v]) => vivos.has(v.periodo))));
      ultima = new Date().toISOString();
      erro = null;
      mensagem = null;
    } catch (e) {
      erro = 'falhou';
      mensagem = e instanceof Error ? e.message : String(e);
    }
  }

  const servico = {
    sincronizar(): Promise<void> {
      rodando ??= rodar().finally(() => {
        rodando = null;
      });
      return rodando;
    },
    /** Logo depois de marcar no app, juntando cliques seguidos num envio só. */
    agendar(): void {
      clearTimeout(agendado);
      agendado = setTimeout(() => void servico.sincronizar(), 1500);
      agendado.unref();
    },
    iniciar(): void {
      void servico.sincronizar();
      intervalo = setInterval(() => void servico.sincronizar(), 60_000);
      intervalo.unref();
    },
    parar(): void {
      clearInterval(intervalo);
      clearTimeout(agendado);
    },
    estado(): EstadoObsidian {
      return { config: lerConfig(db), temCli: !!cli, aberto: !!cli?.aberto(), ultima, erro, mensagem };
    },
  };
  return servico;
}
export type ServicoObsidian = ReturnType<typeof criarServicoObsidian>;
