import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Collection, type CourseSummary, type Documento } from '../api/client';
import { formatDuration } from '../lib/format';
import { mudarFoco, useFoco } from '../lib/foco';
import { CapaAula } from './CapaAula';
import { ProgressoDasMetas } from './Metas';
import { FileText, Play, SkipForward } from './icons';

// O modo foco: no lugar das categorias, um curso e um PDF. A ideia é tirar da
// frente a vontade de pular de curso em curso; trocar continua possível, mas
// é um gesto de propósito ("Pular curso"), e o escolhido vira o novo foco.

// Sem escolha salva (acabou de ligar, ou o escolhido foi excluído): o curso
// assistido por último e o PDF lido por último, que é o que a pessoa já estava fazendo.
function cursoPadrao(cursos: CourseSummary[]): CourseSummary | undefined {
  return [...cursos].sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''))[0];
}
function documentoPadrao(docs: Documento[]): Documento | undefined {
  return [...docs].filter((d) => d.disponivel).sort((a, b) => (b.leituraEm ?? '').localeCompare(a.leituraEm ?? ''))[0];
}

const nomeCategoria = (cats: Collection[], id: string | null) => {
  const c = cats.find((x) => x.id === id);
  return c ? `${c.emoji ? `${c.emoji} ` : ''}${c.name}` : '';
};

const botaoSecundario =
  'inline-flex h-11 shrink-0 items-center gap-2 rounded-lg px-3 text-sm text-neutral-300 hover:bg-neutral-800 hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600';

/** Lista com filtro para escolher o novo foco. Esc fecha. */
function Escolher<T extends { id: string }>({
  titulo,
  itens,
  texto,
  detalhe,
  atualId,
  onEscolher,
  onFechar,
}: {
  titulo: string;
  itens: T[];
  texto: (i: T) => string;
  detalhe: (i: T) => string;
  atualId: string | null;
  onEscolher: (i: T) => void;
  onFechar: () => void;
}) {
  const [filtro, setFiltro] = useState('');
  const campo = useRef<HTMLInputElement>(null);
  useEffect(() => {
    campo.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onFechar();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onFechar]);
  const normal = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const visiveis = itens.filter((i) => normal(`${texto(i)} ${detalhe(i)}`).includes(normal(filtro.trim())));
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onFechar}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={titulo}
        className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-xl bg-neutral-900 p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="font-medium text-neutral-100">{titulo}</div>
        <input
          ref={campo}
          value={filtro}
          onChange={(e) => setFiltro(e.target.value)}
          placeholder="Filtrar"
          className="mt-3 min-h-[44px] rounded-lg bg-neutral-800 px-3 text-sm text-neutral-100 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        />
        <ul className="mt-3 min-h-0 flex-1 overflow-y-auto">
          {visiveis.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                onClick={() => onEscolher(i)}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left hover:bg-neutral-800 focus-visible:bg-neutral-800 focus-visible:outline-none"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-neutral-100">{texto(i)}</span>
                  <span className="block truncate text-xs text-neutral-500">{detalhe(i)}</span>
                </span>
                {i.id === atualId && <span className="shrink-0 text-xs text-blue-400">Em foco</span>}
              </button>
            </li>
          ))}
          {visiveis.length === 0 && <li className="px-3 py-6 text-center text-sm text-neutral-500">Nada encontrado</li>}
        </ul>
      </div>
    </div>
  );
}

function CartaoCurso({ curso, cats, onPular }: { curso: CourseSummary; cats: Collection[]; onPular: () => void }) {
  const aula = curso.ultimaAula;
  const pctAula = aula?.duracaoSec ? Math.min(100, (aula.posicaoSec / aula.duracaoSec) * 100) : null;
  const terminou = curso.totalLessons > 0 && curso.completedLessons >= curso.totalLessons;
  const destino = aula ? `/lesson/${aula.id}` : `/course/${curso.id}`;
  const capa = aula?.id ?? curso.posterLessonId;
  return (
    <section aria-label="Curso em foco" className="rounded-xl bg-neutral-900 p-4">
      <div className="mb-3 text-xs uppercase tracking-wide text-blue-400">Curso em foco</div>
      <Link to={destino} className="group flex items-center gap-4 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:gap-5">
        <span className="relative shrink-0">
          {capa ? (
            <CapaAula src={api.lessonThumbUrl(capa)} className="aspect-video w-28 rounded-lg sm:w-56" />
          ) : (
            <span className="block aspect-video w-28 rounded-lg bg-neutral-800 sm:w-56" />
          )}
          {pctAula != null && (
            <span className="absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-lg bg-neutral-950/70">
              <span className="block h-full bg-blue-500" style={{ width: `${pctAula}%` }} />
            </span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-lg font-medium text-neutral-50 group-hover:underline">{curso.title}</span>
          <span className="mt-0.5 block truncate text-sm text-neutral-400">{nomeCategoria(cats, curso.collectionId)}</span>
          {aula ? (
            <span className="mt-1 block text-sm text-neutral-300">
              <span className="line-clamp-1">{aula.titulo}</span>
              <span className="text-xs text-neutral-500">
                Parou em {formatDuration(aula.posicaoSec)}
                {aula.duracaoSec ? ` de ${formatDuration(aula.duracaoSec)}` : ''}
              </span>
            </span>
          ) : (
            <span className="mt-1 block text-xs text-neutral-500">{terminou ? 'Curso concluído' : 'Abra o curso para escolher a aula'}</span>
          )}
          <span className="mt-1 block text-xs text-neutral-500">
            {curso.completedLessons} de {curso.totalLessons} aulas concluídas
          </span>
        </span>
      </Link>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Link
          to={destino}
          className="inline-flex h-11 items-center gap-2 rounded-lg bg-blue-600 px-5 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <Play size={16} /> {aula ? 'Continuar' : 'Abrir curso'}
        </Link>
        <button type="button" onClick={onPular} className={botaoSecundario}>
          <SkipForward size={16} /> Pular curso
        </button>
      </div>
    </section>
  );
}

function CartaoPdf({ doc, onTrocar }: { doc: Documento | undefined; onTrocar: () => void }) {
  return (
    <section aria-label="PDF em foco" className="rounded-xl bg-neutral-900 p-4">
      <div className="mb-3 text-xs uppercase tracking-wide text-blue-400">PDF em foco</div>
      {doc ? (
        <Link to={`/pdf/${doc.id}`} className="group flex items-center gap-4 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
          {doc.temCapa ? (
            <img
              src={api.documentoCapaUrl(doc.id, doc.paginas ? String(doc.paginas) : undefined)}
              alt=""
              className="h-24 w-[68px] shrink-0 rounded object-cover"
            />
          ) : (
            <span className="grid h-24 w-[68px] shrink-0 place-items-center rounded bg-neutral-800 text-neutral-500">
              <FileText size={24} />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 font-medium text-neutral-50 group-hover:underline">{doc.titulo}</span>
            <span className="mt-1 block text-xs text-neutral-500">
              {doc.lido ? 'Lido' : `Página ${doc.pagina}${doc.paginas ? ` de ${doc.paginas}` : ''}`}
            </span>
          </span>
        </Link>
      ) : (
        <p className="text-sm text-neutral-500">Nenhum PDF escolhido.</p>
      )}
      <div className="mt-4">
        <button type="button" onClick={onTrocar} className={botaoSecundario}>
          {doc ? 'Trocar PDF' : 'Escolher PDF'}
        </button>
      </div>
    </section>
  );
}

export function TelaFoco({ cursos, docs, cats }: { cursos: CourseSummary[]; docs: Documento[]; cats: Collection[] }) {
  const foco = useFoco();
  const [escolhendo, setEscolhendo] = useState<'curso' | 'pdf' | null>(null);
  const curso = cursos.find((c) => c.id === foco.cursoId) ?? cursoPadrao(cursos);
  const doc = docs.find((d) => d.id === foco.documentoId) ?? documentoPadrao(docs);

  // O padrão é gravado como escolha: sem isso, assistir outra coisa (pela busca,
  // por um link) trocaria o foco sozinho.
  useEffect(() => {
    if (curso && curso.id !== foco.cursoId) mudarFoco({ cursoId: curso.id });
    if (doc && doc.id !== foco.documentoId) mudarFoco({ documentoId: doc.id });
  }, [curso?.id, doc?.id, foco.cursoId, foco.documentoId]);

  const outrosCursos = useMemo(
    () => [...cursos].sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') || a.title.localeCompare(b.title)),
    [cursos],
  );

  return (
    <>
      <ProgressoDasMetas className="mb-4" />
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        {curso ? (
          <CartaoCurso curso={curso} cats={cats} onPular={() => setEscolhendo('curso')} />
        ) : (
          <section className="rounded-xl bg-neutral-900 p-4 text-sm text-neutral-500">
            Nenhum curso ainda. Desligue o modo foco para adicionar um.
          </section>
        )}
        {docs.length > 0 && <CartaoPdf doc={doc} onTrocar={() => setEscolhendo('pdf')} />}
      </div>
      <div className="mt-8 text-center">
        <button type="button" onClick={() => mudarFoco({ ativo: false })} className={botaoSecundario}>
          Sair do modo foco
        </button>
      </div>

      {escolhendo === 'curso' && (
        <Escolher
          titulo="Escolher o curso em foco"
          itens={outrosCursos}
          texto={(c) => c.title}
          detalhe={(c) => [nomeCategoria(cats, c.collectionId), `${c.completedLessons}/${c.totalLessons} aulas`].filter(Boolean).join(' · ')}
          atualId={curso?.id ?? null}
          onEscolher={(c) => {
            mudarFoco({ cursoId: c.id });
            setEscolhendo(null);
          }}
          onFechar={() => setEscolhendo(null)}
        />
      )}
      {escolhendo === 'pdf' && (
        <Escolher
          titulo="Escolher o PDF em foco"
          itens={docs.filter((d) => d.disponivel)}
          texto={(d) => d.titulo}
          detalhe={(d) => [nomeCategoria(cats, d.categoriaId), d.paginas ? `${d.paginas} páginas` : ''].filter(Boolean).join(' · ')}
          atualId={doc?.id ?? null}
          onEscolher={(d) => {
            mudarFoco({ documentoId: d.id });
            setEscolhendo(null);
          }}
          onFechar={() => setEscolhendo(null)}
        />
      )}
    </>
  );
}
