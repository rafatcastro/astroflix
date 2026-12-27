import { useCallback, useDeferredValue, useRef, useState, useEffect, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { OpcoesDeRevisao } from '../components/Revisao';
import { useCourse, useDownloads, useMarcarModulo, useSetComplete } from '../api/hooks';
import { FaGoogleDrive, FaTelegram } from 'react-icons/fa6';
import { CircleCheck, Download as IconeDownload, Folder, LoaderCircle, Puzzle } from 'lucide-react';
import { formatBytes, formatDuration, percent } from '../lib/format';
import { getPref, setPref } from '../lib/prefs';
import { api, materialUrl } from '../api/client';
import type { LessonDTO, MapaModulo, MaterialDTO } from '../api/client';
import MapearCurso from '../components/MapearCurso';
import ModelarPorTexto, { type Proposta } from '../components/ModelarPorTexto';
import AulasNovas from '../components/AulasNovas';
import LessonGrid from '../components/LessonGrid';
import { arvoreDoCurso, buscarNaArvore, caminhoDaAula, type No } from '../lib/arvore';
import { CampoBusca } from '../components/CampoBusca';
import { KIND_LABEL } from '../components/MaterialsSection';
import { VisualizadorArquivo, tipoDeVisualizacao, type Visualizado } from '../components/VisualizadorArquivo';
import { cliqueFora } from '../lib/desktop';
import CourseMenu from '../components/CourseMenu';
import Banner from '../components/Banner';
import DialogoTexto from '../components/DialogoTexto';
import { mensagemErroDrive } from '../api/driveAuth';
import { mensagemErroTelegram } from '../api/telegramTextos';
import HelpLink from '../components/HelpLink';
import { IconeOffline } from '../components/IconeOffline';
import { caminhoDaCategoria, SEM, useNomeCategoria } from '../components/CabecalhoCategoria';
import { ArrowLeft, Play, List, LayoutGrid, Cards, ChevronRight, FileText } from '../components/icons';
import EditarDescricao from '../components/EditarDescricao';
import { BotaoConcluida, CaixaConcluida, moduloConcluido } from '../components/CaixaConcluida';
import { CapaAula } from '../components/CapaAula';

function pickContinue(lessons: LessonDTO[]): LessonDTO | null {
  const notCompleted = lessons.filter((l) => !l.completed && !l.missing && l.playable);
  if (notCompleted.length === 0) return null;
  // Mesma regra da estante (ultimaAula): a aula em andamento mexida mais
  // recentemente, não a de maior ordem; senão os dois lugares apontariam aulas
  // diferentes para "onde parei".
  const inProgress = notCompleted.filter((l) => l.position > 0);
  if (inProgress.length > 0) {
    return inProgress.reduce((a, b) => ((b.progressUpdatedAt ?? '') > (a.progressUpdatedAt ?? '') ? b : a));
  }
  return notCompleted[0];
}

export default function Course() {
  const { id = '' } = useParams();
  const { data, isLoading } = useCourse(id);
  const nomeCategoria = useNomeCategoria(data?.collectionId ?? SEM);
  const setComplete = useSetComplete(id);
  const marcarModulo = useMarcarModulo(id);
  const navigate = useNavigate();
  const [view, setView] = useState<'list' | 'grid'>(() => getPref<'list' | 'grid'>('course.view', 'list'));
  const [gridSize, setGridSize] = useState<number>(() => getPref<number>('course.gridSize', 200));
  // Pastas abertas, por curso (caminho da pasta). Ao abrir o curso, só o caminho da aula
  // onde a pessoa parou fica aberto (o resto recolhido): lembrar o que ela abriu da última
  // vez deixava o curso todo expandido. Vale enquanto a página está aberta.
  const [abertos, setAbertos] = useState<Record<string, string[]>>({});
  const qc = useQueryClient();
  const [rootIssue, setRootIssue] = useState(false);
  const [visualizado, setVisualizado] = useState<Visualizado>(null);
  const fecharVisualizador = useCallback(() => setVisualizado(null), []);
  const [notice, setNotice] = useState<string | null>(null);
  // Curso importado por link que falhou: o log dos downloads, aberto pelo "Ver log".
  const [logLink, setLogLink] = useState<string | null>(null);
  // "Renomear" (botão direito da aula) e "Nova sub-playlist" (playlist da extensão).
  const [renomeando, setRenomeando] = useState<LessonDTO | null>(null);
  const [descrevendo, setDescrevendo] = useState<LessonDTO | null>(null);
  const [novaSub, setNovaSub] = useState(false);
  // Arrastar uma aula da playlist e soltar numa sub-playlist (ou fora delas).
  const [aulaArrastada, setAulaArrastada] = useState<string | null>(null);
  const [alvoSub, setAlvoSub] = useState<string | null | undefined>(undefined);
  // Botão direito numa aula do Drive/Telegram: Baixar, ou Excluir download se já está na pasta.
  const [menuAula, setMenuAula] = useState<{ l: LessonDTO; x: number; y: number } | null>(null);
  // O botão de download ao lado de Lista/Grade abre a mesma confirmação do menu ⋯.
  const [pedirBaixar, setPedirBaixar] = useState(0);
  const { data: downloads } = useDownloads();

  // O mapeamento (MapearCurso): 'auto' quando abre sozinho no curso recém-importado,
  // 'manual' pelo menu ⋯ (que chega aqui com ?mapear=1, inclusive do cartão).
  const [mapeando, setMapeando] = useState<null | 'auto' | 'manual'>(null);
  // "Organizar por texto…" (menu ⋯, ?mapear=texto): a janela do texto e a proposta
  // do Claude, que abre a tela de mapeamento já montada.
  const [porTexto, setPorTexto] = useState(false);
  const [proposta, setProposta] = useState<Proposta | undefined>(undefined);
  const [params, setParams] = useSearchParams();
  const abriuSozinho = useRef(false);
  // "Depois" no popup das aulas novas: volta na próxima visita ao curso.
  const [novasDepois, setNovasDepois] = useState(false);
  const [busca, setBusca] = useState('');
  // Outro curso: a busca do anterior não vale aqui.
  useEffect(() => setBusca(''), [id]);
  // A lista acompanha a digitação sem segurar o campo.
  const buscaAdiada = useDeferredValue(busca.trim());
  useEffect(() => {
    abriuSozinho.current = false;
    setNovasDepois(false);
  }, [id]);
  // Só o Telegram tem mapeamento (o local e o Drive seguem as pastas): fora dele,
  // um ?mapear=1 antigo e a pendência de quando a pasta também abria a tela são ignorados.
  const doTelegram = data?.source === 'telegram';
  useEffect(() => {
    if (!params.get('mapear') || !data) return;
    if (doTelegram) {
      if (params.get('mapear') === 'texto') setPorTexto(true);
      else setMapeando('manual');
    }
    const resto = new URLSearchParams(params);
    resto.delete('mapear');
    setParams(resto, { replace: true });
  }, [params, setParams, data, doTelegram]);
  // Recém-importado: abre quando a leitura terminou (o canal é lido em segundo
  // plano), para a pessoa ver todas as aulas de uma vez.
  useEffect(() => {
    if (!doTelegram || !data?.mapaPendente || data.importacao?.carregando || !data.totalLessons || abriuSozinho.current) return;
    abriuSozinho.current = true;
    setMapeando('auto');
  }, [doTelegram, data?.mapaPendente, data?.importacao?.carregando, data?.totalLessons]);

  const source = data?.source;
  // A estante também mostra a contagem de aulas: atualiza quando a leitura termina.
  const carregando = !!data?.importacao?.carregando || !!data?.download?.ativo;
  useEffect(() => {
    if (!carregando) qc.invalidateQueries({ queryKey: ['courses'] });
  }, [carregando, qc]);

  useEffect(() => {
    // Cada re-escaneio do Drive/Telegram percorre a origem inteira pela rede (cota, flood):
    // lá ele roda ao abrir o curso no máximo a cada 6 h (o "Re-escanear" manual saiu do menu).
    if (!source) return;
    if (source !== 'local') {
      const chave = `rescan.${id}`;
      const ultimo = Number(localStorage.getItem(chave) ?? 0);
      if (Date.now() - ultimo < 6 * 3600_000) return;
      try {
        localStorage.setItem(chave, String(Date.now()));
      } catch {
        /* modo privado */
      }
      void api.rescan(id).then(
        (res) => {
          if (!('status' in res) && (res.added || res.missing || res.relinked)) qc.invalidateQueries({ queryKey: ['course', id] });
        },
        () => undefined,
      );
      return;
    }
    let cancelled = false;
    api
      .rescan(id)
      .then((res) => {
        if (cancelled) return;
        if ('status' in res) {
          setRootIssue(true);
          return;
        }
        setRootIssue(false);
        if (res.added || res.missing || res.relinked) qc.invalidateQueries({ queryKey: ['course', id] });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, source]);

  if (isLoading || !data) {
    return (
      <div className="mx-auto max-w-6xl px-6 py-8">
        <div className="h-5 w-24 animate-pulse rounded bg-neutral-800 motion-reduce:animate-none" />
        <div className="mt-3 h-8 w-2/3 animate-pulse rounded bg-neutral-800 motion-reduce:animate-none" />
        <div className="mt-5 h-28 animate-pulse rounded-xl bg-neutral-900 motion-reduce:animate-none" />
      </div>
    );
  }

  const allLessons = data.modules.flatMap((m) => m.lessons);
  const cont = pickContinue(allLessons);
  const pct = percent(data.completedLessons, data.totalLessons);
  const onToggle = (lid: string, completed: boolean) => setComplete.mutate({ id: lid, completed });
  const abertosDoCurso = abertos[id] ?? (cont ? caminhoDaAula(arvoreDoCurso(data), cont.id) : []);
  const alternarModulo = (nome: string) => {
    const lista = abertosDoCurso.includes(nome)
      ? abertosDoCurso.filter((n) => n !== nome)
      : [...abertosDoCurso, nome];
    setAbertos({ ...abertos, [id]: lista });
  };
  const chooseView = (v: 'list' | 'grid') => {
    setView(v);
    setPref('course.view', v);
  };
  // Toda aula tem Renomear; as do Drive e do Telegram também Baixar/Excluir download.
  const abrirMenuAula = (l: LessonDTO, e: MouseEvent) => {
    e.preventDefault();
    setMenuAula({ l, x: e.clientX, y: e.clientY });
  };
  // Só na playlist: a aula vira um arquivo de outra subpasta (servidor), com o progresso.
  const arrasteDaAula = (l: LessonDTO) =>
    data.deLink && !l.missing
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.dataTransfer.setData('application/x-astroflix-aula', l.id);
            e.dataTransfer.effectAllowed = 'move';
            setAulaArrastada(l.id);
          },
          onDragEnd: () => {
            setAulaArrastada(null);
            setAlvoSub(undefined);
          },
        }
      : {};
  const soltarEm = (modulo: string | null) => ({
    onDragOver: (e: DragEvent) => {
      if (!aulaArrastada) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (alvoSub !== modulo) setAlvoSub(modulo);
    },
    onDragLeave: () => setAlvoSub((a) => (a === modulo ? undefined : a)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const lid = e.dataTransfer.getData('application/x-astroflix-aula');
      setAulaArrastada(null);
      setAlvoSub(undefined);
      if (!lid) return;
      api.moverAulaParaSubPlaylist(lid, modulo).then(
        () => {
          qc.invalidateQueries({ queryKey: ['course', id] });
          setNotice(modulo ? `Aula movida para "${(data.subPlaylists ?? []).find((s) => s.pasta === modulo)?.nome ?? modulo}".` : 'Aula movida para fora das sub-playlists.');
        },
        () => setNotice('Não deu para mover a aula. Tente de novo.'),
      );
    },
  });
  // Buscando, só as aulas e arquivos achados, sem as pastas: o que a pessoa quer é a aula.
  const achados = buscaAdiada ? buscarNaArvore(arvoreDoCurso(data), buscaAdiada) : null;
  const arvore = achados ? achados.achados : arvoreDoCurso(data);
  const linhaDaAula = (l: LessonDTO, titulo: string) => (
    <div
      key={l.id}
      className={`flex items-center gap-3 rounded-lg bg-neutral-900 px-3 py-2 ${l.missing ? 'opacity-50' : ''}${aulaArrastada === l.id ? ' opacity-50' : ''}`}
      onContextMenu={abrirMenuAula ? (e) => abrirMenuAula(l, e) : undefined}
      {...arrasteDaAula(l)}
    >
      {/* A caixa de concluída fica à esquerda, onde o olho começa a linha. */}
      <BotaoConcluida feito={l.completed} onMudar={(v) => onToggle(l.id, v)} />
      <Link
        to={`/lesson/${l.id}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <CapaAula src={api.lessonThumbUrl(l.id)} className="aspect-video w-16 shrink-0 rounded" loading="lazy" />
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="truncate">{titulo}</span>
          {l.baixada === true && <IconeOffline />}
        </span>
        <span className="shrink-0 text-right text-xs">
          {l.missing ? (
            <span className="text-amber-300" title="arquivo não encontrado">
              <span className="sm:hidden">⚠</span>
              <span className="hidden sm:inline">arquivo não encontrado</span>
            </span>
          ) : l.completed ? (
            <span className="inline-flex items-center gap-1.5 text-green-400" title="concluída">
              <CaixaConcluida feito />
              <span className="hidden sm:inline">concluída</span>
            </span>
          ) : l.position > 0 ? (
            <span className="text-neutral-400" title="em progresso">
              <span className="sm:hidden">▓</span>
              <span className="hidden sm:inline">em progresso</span>
            </span>
          ) : null}
        </span>
        {/* A duração fecha a linha, alinhada à direita de todas. */}
        <span className="w-12 shrink-0 text-right text-xs tabular-nums text-neutral-500">{formatDuration(l.durationSec)}</span>
      </Link>
      {/* Escrever a descrição ou ligar um arquivo a ela, direto da lista. */}
      <button
        type="button"
        aria-label={`Descrição de ${titulo}`}
        title="Descrição: escrever ou apontar um arquivo"
        onClick={() => setDescrevendo(l)}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-neutral-500 hover:bg-neutral-800 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <FileText size={16} />
      </button>
    </div>
  );
  // O arquivo que não é vídeo é um item da lista como a aula, no mesmo formato:
  // o que o app sabe mostrar (PDF, texto, Word, planilha…) abre no visualizador, o resto é baixado.
  const abrirArquivo = (m: MaterialDTO, e: MouseEvent) => {
    if (tipoDeVisualizacao(m.name)) {
      e.preventDefault();
      setVisualizado({ id: m.id, name: m.name });
    } else cliqueFora(e, materialUrl(m.id, true));
  };
  const linhaDoArquivo = (m: MaterialDTO, anexo = false) => (
    <a
      key={m.id}
      href={materialUrl(m.id, true)}
      download={m.name}
      onClick={(e) => abrirArquivo(m, e)}
      className={`flex items-center gap-3 rounded-lg bg-neutral-900 px-3 py-2 hover:bg-neutral-800/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600${anexo ? ' ml-6' : ''}`}
    >
      <span className="grid aspect-video w-16 shrink-0 place-items-center rounded bg-neutral-800 text-[10px] font-semibold tracking-wide text-neutral-400">
        {KIND_LABEL[m.kind]}
      </span>
      <span className="w-8 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{m.name}</span>
      <span className="shrink-0 text-xs text-neutral-500">{formatBytes(m.sizeBytes)}</span>
      <span className="grid h-11 w-11 shrink-0 place-items-center text-xs text-neutral-500 sm:w-auto sm:min-w-28 sm:justify-end">
        {tipoDeVisualizacao(m.name) ? 'Abrir' : 'Baixar'}
      </span>
    </a>
  );
  // Aulas e arquivos seguidos do mesmo nível viram um bloco (lista ou grade), na
  // ordem da pasta; cada pasta é uma seção recolhível, recuada um pouco a cada nível.
  const nivel = (nos: No[], profundidade: number): ReactNode[] => {
    const saida: ReactNode[] = [];
    let soltas: Array<Exclude<No, { tipo: 'pasta' }>> = [];
    const fecharSoltas = () => {
      if (!soltas.length) return;
      const lote = soltas;
      soltas = [];
      const chave = `itens-${lote[0].tipo === 'aula' ? lote[0].aula.id : lote[0].material.id}`;
      saida.push(
        view === 'grid' ? (
          <LessonGrid
            key={chave}
            itens={lote.flatMap((s) => (s.tipo === 'aula' ? [s.aula, ...s.anexos] : [s.material]))}
            titulos={new Map(lote.flatMap((s) => (s.tipo === 'aula' ? [[s.aula.id, s.titulo] as const] : [])))}
            size={gridSize}
            onToggleComplete={onToggle}
            onMenu={abrirMenuAula}
            onAbrirArquivo={abrirArquivo}
            arrastar={data.deLink ? arrasteDaAula : undefined}
          />
        ) : (
          <div key={chave} className="grid grid-cols-1 gap-x-4 gap-y-1.5 lg:grid-cols-2">
            {lote.map((s) =>
              s.tipo === 'material' ? (
                linhaDoArquivo(s.material)
              ) : s.anexos.length ? (
                // Os anexos ficam logo abaixo da aula, na mesma célula: na grade de duas
                // colunas, o item seguinte iria para o lado dela.
                <div key={s.aula.id} className="space-y-1.5">
                  {linhaDaAula(s.aula, s.titulo)}
                  {s.anexos.map((m) => linhaDoArquivo(m, true))}
                </div>
              ) : (
                linhaDaAula(s.aula, s.titulo)
              ),
            )}
          </div>
        ),
      );
    };
    for (const no of nos) {
      if (no.tipo !== 'pasta') {
        soltas.push(no);
        continue;
      }
      fecharSoltas();
      const recolhido = !abertosDoCurso.includes(no.chave);
      const concluidas = no.aulas.filter((l) => l.completed).length;
      const moduloFeito = moduloConcluido(no.aulas);
      const id = `pasta-${no.chave}`;
      // Na playlist, o módulo de uma sub-playlist também recebe a aula arrastada.
      const ehSub = !!data.deLink && (data.subPlaylists ?? []).some((sp) => sp.pasta === no.chave);
      saida.push(
        <section
          key={no.chave}
          {...(ehSub ? soltarEm(no.chave) : {})}
          className={`${profundidade ? 'ml-2 border-l border-neutral-800 pl-3' : ''}${ehSub && alvoSub === no.chave ? ' rounded-lg ring-2 ring-blue-600' : ''}`}
        >
          <h2 className="mb-1 flex items-center gap-1">
            {/* Fora do botão de recolher (botão dentro de botão não existe): marcar não recolhe. */}
            {no.aulas.length > 0 && (
              <BotaoConcluida
                doModulo
                feito={moduloFeito}
                size={profundidade ? 13 : 15}
                className="h-8 w-8"
                onMudar={(v) => marcarModulo.mutate({ aulas: no.aulas, completed: v })}
              />
            )}
            <button
              type="button"
              onClick={() => alternarModulo(no.chave)}
              aria-expanded={!recolhido}
              aria-controls={id}
              className={`flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left font-semibold text-neutral-300 hover:bg-neutral-900 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                profundidade ? 'text-xs' : 'text-sm'
              }`}
            >
              <ChevronRight
                size={16}
                className={`shrink-0 text-neutral-500 transition-transform motion-reduce:transition-none ${recolhido ? '' : 'rotate-90'}`}
              />
              <span className="min-w-0 flex-1 truncate">{no.nome}</span>
              <span className={`shrink-0 text-xs font-normal ${moduloFeito ? 'text-green-400' : 'text-neutral-500'}`}>
                {no.aulas.length ? `${concluidas}/${no.aulas.length}` : `${no.materiais} arquivo${no.materiais === 1 ? '' : 's'}`}
              </span>
            </button>
          </h2>
          {!recolhido && (
            <div id={id} className="space-y-2 pb-3">
              {nivel(no.filhos, profundidade + 1)}
            </div>
          )}
        </section>,
      );
    }
    fecharSoltas();
    return saida;
  };

  const acaoAula = (l: LessonDTO) => {
    setMenuAula(null);
    const pedido = l.baixada ? api.excluirDownloadAula(l.id) : api.baixarAula(l.id);
    void pedido.then(
      () => {
        qc.invalidateQueries({ queryKey: ['course', id] });
        qc.invalidateQueries({ queryKey: ['armazenamento'] });
        setNotice(l.baixada ? `Download de "${l.title}" excluído. Ela continua tocando pela internet.` : null);
      },
      () => setNotice(l.baixada ? 'Não deu para excluir o download. Tente de novo.' : 'Não deu para começar o download. Tente de novo.'),
    );
  };
  // Curso já organizado que ganhou aulas no re-escaneio: elas pedem um módulo.
  const aulasNovas = data.mapeado && data.source === 'telegram' ? allLessons.filter((l) => !l.mapeada && !l.missing) : [];
  // Os caminhos dos módulos, com os pais que só têm submódulos (sem aula própria)
  // antes dos filhos, para também dar para escolhê-los.
  const modulosDoMapa = [
    ...new Set(
      allLessons
        .filter((l) => l.mapeada && l.module)
        .flatMap((l) => (l.module as string).split('/').map((_, i, partes) => partes.slice(0, i + 1).join('/'))),
    ),
  ];
  const depoisDeMapear = (movidos: number) => {
    qc.invalidateQueries({ queryKey: ['course', id] });
    qc.invalidateQueries({ queryKey: ['courses'] });
    qc.invalidateQueries({ queryKey: ['armazenamento'] });
    setNotice(
      movidos
        ? `Curso organizado. ${movidos === 1 ? '1 arquivo baixado foi' : `${movidos} arquivos baixados foram`} para as pastas novas.`
        : 'Curso organizado.',
    );
  };
  const salvarMapa = async (modulos: MapaModulo[]) => {
    const r = await api.salvarMapa(id, modulos);
    setMapeando(null);
    setProposta(undefined);
    depoisDeMapear(r.movidos);
  };
  const pularMapa = () => {
    setMapeando(null);
    setProposta(undefined);
    void api.pularMapa(id).then(() => qc.invalidateQueries({ queryKey: ['course', id] }));
  };

  const chooseSize = (n: number) => {
    setGridSize(n);
    setPref('course.gridSize', n);
  };

  return (
    <div className="relative">
      {/* Backdrop ambiente: a capa do curso desfocada e escurecida, com scrim para o
          studio-black — o conteúdo ilumina o palco (cinema pessoal). Puramente
          decorativo (aria-hidden); some sozinho quando não há capa. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[26rem] overflow-hidden" aria-hidden>
        <CapaAula src={api.courseCoverUrl(id)} className="h-full w-full scale-110 object-cover opacity-35 blur-2xl" ocultar="display" />
        <div className="absolute inset-0 bg-gradient-to-b from-transparent via-studio-black/40 to-studio-black" />
      </div>

      <div className="relative mx-auto max-w-6xl px-6 py-8">
      <div className="flex items-center justify-between">
        <Link
          to={caminhoDaCategoria(data.collectionId)}
          className="inline-flex items-center gap-1.5 rounded text-sm text-neutral-400 transition-colors hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <ArrowLeft size={16} /> {nomeCategoria ?? 'Categoria'}
        </Link>
        <div className="flex items-center gap-1">
          <Link
            to={caminhoDaCategoria(data.collectionId, 'questoes')}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-sm text-neutral-400 transition-colors hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Cards size={16} /> Questões
          </Link>
          <CourseMenu
            course={{
              id: data.id,
              title: data.title,
              source: data.source,
              collectionId: data.collectionId,
              pastaConectada: data.pastaConectada,
              baixadas: data.download?.baixadas ?? 0,
              primeiraAulaId: allLessons[0]?.id ?? null,
              tamanhoRemoto: data.tamanhoRemoto,
              deLink: data.deLink,
              playlistNosDownloads: data.playlistNosDownloads,
            }}
            onNotice={(t) => setNotice(t)}
            pedirBaixar={pedirBaixar}
          />
        </div>
      </div>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{data.title}</h1>

      {data.deLink && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-neutral-400">Sub-playlists:</span>
          {(data.subPlaylists ?? []).length === 0 && <span className="text-neutral-500">nenhuma</span>}
          {/* Também são alvos: solte uma aula arrastada numa delas. */}
          {(data.subPlaylists ?? []).map((sp) => (
            <span
              key={sp.pasta}
              {...soltarEm(sp.pasta)}
              className={`rounded px-2 py-0.5 ${alvoSub === sp.pasta ? 'bg-blue-600 text-white' : aulaArrastada ? 'bg-neutral-700 text-neutral-100 ring-1 ring-blue-600/60' : 'bg-neutral-800 text-neutral-300'}`}
            >
              {sp.nome}
            </span>
          ))}
          {aulaArrastada && (data.subPlaylists ?? []).length > 0 && (
            <span
              {...soltarEm(null)}
              className={`rounded border border-dashed px-2 py-0.5 ${alvoSub === null ? 'border-blue-600 bg-blue-600 text-white' : 'border-neutral-600 text-neutral-300'}`}
            >
              Fora das sub-playlists
            </span>
          )}
          {(data.subPlaylists ?? []).length > 0 && !aulaArrastada && (
            <span className="text-xs text-neutral-500">arraste uma aula para cá para mudá-la de sub-playlist</span>
          )}
          <button
            type="button"
            onClick={() => setNovaSub(true)}
            className="min-h-[36px] rounded px-2 text-neutral-300 underline decoration-neutral-600 underline-offset-2 hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            + Nova sub-playlist
          </button>
        </div>
      )}
      {data.deLink && allLessons.length === 0 && !data.importacao?.carregando && (
        <div className="mt-4" role="status">
          <Banner tone="info">
            Playlist vazia. Abra a aula no Chrome, logado no site, clique no ícone do Astroflix e escolha <b>{data.title}</b>. A
            extensão fica em <Link to="/settings" className="underline underline-offset-2">Configurações → Extensão do navegador</Link>.
          </Banner>
        </div>
      )}
      {data.source === 'local' && data.importacao && (data.importacao.carregando || data.importacao.erro) && (
        <div className="mt-4" role="status">
          {data.importacao.carregando ? (
            <Banner tone="info">
              Baixando os vídeos do link: {data.importacao.feitos ?? 0} de {data.importacao.total ?? 0}
              {data.importacao.atual
                ? ` · ${data.importacao.atual.titulo}${data.importacao.atual.pct != null ? ` (${Math.round(data.importacao.atual.pct)}%)` : ''}`
                : ''}
              . As aulas aparecem aqui conforme chegam.
            </Banner>
          ) : (
            <Banner>
              {data.importacao.erro === 'sem-ytdlp'
                ? 'O download parou: o yt-dlp não foi encontrado. Instale e tente de novo.'
                : `O download parou: ${data.importacao.erro}.`}{' '}
              <button
                type="button"
                onClick={() => void api.linksTentarDeNovo(data.id).then(() => qc.invalidateQueries({ queryKey: ['course', data.id] }))}
                className="underline underline-offset-2 hover:text-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Tentar de novo
              </button>{' '}
              <button
                type="button"
                onClick={() => void api.linksLogDoCurso(data.id).then((t) => setLogLink(t ?? 'Nenhum log ainda.'))}
                className="underline underline-offset-2 hover:text-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Ver log
              </button>
              {logLink !== null && (
                <pre tabIndex={0} aria-label="Log dos downloads" className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-neutral-950 p-2 font-mono text-[11px] text-neutral-300">
                  {logLink}
                </pre>
              )}
            </Banner>
          )}
        </div>
      )}
      {data.source === 'drive' && data.importacao?.carregando && (
        <div className="mt-4" role="status">
          <Banner tone="info">
            Lendo a pasta do Drive… {allLessons.length > 0 ? `${allLessons.length} aula(s) até agora; as outras vão aparecendo.` : 'as aulas vão aparecendo aqui.'}
          </Banner>
        </div>
      )}
      {!data.importacao?.carregando && data.download && (data.download.ativo || data.download.erro) && (
        <div className="mt-4" role="status">
          {data.download.erro && !data.download.ativo ? (
            <Banner>
              O download das próximas aulas parou:{' '}
              {data.source === 'telegram' ? mensagemErroTelegram(data.download.erro) : mensagemErroDrive(data.download.erro)} Elas
              continuam tocando direto do {data.source === 'telegram' ? 'Telegram' : 'Drive'}, e o download tenta de novo quando você
              abrir uma aula.
            </Banner>
          ) : (
            <Banner tone="info">
              Baixando aulas para tocarem sem internet. Para ter o curso todo, use <b>Baixar</b> no menu ⋯.
            </Banner>
          )}
        </div>
      )}
      {data.source === 'drive' && !data.importacao?.carregando && data.importacao?.erro && (
        <div className="mt-4">
          <Banner>
            A leitura da pasta parou no meio: {mensagemErroDrive(data.importacao.erro)} Use <b>Re-escanear agora</b> no menu ⋯ para terminar.
          </Banner>
        </div>
      )}
      {rootIssue && (
        <div className="mt-4">
          <Banner>
            Pasta do curso indisponível — se ela mudou de lugar, re-aponte pelo menu ⋯.{' '}
            <HelpLink topico="curso-sumiu">Entenda o que aconteceu</HelpLink>
          </Banner>
        </div>
      )}
      {!rootIssue && allLessons.some((l) => l.missing) && (
        <div className="mt-4">
          <Banner>
            {allLessons.filter((l) => l.missing).length} aula(s) não encontrada(s). Re-aponte a pasta pelo menu ⋯ para recuperar.
          </Banner>
        </div>
      )}
      {notice && <div className="mt-4 rounded-lg bg-neutral-900 px-3 py-2 text-sm text-neutral-300">{notice}</div>}

      {cont ? (
        <button
          type="button"
          onClick={() => navigate(`/lesson/${cont.id}`)}
          className="mt-6 flex w-full items-center gap-4 rounded-xl bg-neutral-900/80 p-4 text-left outline-none backdrop-blur-sm transition-shadow motion-reduce:transition-none hover:ring-2 hover:ring-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600 sm:gap-5"
        >
          <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-neutral-800 sm:w-44">
            <CapaAula
              src={api.lessonThumbUrl(cont.id)}
              className="absolute inset-0"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs uppercase tracking-wide text-blue-400">Continuar</div>
            <div className="mt-0.5 truncate font-medium sm:text-lg">{cont.title}</div>
            <div className="mt-0.5 text-sm text-neutral-400">
              {cont.position > 0 ? `${formatDuration(cont.position)} / ${formatDuration(cont.durationSec)}` : 'Começar'}
            </div>
          </div>
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-blue-600 text-white">
            <Play size={20} />
          </div>
        </button>
      ) : (
        <div className="mt-5 flex items-center gap-2 rounded-xl bg-neutral-900 p-4 text-green-400">
          <CaixaConcluida feito size={18} /> Curso concluído
        </div>
      )}

      <div className="mt-6">
        <div className="h-1.5 rounded bg-neutral-800">
          <div className="h-full rounded bg-blue-500" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1.5 text-sm text-neutral-400">
          {data.completedLessons}/{data.totalLessons} aulas · {pct}%
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3 text-sm">
        <div className="inline-flex overflow-hidden rounded-lg border border-neutral-800">
          <button
            type="button"
            onClick={() => chooseView('list')}
            aria-pressed={view === 'list'}
            className={`inline-flex h-11 items-center gap-1.5 px-3 transition-colors motion-reduce:transition-none ${view === 'list' ? 'bg-neutral-700 text-neutral-100' : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800'}`}
          >
            <List size={16} /> Lista
          </button>
          <button
            type="button"
            onClick={() => chooseView('grid')}
            aria-pressed={view === 'grid'}
            className={`inline-flex h-11 items-center gap-1.5 px-3 transition-colors motion-reduce:transition-none ${view === 'grid' ? 'bg-neutral-700 text-neutral-100' : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800'}`}
          >
            <LayoutGrid size={16} /> Grade
          </button>
        </div>
        <OrigemDoCurso source={data.source} deLink={!!data.deLink} />
        {(data.source !== 'local' || data.deLink) && (
          <BotaoBaixarCurso
            baixando={!!downloads?.itens.some((e) => e.courseId === data.id && e.ativo)}
            tudoBaixado={data.source !== 'local' && !!data.download && data.download.total > 0 && data.download.baixadas >= data.download.total}
            parte={data.source !== 'local' && data.download ? data.download : null}
            onBaixar={() => setPedirBaixar((n) => n + 1)}
          />
        )}
        {/* Slider só no desktop: no celular a grade já clampa a 45vw e o controle
            não teria efeito — e cortava o toggle Lista/Grade em 375px. */}
        {view === 'grid' && (
          <label className="hidden items-center gap-2 text-neutral-400 sm:flex">
            Tamanho
            <input
              type="range"
              min={120}
              max={360}
              step={20}
              value={gridSize}
              onChange={(e) => chooseSize(Number(e.target.value))}
              className="accent-blue-600"
            />
          </label>
        )}
        <CampoBusca valor={busca} onMudar={setBusca} className="min-w-[14rem] flex-1 sm:ml-auto sm:max-w-xs" />
      </div>

      <div className="mt-6 space-y-2">
        {achados && !achados.total ? (
          <p className="py-8 text-center text-sm text-neutral-500">Nenhuma aula com “{buscaAdiada}” neste curso.</p>
        ) : (
          <>
            {achados && (
              <p className="text-xs text-neutral-500">
                {achados.total} encontrad{achados.total === 1 ? 'a' : 'as'}
                {achados.total > achados.achados.length && `, mostrando ${achados.achados.length}; digite mais para afunilar`}
              </p>
            )}
            {nivel(arvore, 0)}
          </>
        )}
      </div>

      {visualizado && <VisualizadorArquivo viewer={visualizado} onFechar={fecharVisualizador} />}
      </div>
      {menuAula && (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={() => setMenuAula(null)}
            onContextMenu={(e) => (e.preventDefault(), setMenuAula(null))}
          />
          <div
            role="menu"
            aria-label={menuAula.l.title}
            className="fixed z-40 w-48 overflow-hidden rounded-lg border border-neutral-700 bg-neutral-900 py-1 shadow-lg shadow-black/40"
            style={{ left: Math.min(menuAula.x, window.innerWidth - 200), top: Math.min(menuAula.y, window.innerHeight - 300) }}
            onKeyDown={(e) => e.key === 'Escape' && setMenuAula(null)}
          >
            <button
              type="button"
              role="menuitem"
              autoFocus
              className="block w-full px-3 py-2.5 text-left text-sm hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none"
              onClick={() => {
                setRenomeando(menuAula.l);
                setMenuAula(null);
              }}
            >
              Renomear
            </button>
            <button
              type="button"
              role="menuitem"
              className="block w-full px-3 py-2.5 text-left text-sm hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none"
              onClick={() => {
                setDescrevendo(menuAula.l);
                setMenuAula(null);
              }}
            >
              Descrição…
            </button>
            <RevisaoNoMenu lessonId={menuAula.l.id} onFeito={() => setMenuAula(null)} />
            {data?.source === 'local' || menuAula.l.missing ? null : menuAula.l.baixada && data?.pastaConectada ? (
              // Pasta conectada: o arquivo é da pessoa, e o app não o apaga.
              <div role="menuitem" aria-disabled className="px-3 py-2.5 text-sm text-neutral-500">
                Na pasta conectada
              </div>
            ) : (
              <button
                type="button"
                role="menuitem"
                className={`block w-full px-3 py-2.5 text-left text-sm hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none ${menuAula.l.baixada ? 'text-red-400' : ''}`}
                onClick={() => acaoAula(menuAula.l)}
              >
                {menuAula.l.baixada ? 'Excluir download' : 'Baixar'}
              </button>
            )}
          </div>
        </>
      )}
      {mapeando && data.source === 'telegram' && (
        <MapearCurso
          curso={data}
          primeiraVez={mapeando === 'auto'}
          proposta={proposta}
          onSalvar={salvarMapa}
          onPular={pularMapa}
          onPorTexto={() => {
            setMapeando(null);
            setProposta(undefined);
            setPorTexto(true);
          }}
          onFechar={() => {
            setMapeando(null);
            setProposta(undefined);
          }}
        />
      )}
      {porTexto && data.source === 'telegram' && (
        <ModelarPorTexto
          courseId={id}
          onFechar={() => setPorTexto(false)}
          onProposta={(p) => {
            setPorTexto(false);
            setProposta(p);
            setMapeando('manual');
          }}
        />
      )}
      {!mapeando && !novasDepois && aulasNovas.length > 0 && !data.importacao?.carregando && (
        <AulasNovas
          key={aulasNovas.map((l) => l.id).join(',')}
          aulas={aulasNovas}
          modulos={modulosDoMapa}
          onColocar={async (escolhas) => {
            const r = await api.mapearAulasNovas(id, escolhas);
            depoisDeMapear(r.movidos);
          }}
          onOrganizarTudo={() => setMapeando('manual')}
          onDepois={() => setNovasDepois(true)}
        />
      )}
      {descrevendo && (
        <EditarDescricao courseId={id} aula={descrevendo} onClose={() => setDescrevendo(null)} onFeito={setNotice} />
      )}
      {renomeando && (
        <DialogoTexto
          titulo="Renomear aula"
          rotulo="Título"
          inicial={renomeando.title}
          dica="Só o nome que aparece aqui muda; o arquivo e o progresso ficam. Vazio volta ao nome do arquivo."
          permitirVazio
          onSalvar={async (t) => {
            await api.renomearAula(renomeando.id, t);
            qc.invalidateQueries({ queryKey: ['course', id] });
          }}
          onClose={() => setRenomeando(null)}
        />
      )}
      {novaSub && (
        <DialogoTexto
          titulo="Sub-playlist nova"
          rotulo="Nome"
          botao="Criar"
          dica="Vira um módulo deste curso. Na extensão, ela aparece embaixo desta playlist."
          onSalvar={async (t) => {
            await api.linksCriarSubPlaylist(id, t);
            qc.invalidateQueries({ queryKey: ['course', id] });
          }}
          onClose={() => setNovaSub(false)}
        />
      )}
    </div>
  );
}

const quadrado =
  'inline-grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-neutral-800 bg-neutral-900 text-neutral-300';

/** De onde o curso veio: Telegram, Google Drive, uma pasta do computador ou a extensão (link). */
function OrigemDoCurso({ source, deLink }: { source: 'local' | 'drive' | 'telegram'; deLink: boolean }) {
  const [Icone, nome] =
    source === 'telegram'
      ? [FaTelegram, 'Telegram']
      : source === 'drive'
        ? [FaGoogleDrive, 'Google Drive']
        : deLink
          ? [Puzzle, 'Extensão do navegador']
          : [Folder, 'Pasta do computador'];
  return (
    <span className={quadrado} title={`Veio de: ${nome}`} role="img" aria-label={`Veio de: ${nome}`}>
      <Icone size={18} aria-hidden />
    </span>
  );
}

/** O "Baixar" do curso à mão, sem abrir o menu ⋯. */
function BotaoBaixarCurso({
  baixando,
  tudoBaixado,
  parte,
  onBaixar,
}: {
  baixando: boolean;
  tudoBaixado: boolean;
  /** Quantas aulas já estão na pasta: em parte, o ícone fica azul e diz quantas. */
  parte: { total: number; baixadas: number } | null;
  onBaixar: () => void;
}) {
  const emParte = !tudoBaixado && !!parte && parte.baixadas > 0;
  const rotulo = baixando
    ? 'Baixando'
    : tudoBaixado
      ? 'Tudo baixado'
      : emParte
        ? `${parte!.baixadas} de ${parte!.total} aulas baixadas. Baixar o resto`
        : 'Não baixado. Baixar o curso';
  return (
    <button
      type="button"
      onClick={onBaixar}
      disabled={baixando || tudoBaixado}
      aria-label={rotulo}
      title={rotulo}
      className={`${quadrado} hover:bg-neutral-800 hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:hover:bg-neutral-900 ${tudoBaixado ? 'text-green-400 disabled:hover:text-green-400' : emParte ? 'text-blue-400' : ''}`}
    >
      {baixando ? (
        <LoaderCircle size={18} aria-hidden className="animate-spin motion-reduce:animate-none" />
      ) : tudoBaixado ? (
        <CircleCheck size={18} aria-hidden />
      ) : (
        <IconeDownload size={18} aria-hidden />
      )}
    </button>
  );
}

/** "Revisar" no botão direito da aula: os prazos e, se já está na lista, tirar. */
function RevisaoNoMenu({ lessonId, onFeito }: { lessonId: string; onFeito: () => void }) {
  const { data } = useQuery({ queryKey: ['revisaoDaAula', lessonId], queryFn: () => api.prazoDaRevisao(lessonId) });
  return (
    <div className="border-y border-neutral-800 px-1 py-1">
      <OpcoesDeRevisao aulas={[lessonId]} prazoAtual={data?.prazo ?? null} onFeito={onFeito} />
    </div>
  );
}
