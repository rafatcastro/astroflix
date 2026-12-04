import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, type LessonDTO, type MaterialDTO } from '../api/client';
import { useCourse } from '../api/hooks';
import { DESCRICAO, descricoesDasAulas } from '../lib/arvore';

// "Descrição…" da aula: escrever o texto ou apontar um arquivo do curso. O arquivo
// apontado é arrumado ao lado do vídeo, "<vídeo> - Descrição.<ext>" (movido na pasta
// local; atalho no Drive), para a ligação pelo nome o achar sozinha da próxima vez
// que o curso for importado (server/src/routes/lessons.ts).

const nomeDe = (rel: string) => rel.split('/').pop() ?? rel;
const pastaDe = (rel: string) => rel.split('/').slice(0, -1).join('/');
const comparar = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' }).compare;
const normalizar = (t: string) =>
  t
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

export default function EditarDescricao({
  courseId,
  aula,
  onClose,
  onFeito,
}: {
  courseId: string;
  aula: LessonDTO;
  onClose: () => void;
  /** O aviso para a página: onde o arquivo foi parar. */
  onFeito?: (aviso: string) => void;
}) {
  const qc = useQueryClient();
  const { data } = useCourse(courseId);
  const atual = useMemo(
    () => (data ? descricoesDasAulas(data.modules.flatMap((m) => m.lessons), data.materials).get(aula.id) ?? null : null),
    [data, aula.id],
  );
  const [aba, setAba] = useState<'texto' | 'arquivo'>(aula.descricaoTexto || !atual ? 'texto' : 'arquivo');
  const [texto, setTexto] = useState(aula.descricaoTexto ?? '');
  const [escolhido, setEscolhido] = useState<string | null>(aula.descricaoTexto ? null : (atual?.relPath ?? null));
  const [busca, setBusca] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // Os documentos que dão descrição, os da pasta da aula primeiro.
  const pastaDaAula = pastaDe(aula.relPath);
  const arquivos = useMemo(() => {
    const q = normalizar(busca.trim());
    return (data?.materials ?? [])
      .filter((m) => DESCRICAO.test(m.relPath))
      .filter((m) => !q || normalizar(m.relPath).includes(q))
      .sort((a, b) => {
        const pa = pastaDe(a.relPath) === pastaDaAula ? 0 : 1;
        const pb = pastaDe(b.relPath) === pastaDaAula ? 0 : 1;
        return pa - pb || comparar(a.relPath, b.relPath);
      });
  }, [data, busca, pastaDaAula]);

  const nomeDoVideo = nomeDe(aula.relPath).replace(/\.[^.]+$/, '');
  const ext = escolhido ? (escolhido.match(/\.[^.]+$/)?.[0] ?? '') : '.txt';
  const dicaArrumar =
    data?.source === 'local'
      ? `O arquivo vai para a pasta da aula com o nome “${nomeDoVideo} - Descrição${ext}”. Na próxima importação ele já vem ligado.`
      : data?.source === 'drive'
        ? `No Drive, a pasta da aula ganha um atalho “${nomeDoVideo} - Descrição${ext}”; o original fica onde está. Na próxima importação ele já vem ligado.`
        : null;

  const salvar = async (d: Parameters<typeof api.definirDescricao>[1]) => {
    setSalvando(true);
    setErro(null);
    try {
      const r = await api.definirDescricao(aula.id, d);
      await qc.invalidateQueries({ queryKey: ['course', courseId] });
      if (r.arrumado === 'movido') onFeito?.(`O arquivo foi movido para a pasta da aula como “${nomeDe(r.arquivo ?? '')}”.`);
      else if (r.arrumado === 'atalho') onFeito?.('A descrição foi ligada e ganhou um atalho ao lado do vídeo no Drive.');
      else if (d.modo === 'arquivo' && data?.source !== 'telegram' && r.arrumado !== 'ja-estava')
        onFeito?.('A descrição foi ligada. Não deu para arrumar o arquivo ao lado do vídeo (pasta só de leitura ou nome já usado).');
      onClose();
    } catch {
      setErro('Não foi possível salvar a descrição.');
      setSalvando(false);
    }
  };

  const abaCls = (sel: boolean) =>
    `min-h-[36px] rounded-lg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
      sel ? 'bg-neutral-700 text-neutral-50' : 'text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200'
    }`;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="editar-descricao-titulo"
        className="flex max-h-[85dvh] w-full max-w-xl flex-col rounded-xl bg-neutral-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-neutral-800 p-4">
          <div id="editar-descricao-titulo" className="font-medium text-neutral-100">
            Descrição da aula
          </div>
          <p className="mt-0.5 truncate text-sm text-neutral-500">{aula.title}</p>
          <div role="tablist" className="mt-3 flex gap-1">
            <button type="button" role="tab" aria-selected={aba === 'texto'} className={abaCls(aba === 'texto')} onClick={() => setAba('texto')}>
              Escrever
            </button>
            <button type="button" role="tab" aria-selected={aba === 'arquivo'} className={abaCls(aba === 'arquivo')} onClick={() => setAba('arquivo')}>
              Apontar um arquivo
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {aba === 'texto' ? (
            <>
              <label htmlFor="descricao-texto" className="sr-only">
                Texto da descrição
              </label>
              <textarea
                id="descricao-texto"
                autoFocus
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                rows={10}
                maxLength={20000}
                placeholder="O que esta aula cobre, links, anotações…"
                className="w-full resize-y rounded-lg border border-neutral-700 bg-neutral-950 p-3 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-blue-600 focus:outline-none"
              />
            </>
          ) : (
            <>
              <label htmlFor="descricao-busca" className="sr-only">
                Buscar arquivo
              </label>
              <input
                id="descricao-busca"
                autoFocus
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar nos arquivos do curso (txt, md, pdf, docx)"
                className="mb-3 h-10 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-blue-600 focus:outline-none"
              />
              {arquivos.length === 0 ? (
                <p className="py-6 text-center text-sm text-neutral-500">
                  {busca ? 'Nenhum arquivo com esse nome.' : 'Este curso não tem arquivos de texto, PDF ou Word.'}
                </p>
              ) : (
                <ul role="listbox" aria-label="Arquivos do curso" className="space-y-1">
                  {arquivos.map((m: MaterialDTO) => {
                    const sel = escolhido === m.relPath;
                    return (
                      <li key={m.id}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={sel}
                          onClick={() => setEscolhido(m.relPath)}
                          className={`w-full rounded-lg px-3 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                            sel ? 'bg-blue-600/20 ring-1 ring-blue-600' : 'hover:bg-neutral-800'
                          }`}
                        >
                          <div className="truncate text-neutral-100">{m.name}</div>
                          <div className="truncate text-xs text-neutral-500">
                            {pastaDe(m.relPath) === pastaDaAula ? 'Na pasta da aula' : pastaDe(m.relPath) || 'Na raiz do curso'}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {dicaArrumar && escolhido && <p className="mt-3 text-xs text-neutral-400">{dicaArrumar}</p>}
            </>
          )}
        </div>

        {erro && (
          <div role="alert" className="mx-4 mb-3 rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-2 text-sm text-amber-200">
            {erro}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-neutral-800 p-4">
          {(aula.descricaoTexto || atual) && (
            <button
              type="button"
              disabled={salvando}
              onClick={() => void salvar({ modo: 'nenhuma' })}
              className="text-sm text-neutral-400 underline-offset-2 hover:text-red-300 hover:underline disabled:opacity-40"
            >
              Tirar a descrição
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-lg px-3 text-sm text-neutral-300 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={salvando || (aba === 'texto' ? !texto.trim() : !escolhido)}
              onClick={() => void salvar(aba === 'texto' ? { modo: 'texto', texto } : { modo: 'arquivo', arquivo: escolhido! })}
              className="min-h-[44px] rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40"
            >
              {salvando ? 'Salvando…' : 'Salvar'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
