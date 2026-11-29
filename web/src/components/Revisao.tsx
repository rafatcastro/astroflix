import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type AulaRevisao, type ListaRevisao } from '../api/client';

// A lista de revisão do menu principal: o que foi concluído ontem, na semana passada
// e no mês passado. A revisão acontece fora do app (é lembrar do conteúdo), então o
// item é só um lembrete com a caixinha, sem levar à aula. O período que passa some.

type Dados = { listas: ListaRevisao[] };

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function rotulo(l: ListaRevisao): { titulo: string; quando: string } {
  const [, mDe, dDe] = l.de.split('-').map(Number);
  const [, mAte, dAte] = l.ate.split('-').map(Number);
  if (l.tipo === 'dia') return { titulo: 'Ontem', quando: `${dDe} ${MESES_CURTOS[mDe - 1]}` };
  if (l.tipo === 'semana') {
    const quando = mDe === mAte ? `${dDe}–${dAte} ${MESES_CURTOS[mAte - 1]}` : `${dDe} ${MESES_CURTOS[mDe - 1]} – ${dAte} ${MESES_CURTOS[mAte - 1]}`;
    return { titulo: 'Semana passada', quando };
  }
  return { titulo: 'Mês passado', quando: MESES[mDe - 1] };
}

const aulasDa = (l: ListaRevisao) => l.cursos.flatMap((c) => c.modulos.flatMap((m) => m.aulas));
// O módulo pode ser um caminho ("Parte 1/Módulo 2"); o último nível basta para lembrar.
const nomeDoModulo = (nome: string) => nome.split('/').filter(Boolean).pop() ?? nome;

export function PainelRevisao() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['revisao'], queryFn: api.revisao, refetchInterval: 60_000 });
  const marcar = useMutation({
    mutationFn: api.marcarRevisao,
    // Otimista: a caixinha responde na hora, e um erro devolve o que estava.
    onMutate: async (b) => {
      await qc.cancelQueries({ queryKey: ['revisao'] });
      const antes = qc.getQueryData<Dados>(['revisao']);
      const ids = new Set(b.aulas);
      qc.setQueryData<Dados>(['revisao'], (d) =>
        d && {
          listas: d.listas.map((l) =>
            l.periodo !== b.periodo
              ? l
              : {
                  ...l,
                  cursos: l.cursos.map((c) => ({
                    ...c,
                    modulos: c.modulos.map((m) => ({ ...m, aulas: m.aulas.map((a) => (ids.has(a.id) ? { ...a, revisada: b.revisada } : a)) })),
                  })),
                },
          ),
        },
      );
      return { antes };
    },
    onError: (_e, _b, ctx) => ctx?.antes && qc.setQueryData(['revisao'], ctx.antes),
    onSettled: () => qc.invalidateQueries({ queryKey: ['revisao'] }),
  });
  if (!data?.listas.length) return null;
  const alternar = (periodo: string, aulas: AulaRevisao[], revisada: boolean) =>
    marcar.mutate({ periodo, aulas: aulas.map((a) => a.id), revisada });

  return (
    <section aria-label="Revisar" className="mb-8">
      <h2 className="mb-3 text-sm font-semibold text-neutral-300">Revisar</h2>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data.listas.map((l) => {
          const { titulo, quando } = rotulo(l);
          const todas = aulasDa(l);
          const feitas = todas.filter((a) => a.revisada).length;
          return (
            <div key={l.periodo} className="min-w-0 rounded-xl bg-neutral-900 p-4">
              <div className="mb-3 flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-medium text-neutral-200">
                  {titulo} <span className="font-normal text-neutral-400">· {quando}</span>
                </h3>
                <span className={`text-sm tabular-nums ${feitas === todas.length ? 'text-green-400' : 'text-neutral-400'}`}>
                  {feitas}/{todas.length}
                </span>
              </div>
              <div className="max-h-80 space-y-4 overflow-y-auto pr-1">
                {l.cursos.map((c) => (
                  <div key={c.id}>
                    <div className="mb-1 truncate text-xs font-semibold uppercase tracking-wide text-neutral-400" title={c.titulo}>
                      {c.titulo}
                    </div>
                    {c.modulos.map((m) => (
                      <div key={m.nome ?? ''} className="mb-1">
                        {m.nome && (
                          <Caixa
                            rotulo={nomeDoModulo(m.nome)}
                            titulo={m.nome}
                            marcada={m.aulas.every((a) => a.revisada)}
                            parcial={m.aulas.some((a) => a.revisada) && !m.aulas.every((a) => a.revisada)}
                            forte
                            onMudar={(v) => alternar(l.periodo, m.aulas, v)}
                          />
                        )}
                        <div className={m.nome ? 'pl-6' : ''}>
                          {m.aulas.map((a) => (
                            <Caixa key={a.id} rotulo={a.titulo} marcada={a.revisada} onMudar={(v) => alternar(l.periodo, [a], v)} />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Caixa(props: { rotulo: string; titulo?: string; marcada: boolean; parcial?: boolean; forte?: boolean; onMudar: (v: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  // "Indeterminado" só existe pela propriedade do DOM, não por atributo.
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!props.parcial;
  }, [props.parcial]);
  return (
    <label className="flex min-h-[40px] cursor-pointer items-center gap-3 rounded-md px-1 hover:bg-neutral-800/60" title={props.titulo ?? props.rotulo}>
      <input
        ref={ref}
        type="checkbox"
        checked={props.marcada}
        onChange={(e) => props.onMudar(e.target.checked)}
        className="h-4 w-4 shrink-0 accent-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      />
      <span
        className={`min-w-0 truncate text-sm ${props.marcada ? 'text-neutral-400 line-through' : props.forte ? 'font-medium text-neutral-200' : 'text-neutral-300'}`}
      >
        {props.rotulo}
      </span>
    </label>
  );
}
