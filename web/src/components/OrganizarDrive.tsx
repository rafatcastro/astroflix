import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, type EstadoPreviaDrive, type NoPreviaDrive } from '../api/client';
import { useCollections } from '../api/hooks';
import { autorizarNoGoogle, mensagemErroDrive } from '../api/driveAuth';
import { formatBytes } from '../lib/format';
import { ChevronRight, Pencil } from './icons';

// "Organizar antes de importar": uma pasta grande do Drive (vários cursos dentro)
// virava um curso só, com cada curso como módulo. Aqui a pessoa marca o que é curso,
// renomeia, deixa pastas de fora e escolhe a categoria; ao salvar, o servidor monta
// no Drive dela `Astroflix/<Categoria>/<Curso>/<Módulo>/` com atalhos para os
// originais (que nunca são mexidos) e cria um curso por pasta marcada, lendo o
// espelho (server/src/drive/espelho.ts).

interface Totais {
  videos: number;
  bytes: number;
}

function totaisDe(raiz: NoPreviaDrive): Map<string, Totais> {
  const m = new Map<string, Totais>();
  const somar = (n: NoPreviaDrive): Totais => {
    const t = { videos: n.videos, bytes: n.bytes };
    for (const f of n.filhos) {
      const s = somar(f);
      t.videos += s.videos;
      t.bytes += s.bytes;
    }
    m.set(n.id, t);
    return t;
  };
  somar(raiz);
  return m;
}

// Nome de módulo: "01-Início", "Módulo 03", "Aula 2", "Bônus"… É o que separa um
// curso (os filhos são módulos numerados) de uma pasta de tema ou de autor (os filhos
// são cursos com nome próprio), já que a profundidade sozinha não diz: no Drive do
// dono, "Cursos/DevOps/Devops na Nuvem/01-Início/<módulo>/aulas".
const PARECE_MODULO = /^\s*(\d|m[oó]dulo|aula|semana|parte|cap[ií]tulo|se[cç][aã]o|unidade|etapa|fase|b[oô]nus|extra)/i;

// Desce os níveis até a pasta que é o curso: tem vídeos soltos, ou vídeos só um nível
// abaixo, ou subpastas que parecem módulos. Pasta que só embrulha outra é pulada.
// Testado na pasta "Cursos" do dono (12 mil pastas): 47 cursos, cada um no seu tema.
function sugerir(raiz: NoPreviaDrive, totais: Map<string, Totais>): Set<string> {
  const temVideo = (n: NoPreviaDrive) => (totais.get(n.id)?.videos ?? 0) > 0;
  const cursos = new Set<string>();
  const descer = (n: NoPreviaDrive): void => {
    const comVideo = n.filhos.filter(temVideo);
    if (n.videos === 0 && comVideo.length === 1) return descer(comVideo[0]);
    const modulos = comVideo.filter((f) => PARECE_MODULO.test(f.nome)).length;
    if (n.videos > 0 || comVideo.every((f) => !f.filhos.some(temVideo)) || modulos * 2 >= comVideo.length) cursos.add(n.id);
    else comVideo.forEach(descer);
  };
  if (temVideo(raiz)) descer(raiz);
  return cursos;
}

const normalizar = (t: string) =>
  t
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .trim()
    .toLowerCase();

// A categoria de um curso: a pasta de tema em que ele mora (o primeiro nível abaixo da
// pasta escolhida; sendo filho direto dela, a própria pasta escolhida). Valor
// `nova:<nome>` quando ainda não há categoria com esse nome: ela é criada ao salvar.
function temaDe(id: string, raiz: NoPreviaDrive, pais: Map<string, string>, nomes: Map<string, string>): string | null {
  if (id === raiz.id) return null;
  const caminho: string[] = [];
  for (let p = pais.get(id); p; p = pais.get(p)) caminho.unshift(p);
  const tema = caminho.length === 1 ? caminho[0] : caminho[1];
  return nomes.get(tema) ?? null;
}

const plural = (n: number, um: string, varios: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`;

export default function OrganizarDrive({
  link,
  categoriaId,
  categoriaPelaPasta = false,
  onClose,
}: {
  link: string;
  categoriaId?: string;
  /** "Nova categoria → Do Google Drive": a pasta escolhida é a categoria de todos os cursos dela. */
  categoriaPelaPasta?: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: categorias } = useCollections();
  const [previaId, setPreviaId] = useState<string | null>(null);
  const [estado, setEstado] = useState<EstadoPreviaDrive | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [autorizando, setAutorizando] = useState(false);

  const [cursos, setCursos] = useState<Set<string>>(new Set());
  const [excluidos, setExcluidos] = useState<Set<string>>(new Set());
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const [categoriaDe, setCategoriaDe] = useState<Record<string, string>>({});
  const [abertos, setAbertos] = useState<Set<string>>(new Set());
  const [editando, setEditando] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const arvore = estado?.arvore ?? null;
  const totais = useMemo(() => (arvore ? totaisDe(arvore) : new Map<string, Totais>()), [arvore]);
  const pais = useMemo(() => {
    const m = new Map<string, string>();
    const andar = (n: NoPreviaDrive) => n.filhos.forEach((f) => (m.set(f.id, n.id), andar(f)));
    if (arvore) andar(arvore);
    return m;
  }, [arvore]);
  const nomesOriginais = useMemo(() => {
    const m = new Map<string, string>();
    const andar = (n: NoPreviaDrive) => (m.set(n.id, n.nome), n.filhos.forEach(andar));
    if (arvore) andar(arvore);
    return m;
  }, [arvore]);
  const categoriaPadrao = categoriaId ?? categorias?.[0]?.id ?? 'nova:Geral';
  const sugestaoDeCategoria = (id: string): string => {
    const tema = !arvore ? null : categoriaPelaPasta ? arvore.nome : temaDe(id, arvore, pais, nomesOriginais);
    if (!tema) return categoriaPadrao;
    const igual = categorias?.find((c) => normalizar(c.name) === normalizar(tema));
    return igual ? igual.id : `nova:${tema.trim()}`;
  };
  const categoriaDoCurso = (id: string): string => categoriaDe[id] ?? sugestaoDeCategoria(id);
  // As opções do seletor: as categorias que existem e as novas que algum curso usa.
  const novas = [...new Set([...cursos].map(sugestaoDeCategoria).filter((v) => v.startsWith('nova:')))];

  // Abre a leitura (com o login do Google, se faltar) e consulta até ela terminar.
  useEffect(() => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    void (async () => {
      let r = await api.drivePrevia(link);
      if (r.tipo === 'autorizar') {
        setAutorizando(true);
        const ok = await autorizarNoGoogle(r.url, { signal: ctrl.signal });
        setAutorizando(false);
        if (ctrl.signal.aborted) return;
        r = ok ? await api.drivePrevia(link) : { tipo: 'erro', erro: 'nao-autorizado' };
        if (r.tipo === 'autorizar') r = { tipo: 'erro', erro: 'nao-autorizado' };
      }
      if (ctrl.signal.aborted) return;
      if (r.tipo === 'erro') return setErro(r.erro);
      if (r.tipo === 'ok') setPreviaId(r.id);
    })();
    return () => ctrl.abort();
  }, [link]);

  const fase = estado?.fase;
  useEffect(() => {
    if (!previaId || fase === 'pronta' || fase === 'concluida' || fase === 'erro') return;
    let vivo = true;
    const t = window.setTimeout(() => {
      api
        .drivePreviaEstado(previaId)
        .then((e) => vivo && setEstado(e))
        .catch((e: Error) => vivo && setErro(e.message));
    }, estado ? 700 : 0);
    return () => {
      vivo = false;
      window.clearTimeout(t);
    };
  }, [previaId, estado, fase]);

  // Árvore lida: aplica a sugestão e abre o caminho até os cursos sugeridos.
  useEffect(() => {
    if (!arvore || cursos.size) return;
    const s = sugerir(arvore, totais);
    setCursos(s);
    const abrir = new Set<string>();
    for (const id of s) for (let p = pais.get(id); p; p = pais.get(p)) abrir.add(p);
    if (s.size === 1 && s.has(arvore.id)) abrir.add(arvore.id);
    setAbertos(abrir);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arvore]);

  // Terminou: os cursos aparecem na biblioteca; um só já abre.
  useEffect(() => {
    if (fase !== 'concluida' || !estado) return;
    void qc.invalidateQueries({ queryKey: ['courses'] });
    void qc.invalidateQueries({ queryKey: ['collections'] });
    if (estado.cursos.length === 1) {
      onClose();
      navigate(`/course/${estado.cursos[0].id}`);
    }
  }, [fase, estado, qc, navigate, onClose]);

  const fechar = () => {
    if (fase === 'aplicando') return; // a montagem continua no servidor; a janela espera
    if (previaId && fase !== 'concluida') void api.drivePreviaDescartar(previaId).catch(() => {});
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editando) {
        e.stopPropagation();
        fechar();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  const cursoAcima = (id: string): string | null => {
    for (let p = pais.get(id); p; p = pais.get(p)) if (cursos.has(p)) return p;
    return null;
  };
  const excluidoAcima = (id: string): boolean => {
    for (let p: string | undefined = id; p && !cursos.has(p); p = pais.get(p)) if (excluidos.has(p)) return true;
    return false;
  };

  const alternarCurso = (n: NoPreviaDrive) => {
    setCursos((atual) => {
      const novo = new Set(atual);
      if (novo.has(n.id)) {
        novo.delete(n.id);
        return novo;
      }
      // Curso dentro de curso duplicaria as aulas: marcar um tira os de dentro e o de fora.
      for (const c of atual) {
        let p: string | undefined = c;
        while (p && p !== n.id) p = pais.get(p);
        if (p === n.id) novo.delete(c);
      }
      for (let p = pais.get(n.id); p; p = pais.get(p)) novo.delete(p);
      novo.add(n.id);
      return novo;
    });
    setExcluidos((atual) => {
      const novo = new Set(atual);
      novo.delete(n.id);
      return novo;
    });
  };

  const alternarExcluido = (id: string) =>
    setExcluidos((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id);
      else novo.add(id);
      return novo;
    });

  const nomeDe = (n: NoPreviaDrive) => nomes[n.id] ?? n.nome;

  // O que entra: vídeos dos cursos sem as pastas de fora.
  const resumo = useMemo(() => {
    if (!arvore) return { cursos: 0, videos: 0, bytes: 0 };
    let videos = 0;
    let bytes = 0;
    const contar = (n: NoPreviaDrive, dentro: boolean) => {
      const entra = cursos.has(n.id) || (dentro && !excluidos.has(n.id));
      if (entra) {
        videos += n.videos;
        bytes += n.bytes;
      }
      for (const f of n.filhos) contar(f, entra);
    };
    contar(arvore, false);
    return { cursos: cursos.size, videos, bytes };
  }, [arvore, cursos, excluidos]);

  const aplicar = async () => {
    if (!previaId || !arvore || !cursos.size) return;
    setErro(null);
    // As categorias novas (temas do Drive sem categoria igual no app) nascem agora.
    const escolha = new Map([...cursos].map((id) => [id, categoriaDoCurso(id)]));
    const ids = new Map<string, string>();
    try {
      for (const v of new Set(escolha.values())) {
        if (v.startsWith('nova:')) ids.set(v, (await api.createCollection(v.slice(5))).id);
      }
      if (ids.size) void qc.invalidateQueries({ queryKey: ['collections'] });
    } catch {
      return setErro('google');
    }
    const categoriaFinal = (id: string) => {
      const v = escolha.get(id)!;
      return ids.get(v) ?? v;
    };
    const achar = (id: string, n: NoPreviaDrive): NoPreviaDrive | null =>
      n.id === id ? n : n.filhos.reduce<NoPreviaDrive | null>((r, f) => r ?? achar(id, f), null);
    try {
      await api.drivePreviaAplicar(previaId, {
        cursos: [...cursos].map((id) => ({ id, nome: nomeDe(achar(id, arvore)!), categoriaId: categoriaFinal(id) })),
        nomes,
        excluidos: [...excluidos],
      });
      setEstado((e) => (e ? { ...e, fase: 'aplicando', feitos: 0, total: 0, erro: null } : e));
    } catch (e) {
      setErro((e as Error).message);
    }
  };

  // A conta entrou antes da pasta espelho existir: falta o escopo de escrita.
  const darPermissao = async () => {
    try {
      const { url } = await api.driveIniciarAuth();
      setAutorizando(true);
      const ok = await autorizarNoGoogle(url);
      setAutorizando(false);
      if (ok) await aplicar();
      else setErro('nao-autorizado');
    } catch {
      setAutorizando(false);
      setErro('sem-conexao');
    }
  };

  const erroAtual = erro ?? (fase === 'erro' ? (estado?.erro ?? 'google') : null);

  const linha = (n: NoPreviaDrive, nivel: number): JSX.Element => {
    const ehCurso = cursos.has(n.id);
    const dentro = cursoAcima(n.id);
    const fora = dentro ? excluidoAcima(n.id) : false;
    const aberto = abertos.has(n.id);
    const t = totais.get(n.id) ?? { videos: 0, bytes: 0 };
    const vazio = t.videos === 0 && n.outros === 0 && !n.filhos.length;
    const apagado = (!ehCurso && !dentro) || fora;
    return (
      <li key={n.id}>
        <div
          className={`flex min-h-[44px] items-center gap-2 rounded-lg pr-2 ${ehCurso ? 'bg-neutral-800/70' : 'hover:bg-neutral-800/40'}`}
          style={{ paddingLeft: `${nivel * 20 + 4}px` }}
        >
          {n.filhos.length ? (
            <button
              type="button"
              aria-label={aberto ? `Recolher ${nomeDe(n)}` : `Abrir ${nomeDe(n)}`}
              aria-expanded={aberto}
              onClick={() =>
                setAbertos((a) => {
                  const novo = new Set(a);
                  if (novo.has(n.id)) novo.delete(n.id);
                  else novo.add(n.id);
                  return novo;
                })
              }
              className="grid h-8 w-8 shrink-0 place-items-center rounded text-neutral-400 hover:bg-neutral-700 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${aberto ? 'rotate-90' : ''}`} />
            </button>
          ) : (
            <span className="w-8 shrink-0" />
          )}

          {dentro && !ehCurso ? (
            <input
              type="checkbox"
              checked={!fora}
              disabled={fora && !excluidos.has(n.id)}
              onChange={() => alternarExcluido(n.id)}
              aria-label={`Incluir ${nomeDe(n)}`}
              className="h-4 w-4 shrink-0"
            />
          ) : null}

          <div className="min-w-0 flex-1">
            {editando === n.id ? (
              <input
                autoFocus
                defaultValue={nomeDe(n)}
                aria-label="Nome"
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  setNomes((m) => ({ ...m, [n.id]: v || n.nome }));
                  setEditando(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setEditando(null);
                  }
                }}
                className="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1 text-sm text-neutral-50 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            ) : (
              <div className={`flex items-center gap-1 ${apagado ? 'text-neutral-500' : 'text-neutral-100'}`}>
                <span className={`truncate text-sm ${ehCurso ? 'font-medium' : ''}`}>{nomeDe(n)}</span>
                {(ehCurso || (dentro && !fora)) && (
                  <button
                    type="button"
                    onClick={() => setEditando(n.id)}
                    aria-label={`Renomear ${nomeDe(n)}`}
                    className="grid h-7 w-7 shrink-0 place-items-center rounded text-neutral-500 hover:bg-neutral-700 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
            <div className="text-xs text-neutral-500">
              {vazio ? 'vazia' : [t.videos ? plural(t.videos, 'vídeo', 'vídeos') : null, t.bytes ? formatBytes(t.bytes) : null].filter(Boolean).join(' · ') || 'sem vídeos'}
              {dentro && !ehCurso && !fora ? ' · módulo' : ''}
            </div>
          </div>

          {ehCurso && (
            <select
              value={categoriaDoCurso(n.id)}
              onChange={(e) => setCategoriaDe((m) => ({ ...m, [n.id]: e.target.value }))}
              aria-label={`Categoria de ${nomeDe(n)}`}
              className="max-w-[10rem] shrink-0 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1 text-sm text-neutral-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {categorias?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji ? `${c.emoji} ` : ''}
                  {c.name}
                </option>
              ))}
              {novas.map((v) => (
                <option key={v} value={v}>
                  Nova: {v.slice(5)}
                </option>
              ))}
            </select>
          )}

          {!dentro && (
            <button
              type="button"
              onClick={() => alternarCurso(n)}
              aria-pressed={ehCurso}
              disabled={!ehCurso && t.videos === 0}
              className={`min-h-[32px] shrink-0 rounded-lg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-30 ${
                ehCurso ? 'bg-neutral-600 text-neutral-50 hover:bg-neutral-500' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
              }`}
            >
              {ehCurso ? 'Curso ✓' : 'É um curso'}
            </button>
          )}
        </div>
        {aberto && n.filhos.length > 0 && <ul>{n.filhos.map((f) => linha(f, nivel + 1))}</ul>}
      </li>
    );
  };

  const corpo = () => {
    if (autorizando) return <p className="p-6 text-sm text-neutral-300" role="status">Conclua a autorização no navegador que abriu.</p>;
    if (!arvore && erroAtual) return null;
    if (!arvore)
      return (
        <p className="p-6 text-sm text-neutral-300" role="status">
          {estado?.pastasLidas ? `Lendo a pasta… ${plural(estado.pastasLidas, 'pasta lida', 'pastas lidas')}` : 'Abrindo a pasta…'}
        </p>
      );
    if (fase === 'aplicando' || fase === 'concluida') {
      const pct = estado && estado.total ? Math.round((estado.feitos / estado.total) * 100) : 0;
      return (
        <div className="p-6" role="status">
          {fase === 'aplicando' ? (
            <>
              <p className="text-sm text-neutral-200">Criando a pasta organizada no seu Drive…</p>
              <p className="mt-1 text-xs text-neutral-500">
                {estado?.total ? `${estado.feitos.toLocaleString('pt-BR')} de ${estado.total.toLocaleString('pt-BR')} itens` : 'Preparando…'}
              </p>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-neutral-800">
                {pct > 0 && <div className="h-full bg-blue-500" style={{ width: `${pct}%` }} />}
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-green-400">Pronto. A pasta “Astroflix” no seu Drive já tem os cursos organizados.</p>
              <ul className="mt-3 space-y-1">
                {estado?.cursos.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate(`/course/${c.id}`);
                      }}
                      className="text-sm text-neutral-100 underline decoration-neutral-600 underline-offset-2 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                    >
                      {c.titulo}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      );
    }
    return <ul className="p-2">{linha(arvore, 0)}</ul>;
  };

  const editavel = !!arvore && (fase === 'pronta' || fase === 'erro');

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-4" onClick={fechar}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="organizar-drive-titulo"
        className="flex h-[min(720px,90dvh)] w-full max-w-2xl flex-col rounded-xl bg-neutral-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-neutral-800 p-4">
          <div id="organizar-drive-titulo" className="font-medium text-neutral-100">
            Organizar antes de importar
          </div>
          <p className="mt-1 text-sm text-neutral-400">
            {categoriaPelaPasta && arvore ? `A pasta “${arvore.nome}” vira a categoria dos cursos (dá para trocar em cada um). ` : ''}
            Marque cada pasta que é um curso. Dentro dele, as pastas viram módulos; desmarque o que não quer. Ao salvar, a pasta
            “Astroflix” do seu Drive recebe essa organização com atalhos, sem mexer nos arquivos originais.
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">{corpo()}</div>

        {erroAtual && (
          <div role="alert" className="mx-4 mb-3 rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-2 text-sm text-amber-200">
            {mensagemErroDrive(erroAtual)}
            {erroAtual === 'sem-permissao-escrita' && (
              <button
                type="button"
                onClick={() => void darPermissao()}
                className="ml-2 underline underline-offset-2 hover:text-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Dar permissão
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-3 border-t border-neutral-800 p-4">
          <p className="min-w-0 flex-1 truncate text-sm text-neutral-400">
            {editavel &&
              (resumo.cursos
                ? `${plural(resumo.cursos, 'curso', 'cursos')} · ${plural(resumo.videos, 'vídeo', 'vídeos')}${resumo.bytes ? ` · ${formatBytes(resumo.bytes)}` : ''}`
                : 'Nenhuma pasta marcada como curso')}
          </p>
          <button
            type="button"
            onClick={fechar}
            disabled={fase === 'aplicando'}
            className="rounded-lg px-3 py-2 text-sm text-neutral-300 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40"
          >
            {fase === 'concluida' ? 'Fechar' : 'Cancelar'}
          </button>
          {fase !== 'concluida' && (
            <button
              type="button"
              onClick={() => void aplicar()}
              disabled={!editavel || !resumo.cursos || autorizando}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40"
            >
              {fase === 'aplicando' ? 'Criando…' : 'Salvar e criar no Drive'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
