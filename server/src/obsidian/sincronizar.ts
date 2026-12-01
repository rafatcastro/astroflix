import type { Db } from '../db';
import { listasDeRevisao, marcarRevisadas, type GrupoRevisao } from '../routes/revisao';
import { FalhaObsidian, type CliObsidian } from './cli';

// A lista de revisão no Obsidian (plugin Tasks), só quando a pessoa pede: o botão
// "Obsidian" de um item manda aquele curso › módulo como tarefa, com o prazo como
// data final e um `🆔`, que é como ela é reconhecida depois. Daí em diante, marcar de
// um lado marca do outro: a cada minuto (e logo depois de marcar no app), só com o
// Obsidian aberto, compara-se com o último estado combinado (`obsidian.tarefas`).
// A tarefa que a pessoa apagou da nota é esquecida.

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
export const NOTA_PADRAO = 'Revisões.md';

type Combinado = Record<string, { feito: boolean }>;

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

// O `\` e a quebra de linha teriam sentido para a CLI ("Use \n for newline").
const limpo = (t: string) => t.replace(/[\\\r\n]+/g, ' ').trim();

function linhaDe(g: GrupoRevisao): string {
  const n = g.aulas.length;
  const nome = g.modulo ? `${limpo(g.curso)} — ${limpo(g.modulo.split('/').filter(Boolean).pop() ?? g.modulo)}` : limpo(g.curso);
  return `- [ ] Revisar ${nome} (${n} aula${n === 1 ? '' : 's'}) 📅 ${g.prazo} 🆔 ${g.chave}`;
}

export function criarServicoObsidian(db: Db, cli: CliObsidian | null) {
  let ultima: string | null = null;
  let erro: ErroObsidian = null;
  let mensagem: string | null = null;
  let rodando: Promise<void> | null = null;
  let agendado: NodeJS.Timeout | undefined;
  let intervalo: NodeJS.Timeout | undefined;

  const cofreDe = (cfg: ConfigObsidian) => (cfg.cofre ? [`vault=${cfg.cofre}`] : []);

  /** As tarefas da nota, pelo 🆔. null = a nota ainda não existe. */
  async function lerNota(cfg: ConfigObsidian): Promise<Map<string, { linha: string; feito: boolean }> | null> {
    let lidas: Array<{ status: string; text: string; line: string | number }> = [];
    try {
      lidas = JSON.parse(await cli!.rodar([...cofreDe(cfg), 'tasks', `path=${cfg.nota}`, 'format=json'])) as typeof lidas;
    } catch (e) {
      if (e instanceof FalhaObsidian && /not found/i.test(e.message) && !/vault/i.test(e.message)) return null;
      throw e;
    }
    const naNota = new Map<string, { linha: string; feito: boolean }>();
    for (const t of Array.isArray(lidas) ? lidas : []) {
      const id = /🆔\s*([A-Za-z0-9_-]+)/u.exec(t.text ?? '')?.[1];
      if (id) naNota.set(id, { linha: String(t.line), feito: /^[xX]$/.test(t.status) });
    }
    return naNota;
  }

  async function rodar(): Promise<void> {
    const cfg = lerConfig(db);
    const combinado = ler<Combinado>(db, CHAVE_TAREFAS, {});
    if (!cfg.ativo || !Object.keys(combinado).length) return;
    if (!cli) return void (erro = 'sem-cli');
    if (!cli.aberto()) return void (erro = 'fechado');
    try {
      const naNota = (await lerNota(cfg)) ?? new Map();
      const listas = listasDeRevisao(db);
      const abertos = new Map([...listas.pendentes, ...listas.atrasadas].map((g) => [g.chave, g]));
      for (const [chave, antes] of Object.entries(combinado)) {
        const la = naNota.get(chave);
        // Apagada da nota: esquecida.
        if (!la) {
          delete combinado[chave];
          continue;
        }
        const grupo = abertos.get(chave);
        // Fora da lista aberta = revisado no app (ou tirado da revisão).
        const aqui = !grupo;
        if (la.feito && !antes.feito && grupo) {
          marcarRevisadas(db, grupo.aulas.map((a) => a.id), true);
          combinado[chave] = { feito: true };
        } else if (aqui !== antes.feito && aqui && !la.feito) {
          await cli.rodar([...cofreDe(cfg), 'task', `ref=${cfg.nota}:${la.linha}`, 'done']);
          combinado[chave] = { feito: true };
        } else {
          combinado[chave] = { feito: la.feito || aqui };
        }
      }
      gravar(db, CHAVE_TAREFAS, combinado);
      ultima = new Date().toISOString();
      erro = null;
      mensagem = null;
    } catch (e) {
      erro = 'falhou';
      mensagem = e instanceof Error ? e.message : String(e);
    }
  }

  /** O botão "Obsidian" de um item: a tarefa vai para o fim da nota. */
  async function mandar(chave: string): Promise<boolean> {
    const cfg = lerConfig(db);
    if (!cfg.ativo || !cli || !cli.aberto()) return false;
    const listas = listasDeRevisao(db);
    const grupo = [...listas.pendentes, ...listas.atrasadas].find((g) => g.chave === chave);
    if (!grupo) return false;
    try {
      const naNota = await lerNota(cfg);
      if (naNota?.has(chave)) return true;
      if (naNota === null) {
        await cli.rodar([...cofreDe(cfg), 'create', `path=${cfg.nota}`, `content=# Revisões\\n\\nTarefas mandadas pelo Astroflix.\\n`]);
      }
      await cli.rodar([...cofreDe(cfg), 'append', `path=${cfg.nota}`, `content=${linhaDe(grupo)}`]);
      const combinado = ler<Combinado>(db, CHAVE_TAREFAS, {});
      combinado[chave] = { feito: false };
      gravar(db, CHAVE_TAREFAS, combinado);
      ultima = new Date().toISOString();
      erro = null;
      return true;
    } catch (e) {
      erro = 'falhou';
      mensagem = e instanceof Error ? e.message : String(e);
      return false;
    }
  }

  const servico = {
    mandar,
    /** Os itens já mandados (o botão vira "no Obsidian"). */
    mandados: (): string[] => Object.keys(ler<Combinado>(db, CHAVE_TAREFAS, {})),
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
