// O popup: conecta ao Astroflix (a chave vem do arquivo que o app grava na pasta da
// extensão; sem o app, tenta de novo sozinho), lista as playlists
// e manda a aula aberta para a escolhida. O "Importar várias aulas" só dispara o
// trabalho, que roda no background.js: o popup fecha quando perde o foco.
import { useEffect, useRef, useState } from 'react';
import {
  acharApp,
  api,
  curriculoDaUdemy,
  slugDaUdemy,
  ERROS,
  lerConfig,
  playlistsComDestino,
  separar,
  textosDoSeletor,
  tituloDaAula,
  type Config,
  type Lote,
  type Playlist,
  type VideoVisto,
} from './app';
import { PASTA } from './baixar';

interface Mensagem {
  texto: string;
  tipo?: 'erro' | 'ok';
}
type Avisar = (texto: string, tipo?: Mensagem['tipo']) => void;
type Tela = 'iniciando' | 'procurando' | 'principal';

// Sem o app (fechado, ainda abrindo) ou sem a chave (extensão carregada de outra
// pasta): o popup tenta de novo sozinho, sem pedir nada. Não há chave para colar.
const INTERVALO = 3000;

export function Popup() {
  const [tela, setTela] = useState<Tela>('iniciando');
  const [cfg, setCfg] = useState<Config | null>(null);
  const [aba, setAba] = useState<chrome.tabs.Tab | null>(null);
  const [msg, setMsg] = useState<Mensagem>({ texto: '' });
  const [tentativa, setTentativa] = useState(0);
  const avisar: Avisar = (texto, tipo) => setMsg({ texto, tipo });

  useEffect(() => {
    let vivo = true;
    let timer: number | undefined;
    void (async () => {
      const c = await lerConfig();
      if (!vivo) return;
      if (tentativa === 0) {
        // A aba da página, não a da janela do DevTools (que pode estar em foco ao
        // abrir o popup e cuja "aba" a extensão não alcança).
        const janela = await chrome.windows.getLastFocused({ populate: true, windowTypes: ['normal'] }).catch(() => null);
        const a = janela?.tabs?.find((t) => t.active) ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        setAba(a ?? null);
      }
      setCfg(c);
      const r = c.chave ? await acharApp(c.chave, c.porta) : ({ erro: 'sem-chave' } as const);
      if (!vivo) return;
      if ('erro' in r) {
        setTela('procurando');
        avisar(r.erro === 'sem-chave' ? ERROS['sem-chave'] : ERROS[r.erro], r.erro === 'sem-app' ? undefined : 'erro');
        timer = window.setTimeout(() => setTentativa((n) => n + 1), INTERVALO);
        return;
      }
      await chrome.storage.local.set({ porta: r.porta });
      setCfg({ ...c, porta: r.porta });
      avisar('');
      setTela('principal');
    })();
    return () => {
      vivo = false;
      window.clearTimeout(timer);
    };
  }, [tentativa]);

  return (
    <main>
      <h1>Astroflix</h1>
      {tela === 'procurando' && (
        <section>
          {/* App fechado: sem playlist. O clique já baixa tudo da página para
              Downloads/Astroflix; as playlists só aparecem com o app aberto. */}
          {aba && <MidiasDaPagina aba={aba} />}
          <AutoBaixar />
          <p className="aviso">
            Astroflix fechado: tudo vai para Downloads/{PASTA}. Abra o app para mandar a uma playlist.{' '}
            <button onClick={() => setTentativa((n) => n + 1)}>Conectar</button>
          </p>
        </section>
      )}
      {tela === 'principal' && cfg && aba && <Principal cfg={cfg} aba={aba} avisar={avisar} />}
      {(tela !== 'procurando' || msg.tipo === 'erro') && (
        <p className={`aviso ${msg.tipo ?? ''}`} role="status">
          {msg.texto}
        </p>
      )}
    </main>
  );
}

/**
 * O título da aula e os vídeos que esta aba pediu. Os desta página primeiro (num
 * site em JavaScript a aba guarda os das aulas anteriores também); dentro, a lista
 * do HLS/DASH antes de um .mp4 solto.
 */
function useAulaDaAba(aba: chrome.tabs.Tab, pronto = true) {
  const [titulo, setTitulo] = useState('');
  const [videos, setVideos] = useState<VideoVisto[]>([]);
  const [marcado, setMarcado] = useState('pagina');
  useEffect(() => {
    if (!pronto) return;
    void (async () => {
      setTitulo(await tituloDaAula(aba));
      const k = `aba:${aba.id}`;
      const todos = ((await chrome.storage.session.get(k))[k] as VideoVisto[] | undefined) ?? [];
      const peso = (v: VideoVisto) => (v.pagina === aba.url ? 0 : 2) + (/\.(m3u8|mpd)(\?|$)/i.test(v.url) ? 0 : 1);
      const ordenados = [...todos].sort((a, b) => peso(a) - peso(b) || b.quando - a.quando);
      setVideos(ordenados);
      setMarcado(ordenados.length ? '0' : 'pagina');
    })();
    // Só na abertura do popup: a aba não muda enquanto ele está aberto.
  }, [pronto]);
  return { titulo, setTitulo, videos, marcado, setMarcado };
}

function ListaDeVideos({ aba, videos, marcado, setMarcado, semPagina }: {
  aba: chrome.tabs.Tab;
  videos: VideoVisto[];
  marcado: string;
  setMarcado: (m: string) => void;
  semPagina?: boolean;
}) {
  return (
    <div className="videos">
      {videos.map((v, i) => (
        <label key={v.url} className="video">
          <input type="radio" name="video" checked={marcado === String(i)} onChange={() => setMarcado(String(i))} />
          {`${v.pagina === aba.url ? '' : '(outra página) '}${v.url}`}
        </label>
      ))}
      {semPagina ? (
        !videos.length && <p className="aviso">Nenhum vídeo visto ainda: dê play na aula e abra de novo.</p>
      ) : (
        <label className="video">
          <input type="radio" name="video" checked={marcado === 'pagina'} onChange={() => setMarcado('pagina')} />
          {videos.length ? 'Nenhum destes: mandar só a página' : 'Nenhum vídeo visto ainda: dê play e abra de novo, ou mande a página'}
        </label>
      )}
    </div>
  );
}

// ---------- Todas as mídias da página ----------

interface Tudo {
  ativo?: boolean;
  pasta?: string;
  total?: number;
  feitos?: number;
  recusados?: number;
  repetidos?: number;
  erro?: string;
  pagina?: string;
}

// O clique na extensão já baixa tudo o que a página mostra (background.js). O que
// já foi baixado nesta sessão não vai de novo, então reabrir o popup não duplica.
function MidiasDaPagina({ aba }: { aba: chrome.tabs.Tab }) {
  const k = `tudo:${aba.id}`;
  const [ligado, setLigado] = useState(true);
  const [tudo, setTudo] = useState<Tudo | null>(null);
  const web = /^https?:/.test(aba.url ?? '');

  const comecar = () => void chrome.runtime.sendMessage({ tipo: 'baixar-tudo', tabId: aba.id });

  useEffect(() => {
    if (!web) return;
    void (async () => {
      const { baixarTudoAoAbrir } = await chrome.storage.local.get('baixarTudoAoAbrir');
      const atual = (await chrome.storage.session.get(k))[k] as Tudo | undefined;
      setLigado(baixarTudoAoAbrir !== false);
      setTudo(atual ?? null);
      if (baixarTudoAoAbrir !== false && !atual?.ativo) comecar();
    })();
    const mudou = (m: Record<string, chrome.storage.StorageChange>) => m[k] && setTudo(m[k].newValue as Tudo);
    chrome.storage.session.onChanged.addListener(mudou);
    return () => chrome.storage.session.onChanged.removeListener(mudou);
  }, []);

  if (!web) return null;
  const t = tudo;
  const resumo = !t
    ? ''
    : t.erro
      ? `Não deu: ${t.erro}`
      : t.ativo
        ? `Baixando ${t.feitos ?? 0} de ${t.total ?? '…'} mídia(s)…`
        : `${t.feitos ?? 0} mídia(s) baixada(s) em Downloads/${t.pasta ?? PASTA}.` +
          (t.recusados ? ` ${t.recusados} recusada(s) (não eram mídia ou não responderam).` : '') +
          (t.repetidos ? ` ${t.repetidos} já baixada(s) antes.` : '');

  return (
    <div className="separado topo">
      <div className="linha">
        <button className="cheio" disabled={!!t?.ativo} onClick={comecar}>
          {t?.ativo ? 'Baixando…' : 'Baixar todas as mídias da página'}
        </button>
      </div>
      <p className={`aviso ${t?.erro ? 'erro' : t && !t.ativo ? 'ok' : ''}`} role="status">
        {resumo}
      </p>
      <label className="video modo">
        <input
          type="checkbox"
          checked={ligado}
          onChange={(e) => {
            setLigado(e.target.checked);
            void chrome.storage.local.set({ baixarTudoAoAbrir: e.target.checked });
          }}
        />
        Baixar tudo ao clicar na extensão
      </label>
    </div>
  );
}

// Com o app fechado, cada aula que toca já vai sozinha (background.js); aqui só se liga e desliga.
function AutoBaixar() {
  const [ligado, setLigado] = useState(true);
  useEffect(() => {
    void chrome.storage.local.get('baixarSozinho').then((r) => setLigado(r.baixarSozinho !== false));
  }, []);
  return (
    <label className="video modo">
      <input
        type="checkbox"
        checked={ligado}
        onChange={(e) => {
          setLigado(e.target.checked);
          void chrome.storage.local.set({ baixarSozinho: e.target.checked });
        }}
      />
      Baixar sozinho cada vídeo que tocar, enquanto o app está fechado
    </label>
  );
}

function Principal({ cfg, aba, avisar }: { cfg: Config; aba: chrome.tabs.Tab; avisar: Avisar }) {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [valor, setValor] = useState('');
  const [novaAberta, setNovaAberta] = useState(false);
  const [novaNome, setNovaNome] = useState('');
  const novaRef = useRef<HTMLInputElement>(null);
  const [conectado, setConectado] = useState(false);
  const { titulo, setTitulo, videos, marcado, setMarcado } = useAulaDaAba(aba, conectado);
  const [enviando, setEnviando] = useState(false);

  async function carregarPlaylists(escolher?: string) {
    const r = await playlistsComDestino(cfg, escolher ?? valor);
    setPlaylists(r.playlists);
    setValor(r.alvo ?? (r.playlists[0] ? `${r.playlists[0].id}|` : ''));
    if (!r.playlists.length) avisar('Nenhuma playlist ainda: crie uma com o +.');
  }

  useEffect(() => {
    void (async () => {
      try {
        await carregarPlaylists(cfg.ultimaPlaylist ?? '');
      } catch (e) {
        const m = (e as Error).message;
        return avisar(ERROS[m] ?? `Erro: ${m}`, 'erro');
      }
      setConectado(true);
    })();
    // Só na abertura do popup: cfg e aba não mudam enquanto ele está aberto.
  }, []);

  async function adicionar() {
    const { id: playlist, modulo } = separar(valor);
    if (!playlist) return avisar('Escolha ou crie uma playlist.', 'erro');
    const v = marcado === 'pagina' ? null : videos[Number(marcado)];
    setEnviando(true);
    try {
      const r = await api<{ repetido?: boolean; posicao: number }>(cfg, `/api/extensao/playlists/${playlist}/itens`, {
        method: 'POST',
        body: JSON.stringify({
          url: v?.url ?? aba.url,
          titulo: titulo.trim() || aba.title,
          pagina: aba.url,
          cabecalhos: v?.cabecalhos ?? [],
          modulo,
        }),
      });
      await chrome.storage.local.set({ ultimaPlaylist: valor });
      avisar(
        r.repetido ? `Essa aula já estava na playlist (nº ${r.posicao}); o endereço foi atualizado.` : `Adicionada como aula ${r.posicao}. O Astroflix está baixando.`,
        'ok',
      );
      await carregarPlaylists(valor);
    } catch (e) {
      const m = (e as Error).message;
      avisar(ERROS[m] ?? `Não deu: ${m}`, 'erro');
    } finally {
      setEnviando(false);
    }
  }

  async function criar(dentro: boolean) {
    const nome = novaNome.trim();
    if (!nome) return novaRef.current?.focus();
    const { id } = separar(valor);
    if (dentro && !id) return avisar('Escolha antes a playlist onde criar.', 'erro');
    try {
      let novo: string;
      if (dentro) {
        const r = await api<{ pasta: string }>(cfg, `/api/extensao/playlists/${id}/modulos`, { method: 'POST', body: JSON.stringify({ titulo: nome }) });
        novo = `${id}|${r.pasta}`;
      } else {
        const r = await api<{ id: string }>(cfg, '/api/extensao/playlists', { method: 'POST', body: JSON.stringify({ titulo: nome }) });
        novo = `${r.id}|`;
      }
      setNovaAberta(false);
      setNovaNome('');
      await carregarPlaylists(novo);
      avisar(dentro ? `"${nome}" criada dentro da playlist.` : `Playlist "${nome}" criada.`, 'ok');
    } catch (e) {
      avisar(`Não deu: ${(e as Error).message}`, 'erro');
    }
  }

  return (
    <section>
      {slugDaUdemy(aba.url) && <ImportarUdemy cfg={cfg} aba={aba} avisar={avisar} />}
      <label htmlFor="playlist">Playlist</label>
      <div className="linha">
        {/* Cada playlist e, embaixo dela, as sub-playlists (módulos). O valor é
            "id|subpasta" (subpasta vazia = a raiz da playlist). */}
        <select id="playlist" value={valor} onChange={(e) => setValor(e.target.value)}>
          {playlists.flatMap((p) => [
            <option key={`${p.id}|`} value={`${p.id}|`}>
              {p.titulo} ({p.itens})
            </option>,
            ...(p.modulos ?? []).map((m) => (
              <option key={`${p.id}|${m.pasta}`} value={`${p.id}|${m.pasta}`}>
                {`   ↳ ${m.nome} (${m.itens})`}
              </option>
            )),
          ])}
        </select>
        <button
          title="Nova playlist"
          onClick={() => {
            setNovaAberta((a) => !a);
            setTimeout(() => novaRef.current?.focus());
          }}
        >
          +
        </button>
      </div>
      {novaAberta && (
        <div style={{ marginTop: 6 }}>
          <input ref={novaRef} placeholder="Nome" value={novaNome} onChange={(e) => setNovaNome(e.target.value)} />
          <div className="linha" style={{ marginTop: 6 }}>
            <button className="cheio" onClick={() => void criar(false)}>
              Playlist nova
            </button>
            <button className="cheio" onClick={() => void criar(true)}>
              Dentro da escolhida
            </button>
          </div>
        </div>
      )}

      <label htmlFor="titulo">Título da aula</label>
      <input id="titulo" value={titulo} onChange={(e) => setTitulo(e.target.value)} />

      <label>Vídeo</label>
      <ListaDeVideos aba={aba} videos={videos} marcado={marcado} setMarcado={setMarcado} />

      <button className="principal" disabled={enviando} onClick={() => void adicionar()}>
        Adicionar
      </button>

      <ImportarVarias aba={aba} valor={valor} avisar={avisar} />
    </section>
  );
}

// ---------- Curso da Udemy ----------

// Na página de um curso da Udemy: lê o currículo aqui (com a sessão desta aba) e
// o app cria o curso, uma seção por módulo. Os downloads seguem no app; o
// background.js fica trazendo o endereço de cada aula enquanto este Chrome está aberto.
function ImportarUdemy({ cfg, aba, avisar }: { cfg: Config; aba: chrome.tabs.Tab; avisar: Avisar }) {
  const [indo, setIndo] = useState(false);
  const [feito, setFeito] = useState(false);

  async function importar() {
    const slug = slugDaUdemy(aba.url);
    if (!slug || !aba.id) return;
    setIndo(true);
    avisar('Lendo as aulas do curso…');
    try {
      const curso = await curriculoDaUdemy(aba.id, slug);
      if (curso.etapa) {
        return avisar(
          curso.status === 401 || curso.status === 403
            ? 'A Udemy recusou: entre na sua conta nesta aba e tente de novo.'
            : `A Udemy não respondeu ao ler o curso (${curso.status ?? curso.etapa}). Recarregue a página e tente de novo.`,
          'erro',
        );
      }
      const r = await api<{ id: string; aulas: number; drm: number; outros: number }>(cfg, '/api/extensao/udemy/curso', {
        method: 'POST',
        body: JSON.stringify({ link: aba.url, curso }),
      });
      const fora = [r.drm ? `${r.drm} com DRM` : '', r.outros ? `${r.outros} sem vídeo` : ''].filter(Boolean).join(', ');
      avisar(`${r.aulas} aula(s) importando no Astroflix${fora ? ` (${fora} ficaram de fora)` : ''}. Deixe o Chrome aberto: a extensão vai passando os vídeos ao app.`, 'ok');
      setFeito(true);
      void chrome.runtime.sendMessage({ tipo: 'udemy-agora' });
    } catch (e) {
      const m = (e as Error).message;
      avisar(
        m === 'drm' ? 'Todas as aulas deste curso têm DRM: a Udemy só deixa assistir no site ou no app dela.' : (ERROS[m] ?? `Não deu: ${m}`),
        'erro',
      );
    } finally {
      setIndo(false);
    }
  }

  return (
    <div style={{ marginBottom: 12 }}>
      <button className="principal" disabled={indo || feito} onClick={() => void importar()}>
        {indo ? 'Importando…' : feito ? 'Curso importado' : 'Importar o curso todo da Udemy'}
      </button>
      <p className="aviso">As seções viram módulos. Aulas com DRM ficam de fora.</p>
    </div>
  );
}

// ---------- Importar várias aulas (roda no background.js) ----------

const SELETOR_PADRAO = 'p.text-sm.font-family-body.text-body.font-semibold';
type Modo = 'seguir' | 'lista';

function ImportarVarias({ aba, valor, avisar }: { aba: chrome.tabs.Tab; valor: string; avisar: Avisar }) {
  const [aberto, setAberto] = useState(false);
  const [modo, setModo] = useState<Modo>('seguir');
  const [textoBotao, setTextoBotao] = useState('Próxima');
  const [seletor, setSeletor] = useState(SELETOR_PADRAO);
  const [contagem, setContagem] = useState<{ info: string; pode: boolean }>({ info: '', pode: true });
  const [lote, setLote] = useState<Lote | null>(null);

  useEffect(() => {
    void chrome.storage.local.get(['seletor', 'textoBotao', 'modoLote']).then((guardado) => {
      const s = guardado as { seletor?: string; textoBotao?: string; modoLote?: Modo };
      if (s.seletor) setSeletor(s.seletor);
      if (s.textoBotao) setTextoBotao(s.textoBotao);
      if (s.modoLote === 'lista') setModo('lista');
    });
    const ler = async () => {
      const l = (await chrome.storage.session.get('lote')).lote as Lote | undefined;
      setLote(l ?? null);
      if (l?.ativo) setAberto(true);
    };
    void ler();
    const mudou = (m: Record<string, chrome.storage.StorageChange>) => m.lote && void ler();
    chrome.storage.session.onChanged.addListener(mudou);
    return () => chrome.storage.session.onChanged.removeListener(mudou);
  }, []);

  // No modo lista, conta as aulas que o seletor acha na página (só com a seção
  // aberta: cada contagem roda um script na aba).
  async function contar(m: Modo, sel: string) {
    if (m === 'seguir') return setContagem({ info: '', pode: true });
    try {
      const t = await textosDoSeletor(aba.id!, sel.trim());
      if (!t) return setContagem({ info: 'Seletor inválido.', pode: false });
      setContagem({
        info: t.length
          ? `${t.length} aula(s): ${t.slice(0, 3).join(' · ')}${t.length > 3 ? ' …' : ''}. Cada uma é clicada e o vídeo que o player abrir vai para a playlist escolhida acima.`
          : 'Nenhuma aula com esse seletor nesta página (abra a lista de aulas).',
        pode: t.length > 0,
      });
    } catch {
      setContagem({ info: 'Não dá para ler esta página.', pode: false });
    }
  }

  async function trocarModo(m: Modo) {
    setModo(m);
    await chrome.storage.local.set({ modoLote: m });
    await contar(m, seletor);
  }

  async function ir() {
    const { id: playlist, modulo } = separar(valor);
    if (!playlist) return avisar('Escolha ou crie uma playlist.', 'erro');
    const botao = textoBotao.trim() || 'Próxima';
    await chrome.storage.local.set({ seletor: seletor.trim(), textoBotao: textoBotao.trim(), ultimaPlaylist: valor });
    if (modo === 'seguir') await chrome.runtime.sendMessage({ tipo: 'importar-seguindo', tabId: aba.id, textoBotao: botao, playlist, modulo });
    else await chrome.runtime.sendMessage({ tipo: 'importar-pagina', tabId: aba.id, seletor: seletor.trim(), playlist, modulo });
  }

  const info =
    modo === 'seguir'
      ? `Manda esta aula, clica em "${textoBotao.trim() || 'Próxima'}", espera o vídeo da próxima e repete até a última. Aula sem vídeo é pulada. Não mexa nesta aba enquanto importa.`
      : contagem.info;

  return (
    <details
      open={aberto}
      onToggle={(e) => {
        const a = e.currentTarget.open;
        setAberto(a);
        if (a) void contar(modo, seletor);
      }}
    >
      <summary>Importar várias aulas</summary>
      <label className="video modo">
        <input type="radio" name="modo" checked={modo === 'seguir'} onChange={() => void trocarModo('seguir')} /> Desta aula em diante, clicando no botão
      </label>
      {modo === 'seguir' && (
        <input
          spellCheck={false}
          aria-label="Texto do botão"
          value={textoBotao}
          onChange={(e) => setTextoBotao(e.target.value)}
          onBlur={() => void chrome.storage.local.set({ textoBotao: textoBotao.trim() })}
        />
      )}
      <label className="video modo">
        <input type="radio" name="modo" checked={modo === 'lista'} onChange={() => void trocarModo('lista')} /> Clicando em cada aula da lista
      </label>
      {modo === 'lista' && (
        <input
          spellCheck={false}
          aria-label="Seletor das aulas"
          value={seletor}
          onChange={(e) => setSeletor(e.target.value)}
          onBlur={() => {
            void chrome.storage.local.set({ seletor: seletor.trim() });
            void contar('lista', seletor);
          }}
        />
      )}
      <p className="aviso">{info}</p>
      <div className="linha">
        {lote?.ativo ? (
          <button onClick={() => void chrome.runtime.sendMessage({ tipo: 'parar-lote' })}>Parar</button>
        ) : (
          <button className="cheio" disabled={modo === 'lista' && !contagem.pode} onClick={() => void ir()}>
            Importar todas
          </button>
        )}
      </div>
      <p className="aviso" role="status">
        {estadoDoLote(lote)}
      </p>
    </details>
  );
}

function estadoDoLote(l: Lote | null): string {
  if (!l) return '';
  const falhas = l.falhas?.length ? ` Puladas: ${l.falhas.length} (${l.falhas.slice(-3).join('; ')}).` : '';
  const de = l.total == null ? '' : ` de ${l.total}`;
  if (l.ativo) return `Importando: ${l.feitos ?? 0}${de} mandada(s)… ${l.atual ?? ''}.${falhas}`;
  if (!l.terminou) return '';
  const fim = l.terminou === 'ok' ? 'Pronto' : l.terminou === 'parado' ? 'Parado' : `Parou: ${l.terminou}`;
  return `${fim}. ${l.feitos ?? 0}${de} mandada(s) ao Astroflix.${falhas}`;
}
