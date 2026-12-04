import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, type ResultadoAdicionarPdfs } from '../api/client';
import { autorizarNoGoogle, mensagemErroDrive } from '../api/driveAuth';
import { abrirFora } from '../lib/desktop';
import TextField from './TextField';

// `categoriaId`: aberto dentro de uma categoria, o curso entra nela. Com `pdfs`, o
// mesmo diálogo (e o mesmo login do Google) adiciona PDFs em vez de um curso.
export default function DriveLinkModal({
  onClose,
  categoriaId,
  pdfs,
  aoOrganizar,
}: {
  onClose: () => void;
  categoriaId?: string;
  pdfs?: { aoAdicionar: (r: ResultadoAdicionarPdfs) => void };
  /** Curso: em vez de criar direto, entrega o link a quem abriu (a "Nova categoria"). */
  aoOrganizar?: (link: string) => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [urlAuth, setUrlAuth] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Esc fecha e Tab fica preso no diálogo (docs/design.md: teclado em primeiro plano).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const alvos = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled])'),
      );
      if (alvos.length === 0) return;
      const primeiro = alvos[0];
      const ultimo = alvos[alvos.length - 1];
      if (e.shiftKey && document.activeElement === primeiro) {
        e.preventDefault();
        ultimo.focus();
      } else if (!e.shiftKey && document.activeElement === ultimo) {
        e.preventDefault();
        primeiro.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const enviar = async () => {
    if (!link.trim() || busy) return;
    if (!pdfs && aoOrganizar) return aoOrganizar(link.trim());
    setBusy(true);
    setErro(null);
    setUrlAuth(null);
    const chamar = () => (pdfs ? api.adicionarPdfsDoDrive(link.trim(), categoriaId) : api.driveCriarCurso(link.trim()));
    try {
      let res = await chamar();
      if (res.tipo === 'autorizar') {
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setUrlAuth(res.url);
        const ok = await autorizarNoGoogle(res.url, { signal: ctrl.signal });
        setUrlAuth(null);
        if (ctrl.signal.aborted) return;
        if (!ok) {
          setErro('A autorização do Google não foi concluída.');
          setBusy(false);
          return;
        }
        res = await chamar();
        // Segunda recusa de autorização logo após autorizar: não faz laço, mostra o aviso.
        if (res.tipo === 'autorizar') res = { tipo: 'erro', erro: 'nao-autorizado' };
      }
      if (res.tipo === 'pdfs') {
        if (pdfs && res.resultado.criados + res.resultado.jaExistiam > 0) {
          pdfs.aoAdicionar(res.resultado);
          onClose();
          return;
        }
        setErro('Nenhum PDF nessa pasta.');
      } else if (res.tipo === 'criado') {
        if (categoriaId) await api.patchCourse(res.id, { collectionId: categoriaId }).catch(() => undefined);
        qc.invalidateQueries({ queryKey: ['courses'] });
        navigate(`/course/${res.id}`);
        return;
      }
      if (res.tipo === 'erro')
        setErro(pdfs && res.erro === 'link-invalido' ? 'Cole o link de um PDF ou de uma pasta do Google Drive.' : mensagemErroDrive(res.erro));
    } catch {
      setErro('Sem conexão com o Google Drive.');
    }
    setBusy(false);
  };

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="drive-modal-titulo"
        className="w-full max-w-md rounded-xl bg-neutral-900 p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div id="drive-modal-titulo" className="mb-3 font-medium">Do Google Drive</div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enviar();
          }}
        >
          <label htmlFor="drive-link" className="mb-1 block text-sm text-neutral-300">
            {pdfs ? 'Link de um PDF ou de uma pasta (todos os PDFs dela)' : 'Link da pasta no Google Drive'}
          </label>
          <TextField
            id="drive-link"
            autoFocus
            value={link}
            onChange={(e) => setLink(e.target.value)}
            disabled={busy}
            aria-invalid={erro ? true : undefined}
            aria-describedby={erro ? 'drive-erro' : undefined}
            placeholder={pdfs ? 'https://drive.google.com/file/d/…' : 'https://drive.google.com/drive/folders/…'}
          />
          {erro && (
            <p id="drive-erro" role="alert" className="mt-2 text-sm text-amber-200">
              {erro}
            </p>
          )}
          {urlAuth && (
            <p className="mt-2 text-sm text-neutral-300" role="status">
              Conclua a autorização no navegador que abriu.{' '}
              <button type="button" onClick={() => void abrirFora(urlAuth)} className="underline decoration-neutral-600 underline-offset-2 hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
                Abrir de novo
              </button>
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-neutral-300 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
              Cancelar
            </button>
            <button
              type="submit"
              disabled={busy || !link.trim()}
              className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40"
            >
              {busy ? (pdfs ? 'Lendo o Drive…' : 'Abrindo a pasta…') : 'Adicionar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
