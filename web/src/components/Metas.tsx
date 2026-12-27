import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { formatarDuracao } from '../lib/pomodoro';
import { useMetas } from '../lib/metas';

// O andamento das metas no menu principal (e na tela do modo foco). Sem meta
// nenhuma, não aparece: quem não usa não vê nada a mais.
function Barra({ rotulo, feitoSeg, metaMin }: { rotulo: string; feitoSeg: number; metaMin: number }) {
  const pct = Math.min(100, (feitoSeg / (metaMin * 60)) * 100);
  const batida = pct >= 100;
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-neutral-300">{rotulo}</span>
        <span className={`tabular-nums ${batida ? 'text-emerald-400' : 'text-neutral-400'}`}>
          {batida ? '✓ ' : ''}
          {formatarDuracao(feitoSeg)} de {formatarDuracao(metaMin * 60)}
        </span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full bg-neutral-800"
        role="progressbar"
        aria-label={`${rotulo}: ${Math.round(pct)}%`}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={`h-full rounded-full ${batida ? 'bg-emerald-500' : 'bg-blue-500'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function ProgressoDasMetas({ className = 'mb-8' }: { className?: string }) {
  const metas = useMetas();
  const { data } = useQuery({ queryKey: ['estudo'], queryFn: api.estudoResumo, refetchInterval: 60_000 });
  if (!metas.diariaMin && !metas.semanalMin) return null;
  return (
    <section aria-label="Metas de estudo" className={`${className} rounded-xl bg-neutral-900 p-4`}>
      <div className="mb-3 text-xs uppercase tracking-wide text-neutral-500">Metas</div>
      <div className="flex flex-col gap-4 sm:flex-row sm:gap-6">
        {!!metas.diariaMin && <Barra rotulo="Hoje" feitoSeg={data?.hoje.segundosAula ?? 0} metaMin={metas.diariaMin} />}
        {!!metas.semanalMin && <Barra rotulo="Esta semana" feitoSeg={data?.semana.segundosAula ?? 0} metaMin={metas.semanalMin} />}
      </div>
    </section>
  );
}
