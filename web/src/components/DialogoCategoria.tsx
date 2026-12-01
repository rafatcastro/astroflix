import { lazy, Suspense, useState } from 'react';

// Criar ou editar uma categoria: o nome e o emoji que a representa no menu
// principal, escolhido num seletor com todos os emojis e busca em português.
const SeletorEmoji = lazy(() => import('./SeletorEmoji'));


const campo =
  'min-h-[44px] w-full rounded-lg border border-neutral-700 bg-neutral-800 px-3 text-sm text-neutral-100 outline-none focus:ring-2 focus:ring-blue-600';


export default function DialogoCategoria({
  inicial,
  aviso,
  onSalvar,
  onCancelar,
}: {
  /** Uma linha sob o título (ex.: o que vai para a categoria nova). */
  aviso?: string;
  /** Ausente: criar. */
  inicial?: { name: string; emoji: string | null };
  onSalvar: (c: { name: string; emoji: string | null }) => Promise<void>;
  onCancelar: () => void;
}) {
  const [nome, setNome] = useState(inicial?.name ?? '');
  const [emoji, setEmoji] = useState<string | null>(inicial?.emoji ?? null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const editando = !!inicial;

  async function salvar() {
    if (!nome.trim() || salvando) return;
    setSalvando(true);
    setErro(null);
    try {
      await onSalvar({ name: nome.trim(), emoji });
    } catch {
      setErro('Não deu para salvar. Tente de novo.');
      setSalvando(false);
    }
  }


  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-4" onClick={onCancelar}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={editando ? 'Editar categoria' : 'Nova categoria'}
        className="w-full max-w-md rounded-xl bg-neutral-900 p-5"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onCancelar()}
        onSubmit={(e) => {
          e.preventDefault();
          void salvar();
        }}
      >
        <h2 className="font-medium text-neutral-100">{editando ? 'Editar categoria' : 'Nova categoria'}</h2>
        {aviso && <p className="mt-1 text-sm text-neutral-400">{aviso}</p>}

        <div className="mt-4 flex items-center gap-3">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-neutral-800 text-2xl" aria-hidden>
            {emoji ?? <span className="text-sm text-neutral-500">—</span>}
          </div>
          <input
            autoFocus
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            placeholder="Ex.: Pós em Engenharia"
            maxLength={80}
            autoComplete="off"
            aria-label="Nome"
            className={campo}
          />
        </div>

        <div className="mt-4 flex items-center justify-between">
          <span className="text-xs text-neutral-400">Emoji</span>
          {emoji && (
            <button type="button" className="min-h-[32px] rounded-lg px-2 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200" onClick={() => setEmoji(null)}>
              Sem emoji
            </button>
          )}
        </div>
        <div className="mt-2">
          <Suspense fallback={<div className="h-[340px] rounded-lg bg-neutral-800/40" />}>
            <SeletorEmoji onEscolher={setEmoji} />
          </Suspense>
        </div>

        {erro && (
          <p role="alert" className="mt-2 text-sm text-amber-300">
            {erro}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="min-h-[44px] px-3 text-sm text-neutral-400 hover:text-neutral-200" onClick={onCancelar}>
            Cancelar
          </button>
          <button
            type="submit"
            disabled={!nome.trim() || salvando}
            className="min-h-[44px] rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-40"
          >
            {editando ? 'Salvar' : 'Criar'}
          </button>
        </div>
      </form>
    </div>
  );
}
