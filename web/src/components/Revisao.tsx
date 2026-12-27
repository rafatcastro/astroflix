import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { api, type GrupoRevisao, type ListasRevisao, type PrazoRevisao } from '../api/client';

// A lista de revisão do menu principal. A pessoa marca "Revisar" numa aula (no player
// ou no botão direito da aula) com um prazo; aqui as aulas aparecem juntas por curso e
// módulo, com uma caixinha por módulo. O que passou do prazo vai para "Não
// revisadas", com o alerta vermelho que só sai revisando. A revisão acontece fora do
// app (é lembrar do conteúdo), então o item é só um lembrete.

const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const dataCurta = (dia: string) => {
  const [, m, d] = dia.split('-').map(Number);
  return `${d} ${MESES_CURTOS[m - 1]}`;
};
// O módulo pode ser um caminho ("Parte 1/Módulo 2"); o último nível basta para lembrar.
const nomeDoModulo = (nome: string) => nome.split('/').filter(Boolean).pop() ?? nome;

export const PRAZOS: { chave: PrazoRevisao; rotulo: string }[] = [
  { chave: 'dia', rotulo: 'Amanhã' },
  { chave: 'semana', rotulo: 'Em 1 semana' },
  { chave: 'mes', rotulo: 'Em 1 mês' },
];

export function useRevisao() {
  return useQuery({ queryKey: ['revisao'], queryFn: api.revisao, refetchInterval: 60_000 });
}

/** O aviso vermelho no topo do menu principal: há revisões que passaram do prazo. */
export function AlertaRevisao() {
  const { data } = useRevisao();
  const n = data?.atrasadas.length ?? 0;
  if (!n) return null;
  return (
    <a
      href="#revisao"
      className="mb-6 flex items-center gap-2 rounded-xl border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-300 hover:bg-red-950/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
    >
      <CircleAlert size={18} aria-hidden className="shrink-0 text-red-400" />
      {n === 1 ? '1 revisão passou do prazo' : `${n} revisões passaram do prazo`}
    </a>
  );
}

export function PainelRevisao() {
  const qc = useQueryClient();
  const { data } = useRevisao();
  const [verRevisadas, setVerRevisadas] = useState(false);
  const [mandando, setMandando] = useState<string | null>(null);
  const marcar = useMutation({
    mutationFn: api.marcarRevisao,
    // Otimista: o grupo sai da lista na hora; um erro devolve o que estava.
    onMutate: async (b) => {
      await qc.cancelQueries({ queryKey: ['revisao'] });
      const antes = qc.getQueryData<ListasRevisao>(['revisao']);
      const ids = new Set(b.aulas);
      const sem = (gs: GrupoRevisao[]) => gs.filter((g) => !g.aulas.every((a) => ids.has(a.id)));
      if (b.revisada) qc.setQueryData<ListasRevisao>(['revisao'], (d) => d && { ...d, pendentes: sem(d.pendentes), atrasadas: sem(d.atrasadas) });
      return { antes };
    },
    onError: (_e, _b, ctx) => ctx?.antes && qc.setQueryData(['revisao'], ctx.antes),
    onSettled: () => qc.invalidateQueries({ queryKey: ['revisao'] }),
  });
  if (!data || (!data.pendentes.length && !data.atrasadas.length && !data.revisadas.length)) return null;

  const revisar = (g: GrupoRevisao, revisada: boolean) => marcar.mutate({ aulas: g.aulas.map((a) => a.id), revisada });
  const mandar = async (g: GrupoRevisao) => {
    setMandando(g.chave);
    await api.mandarRevisaoParaObsidian(g.chave).catch(() => undefined);
    setMandando(null);
    void qc.invalidateQueries({ queryKey: ['revisao'] });
  };
  const obsidian = data.obsidian;
  const item = (g: GrupoRevisao, tipo: 'pendente' | 'atrasada' | 'revisada') => (
    <li key={g.chave} className="flex items-start gap-3 px-4 py-3">
      <input
        type="checkbox"
        checked={tipo === 'revisada'}
        onChange={(e) => revisar(g, e.target.checked)}
        aria-label={`${tipo === 'revisada' ? 'Desfazer a revisão de' : 'Revisado:'} ${g.curso}${g.modulo ? ` › ${nomeDoModulo(g.modulo)}` : ''}`}
        className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      />
      <div className="min-w-0 flex-1">
        <div className={`flex items-center gap-1.5 text-sm ${tipo === 'revisada' ? 'text-neutral-400' : 'font-medium text-neutral-100'}`}>
          {tipo === 'atrasada' && <CircleAlert size={16} aria-label="Passou do prazo" className="shrink-0 text-red-500" />}
          <span className="truncate" title={`${g.curso}${g.modulo ? ` › ${g.modulo}` : ''}`}>
            {g.curso}
            {g.modulo && <span className="text-neutral-400"> › {nomeDoModulo(g.modulo)}</span>}
          </span>
        </div>
        <ul className="mt-1 space-y-0.5">
          {g.aulas.map((a) => (
            <li key={a.id} className="truncate text-xs text-neutral-400" title={a.titulo}>
              {a.titulo}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
        <span className={tipo === 'atrasada' ? 'text-red-400' : 'text-neutral-500'}>
          {tipo === 'revisada' ? `revisado ${dataCurta(g.revisadaEm!)}` : tipo === 'atrasada' ? `venceu ${dataCurta(g.prazo)}` : `até ${dataCurta(g.prazo)}`}
        </span>
        {tipo !== 'revisada' && obsidian.ativo && (
          obsidian.mandados.includes(g.chave) ? (
            <span className="text-neutral-500">no Obsidian</span>
          ) : (
            <button
              type="button"
              disabled={mandando === g.chave}
              onClick={() => void mandar(g)}
              className="rounded px-1.5 py-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40"
            >
              Mandar ao Obsidian
            </button>
          )
        )}
      </div>
    </li>
  );

  return (
    <section id="revisao" aria-label="Revisar" className="mb-8 scroll-mt-6">
      <h2 className="mb-3 text-sm font-semibold text-neutral-300">Revisar</h2>
      <div className="overflow-hidden rounded-xl bg-neutral-900">
        {data.atrasadas.length > 0 && (
          <>
            <h3 className="flex items-center gap-1.5 border-b border-neutral-800 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-red-400">
              Não revisadas · {data.atrasadas.length}
            </h3>
            <ul className="divide-y divide-neutral-800 border-b border-neutral-800">{data.atrasadas.map((g) => item(g, 'atrasada'))}</ul>
          </>
        )}
        {data.pendentes.length > 0 ? (
          <ul className="divide-y divide-neutral-800">{data.pendentes.map((g) => item(g, 'pendente'))}</ul>
        ) : (
          !data.atrasadas.length && <p className="px-4 py-3 text-sm text-neutral-500">Nada para revisar agora.</p>
        )}
        {data.revisadas.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={verRevisadas}
              onClick={() => setVerRevisadas((v) => !v)}
              className="flex w-full items-center gap-1.5 border-t border-neutral-800 px-4 py-2 text-left text-xs text-neutral-400 hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
            >
              <RotateCcw size={14} aria-hidden />
              {verRevisadas ? 'Esconder revisadas' : `Revisadas nos últimos 30 dias · ${data.revisadas.length}`}
            </button>
            {verRevisadas && <ul className="divide-y divide-neutral-800 border-t border-neutral-800">{data.revisadas.map((g) => item(g, 'revisada'))}</ul>}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * "Revisar" numa aula: escolhe o prazo, troca, ou tira da lista. Usado no player;
 * o botão direito da aula na lista do curso usa `OpcoesDeRevisao`.
 */
export function BotaoRevisar({ lessonId, className = '' }: { lessonId: string; className?: string }) {
  const [aberto, setAberto] = useState(false);
  const { data } = useQuery({ queryKey: ['revisaoDaAula', lessonId], queryFn: () => api.prazoDaRevisao(lessonId) });
  const prazo = data?.prazo ?? null;
  return (
    <div className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={aberto}
        onClick={() => setAberto((v) => !v)}
        title={prazo ? `Revisar até ${dataCurta(prazo)}` : 'Marcar para revisar'}
        className={className}
      >
        <RotateCcw size={16} aria-hidden className={prazo ? 'text-blue-400' : ''} />
        {prazo ? `Revisar até ${dataCurta(prazo)}` : 'Revisar'}
      </button>
      {aberto && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setAberto(false)} />
          <div role="menu" className="absolute right-0 z-40 mt-1 w-48 rounded-lg border border-neutral-800 bg-neutral-900 p-1 shadow-lg shadow-black/50">
            <OpcoesDeRevisao aulas={[lessonId]} prazoAtual={prazo} onFeito={() => setAberto(false)} />
          </div>
        </>
      )}
    </div>
  );
}

/** As opções do "Revisar": os prazos e, se já está na lista, tirar. */
export function OpcoesDeRevisao({ aulas, prazoAtual, onFeito }: { aulas: string[]; prazoAtual: string | null; onFeito: () => void }) {
  const qc = useQueryClient();
  const escolher = async (prazo: PrazoRevisao | null) => {
    onFeito();
    await api.marcarParaRevisar({ aulas, prazo }).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ['revisao'] });
    void qc.invalidateQueries({ queryKey: ['revisaoDaAula'] });
  };
  const item = 'block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-neutral-800 focus-visible:bg-neutral-800 focus-visible:outline-none';
  return (
    <>
      <div className="px-3 pb-1 pt-1.5 text-xs text-neutral-500">Revisar</div>
      {PRAZOS.map((p) => (
        <button key={p.chave} type="button" role="menuitem" className={item} onClick={() => void escolher(p.chave)}>
          {p.rotulo}
        </button>
      ))}
      {prazoAtual && (
        <button type="button" role="menuitem" className={`${item} text-neutral-400`} onClick={() => void escolher(null)}>
          Tirar da revisão
        </button>
      )}
    </>
  );
}
