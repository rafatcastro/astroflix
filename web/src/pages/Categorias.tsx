import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Collection } from '../api/client';
import { useCollections, useCourses } from '../api/hooks';
import { caminhoDaCategoria } from '../components/CabecalhoCategoria';
import ApagarCategoria from '../components/ApagarCategoria';
import DialogoCategoria from '../components/DialogoCategoria';
import DriveLinkModal from '../components/DriveLinkModal';
import { autorizarNoGoogle, mensagemErroDrive } from '../api/driveAuth';
import SeletorDrive from '../components/SeletorDrive';
import { CampoBusca } from '../components/CampoBusca';
import { ResultadosDaBusca } from '../components/BuscaGeral';
import { ContinuarDeOnde } from '../components/ContinuarDeOnde';
import { EstudoDeHoje, PainelEstudo } from '../components/Pomodoro';
import { AlertaRevisao, PainelRevisao } from '../components/Revisao';
import { ProgressoDasMetas } from '../components/Metas';
import { TelaFoco } from '../components/ModoFoco';
import { useFoco } from '../lib/foco';
import { ChevronDown, Plus, Settings as SettingsIcon } from '../components/icons';

// O menu principal: as categorias (Pós, Concurso, Inglês…), a última aberta
// primeiro. Cada uma junta cursos, PDFs e questões. Tudo mora numa categoria: o
// que chega sem uma cai na última aberta (gatilhos da v19 no servidor).


function contagem(cursos: number, pdfs: number): string {
  const partes = [];
  if (cursos) partes.push(`${cursos} curso${cursos === 1 ? '' : 's'}`);
  if (pdfs) partes.push(`${pdfs} PDF${pdfs === 1 ? '' : 's'}`);
  return partes.join(' · ') || 'Vazia';
}

export default function Categorias() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: cats, isLoading } = useCollections();
  const { data: cursos } = useCourses();
  const { data: docs } = useQuery({ queryKey: ['documentos', 'todos'], queryFn: () => api.listarDocumentos() });
  const foco = useFoco();
  const [criando, setCriando] = useState(false);
  // "Nova categoria" abre um menu: criar do zero ou a partir de uma pasta do Drive,
  // que vira a categoria (com o nome dela) e cada subpasta, um curso, pelas pastas.
  const [menuNova, setMenuNova] = useState<{ x: number; y: number } | null>(null);
  const [doDrive, setDoDrive] = useState<'pasta' | 'link' | null>(null);
  const [importando, setImportando] = useState<{ link: string; erro: string | null; autorizando: boolean } | null>(null);
  const [editando, setEditando] = useState<Collection | null>(null);
  // Menu do botão direito (ou do ⋯, para quem usa o teclado), na posição do clique.
  const [menu, setMenu] = useState<{ c: Collection; x: number; y: number } | null>(null);
  const [excluindo, setExcluindo] = useState<Collection | null>(null);

  // A busca é lembrada enquanto o app está aberto: voltar de uma aula achada
  // devolve os mesmos resultados, em vez do menu vazio.
  const [busca, setBusca] = useState(() => sessionStorage.getItem('inicio.busca') ?? '');
  useEffect(() => sessionStorage.setItem('inicio.busca', busca), [busca]);
  const buscando = busca.trim() !== '';
  const campoBusca = useRef<HTMLInputElement>(null);
  // "/" leva ao campo, como no YouTube e no GitHub: buscar sem tirar a mão do teclado.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const alvo = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (alvo && (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA' || alvo.isContentEditable)) return;
      e.preventDefault();
      campoBusca.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const atualizar = () => {
    void qc.invalidateQueries({ queryKey: ['collections'] });
    void qc.invalidateQueries({ queryKey: ['courses'] });
    void qc.invalidateQueries({ queryKey: ['documentos'] });
  };

  async function criar(c: { name: string; emoji: string | null }) {
    const nova = await api.createCollection(c.name, c.emoji);
    setCriando(false);
    atualizar();
    navigate(caminhoDaCategoria(nova.id));
  }

  // A pasta do Drive vira a categoria; as aulas de cada curso entram em segundo plano.
  async function criarDoDrive(link: string) {
    setImportando({ link, erro: null, autorizando: false });
    let r = await api.driveCriarCategoria(link);
    if (r.tipo === 'autorizar') {
      setImportando({ link, erro: null, autorizando: true });
      const ok = await autorizarNoGoogle(r.url);
      r = ok ? await api.driveCriarCategoria(link) : { tipo: 'erro', erro: 'nao-autorizado' };
      if (r.tipo === 'autorizar') r = { tipo: 'erro', erro: 'nao-autorizado' };
    }
    if (r.tipo === 'erro') return setImportando({ link, erro: mensagemErroDrive(r.erro), autorizando: false });
    if (r.tipo !== 'criada') return;
    setImportando(null);
    atualizar();
    navigate(caminhoDaCategoria(r.categoriaId));
  }

  async function editar(c: { name: string; emoji: string | null }) {
    if (!editando) return;
    await api.editarCategoria(editando.id, c);
    setEditando(null);
    atualizar();
  }

  const abrirMenuNova = (e: MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenuNova({ x: r.right, y: r.bottom + 4 });
  };

  const abrirMenu = (c: Collection) => (e: MouseEvent) => {
    e.preventDefault();
    setMenu({ c, x: e.clientX, y: e.clientY });
  };

  const botaoAcoes = (c: Collection) => (
    <button
      type="button"
      aria-label={`Ações de ${c.name}`}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setMenu({ c, x: r.left, y: r.bottom + 4 });
      }}
      className="absolute right-2 top-2 grid h-9 w-9 place-items-center rounded-lg bg-neutral-950/40 text-neutral-300 opacity-100 hover:bg-neutral-950/70 hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
    >
      ⋯
    </button>
  );

  const icone = 'grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-neutral-900 text-neutral-300 hover:bg-neutral-800';

  // Modo foco: só o curso e o PDF escolhidos (e as metas). Categorias, busca e
  // painéis voltam ao desligar.
  if (foco.ativo)
    return (
      <div className="mx-auto max-w-5xl px-6 py-8">
        <header className="mb-8 flex items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Foco</h1>
            <p className="mt-1 text-sm text-neutral-500">Um curso e um PDF por vez</p>
          </div>
          <Link to="/settings" aria-label="Configurações" className={icone}>
            <SettingsIcon size={18} />
          </Link>
        </header>
        <TelaFoco cursos={cursos ?? []} docs={docs ?? []} cats={cats ?? []} />
      </div>
    );

  return (
    <div className="mx-auto max-w-6xl px-6 py-8">
      <header className="mb-8 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Categorias</h1>
          <p className="mt-1 text-sm text-neutral-500">Cursos, PDFs e questões de cada assunto</p>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/settings" aria-label="Configurações" className={icone}>
            <SettingsIcon size={18} />
          </Link>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={!!menuNova}
            onClick={abrirMenuNova}
            className="inline-flex h-11 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Plus size={18} /> Nova categoria <ChevronDown size={16} />
          </button>
        </div>
      </header>

      <CampoBusca
        valor={busca}
        onMudar={setBusca}
        inputRef={campoBusca}
        placeholder="Buscar em todos os cursos, aulas e PDFs  ( / )"
        className="mb-8"
      />

      {buscando ? (
        <ResultadosDaBusca busca={busca} cursos={cursos ?? []} docs={docs ?? []} cats={cats ?? []} />
      ) : (
      <>
      <AlertaRevisao />
      <ContinuarDeOnde cursos={cursos ?? []} cats={cats ?? []} />
      <ProgressoDasMetas />
      <PainelEstudo />

      {isLoading && <p className="text-sm text-neutral-500">Carregando…</p>}

      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
        {(cats ?? []).map((c, i) => (
          <div
            key={c.id}
            className="group relative"
            onContextMenu={abrirMenu(c)}
          >
            <Link
              to={caminhoDaCategoria(c.id)}
              className="flex h-full min-h-[120px] flex-col justify-end rounded-xl bg-neutral-900 p-4 outline-none transition-shadow hover:ring-2 hover:ring-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600 motion-reduce:transition-none"
            >
              {c.emoji && (
                <div className="mb-2 text-3xl leading-none" aria-hidden>
                  {c.emoji}
                </div>
              )}
              {i === 0 && c.acessadoEm && <div className="mb-1 text-xs uppercase tracking-wide text-blue-400">Última aberta</div>}
              <div className="truncate pr-10 text-lg font-medium text-neutral-50">{c.name}</div>
              <div className="mt-1 text-sm text-neutral-400">{contagem(c.courseCount, c.pdfCount)}</div>
              <EstudoDeHoje categoriaId={c.id} />
            </Link>
            {botaoAcoes(c)}
          </div>
        ))}
      </div>

      {!isLoading && (cats ?? []).length === 0 && (
        <div className="mt-4 rounded-xl border border-neutral-800 px-6 py-12 text-center">
          <h2 className="text-lg font-medium text-neutral-200">Comece por uma categoria</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-neutral-400">
            Crie uma categoria para agrupar seu material: uma pós, um concurso, um idioma. Dentro dela ficam os cursos, os PDFs e as questões.
          </p>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={!!menuNova}
            onClick={abrirMenuNova}
            className="mt-5 inline-flex h-11 items-center gap-1.5 rounded-lg bg-white px-4 text-sm font-medium text-neutral-900 hover:bg-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Plus size={18} /> Criar categoria <ChevronDown size={16} />
          </button>
        </div>
      )}

      <div className="mt-10">
        <PainelRevisao />
      </div>
      </>
      )}

      {menu && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMenu(null)} onContextMenu={(e) => (e.preventDefault(), setMenu(null))} />
          <div
            role="menu"
            className="fixed z-40 w-48 overflow-hidden rounded-lg border border-neutral-700 bg-neutral-900 py-1 shadow-lg shadow-black/40"
            style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 100) }}
            onKeyDown={(e) => e.key === 'Escape' && setMenu(null)}
          >
            <button
              type="button"
              role="menuitem"
              autoFocus
              className="block w-full px-3 py-2.5 text-left text-sm hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none"
              onClick={() => {
                setEditando(menu.c);
                setMenu(null);
              }}
            >
              Editar…
            </button>
            <button
              type="button"
              role="menuitem"
              className="block w-full px-3 py-2.5 text-left text-sm text-red-400 hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none"
              onClick={() => {
                setExcluindo(menu.c);
                setMenu(null);
              }}
            >
              Remover…
            </button>
          </div>
        </>
      )}

      {menuNova && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMenuNova(null)} onContextMenu={(e) => (e.preventDefault(), setMenuNova(null))} />
          <div
            role="menu"
            aria-label="Nova categoria"
            className="fixed z-40 w-64 overflow-hidden rounded-lg border border-neutral-700 bg-neutral-900 py-1 shadow-lg shadow-black/40"
            style={{ left: Math.max(8, Math.min(menuNova.x - 256, window.innerWidth - 264)), top: Math.min(menuNova.y, window.innerHeight - 140) }}
            onKeyDown={(e) => e.key === 'Escape' && setMenuNova(null)}
          >
            <button
              type="button"
              role="menuitem"
              autoFocus
              className="block w-full px-3 py-2.5 text-left text-sm hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none"
              onClick={() => {
                setMenuNova(null);
                setCriando(true);
              }}
            >
              <div>Criar do zero</div>
              <div className="mt-0.5 text-xs text-neutral-500">Só o nome e o emoji; o conteúdo entra depois</div>
            </button>
            <button
              type="button"
              role="menuitem"
              className="block w-full px-3 py-2.5 text-left text-sm hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none"
              onClick={() => {
                setMenuNova(null);
                setDoDrive('pasta');
              }}
            >
              <div>Do Google Drive</div>
              <div className="mt-0.5 text-xs text-neutral-500">Uma pasta do Drive vira a categoria, com os cursos dela</div>
            </button>
          </div>
        </>
      )}

      {doDrive === 'pasta' && (
        <SeletorDrive
          modo="curso"
          titulo="Categoria do Google Drive"
          dica="Entre na pasta que reúne os cursos e use “Usar esta pasta”. O nome dela vira o da categoria."
          onClose={() => setDoDrive(null)}
          onColarLink={() => setDoDrive('link')}
          aoOrganizar={(l) => {
            setDoDrive(null);
            void criarDoDrive(l);
          }}
        />
      )}
      {doDrive === 'link' && (
        <DriveLinkModal
          onClose={() => setDoDrive(null)}
          aoOrganizar={(l) => {
            setDoDrive(null);
            void criarDoDrive(l);
          }}
        />
      )}
      {importando && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="categoria-drive-titulo" className="w-full max-w-sm rounded-xl bg-neutral-900 p-5">
            <div id="categoria-drive-titulo" className="font-medium text-neutral-100">
              Categoria do Google Drive
            </div>
            {importando.erro ? (
              <>
                <p role="alert" className="mt-2 text-sm text-amber-200">
                  {importando.erro}
                </p>
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    autoFocus
                    onClick={() => setImportando(null)}
                    className="min-h-[44px] rounded-lg px-3 text-sm text-neutral-300 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    Fechar
                  </button>
                  <button
                    type="button"
                    onClick={() => void criarDoDrive(importando.link)}
                    className="min-h-[44px] rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    Tentar de novo
                  </button>
                </div>
              </>
            ) : (
              <p role="status" className="mt-2 text-sm text-neutral-400">
                {importando.autorizando ? 'Autorize o acesso ao Drive no navegador…' : 'Criando a categoria e os cursos…'}
              </p>
            )}
          </div>
        </div>
      )}

      {criando && <DialogoCategoria onSalvar={criar} onCancelar={() => setCriando(false)} />}
      {editando && (
        <DialogoCategoria inicial={{ name: editando.name, emoji: editando.emoji }} onSalvar={editar} onCancelar={() => setEditando(null)} />
      )}

      {excluindo && <ApagarCategoria categoria={excluindo} onFeito={() => setExcluindo(null)} onCancelar={() => setExcluindo(null)} />}
    </div>
  );
}
