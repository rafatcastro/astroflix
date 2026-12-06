// A aba que baixa um vídeo HLS sem o Astroflix aberto. O .m3u8 é só a lista dos
// pedaços: aqui ela é lida (a variante de maior qualidade), cada pedaço é baixado
// (e decifrado, no AES-128) e tudo é juntado num arquivo só, entregue ao
// gerenciador de downloads do Chrome em Downloads/Astroflix. Fica numa aba, e não
// no popup, porque o popup fecha ao perder o foco.
import { nomeDoArquivo, registrarDownload, tipoDaMidia } from '../popup/baixar';
import './baixar.css';

interface Pedido {
  url: string;
  titulo: string;
  cabecalhos: { nome: string; valor: string }[];
  pagina: string | null;
  pasta?: string;
}

interface Chave {
  metodo: string;
  uri?: string;
  iv?: string;
}

interface Pedaco {
  url: string;
  seq: number;
  chave: Chave | null;
  faixa?: { inicio: number; fim: number };
}

interface Lista {
  mapa: Pedaco | null;
  pedacos: Pedaco[];
}

const SIMULTANEOS = 6;
const TENTATIVAS = 4;

const $ = (id: string) => document.getElementById(id)!;
const estado = (t: string) => ($('estado').textContent = t);
const mb = (n: number) => `${(n / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

let auth: string | null = null;

async function pedir(url: string, faixa?: Pedaco['faixa']): Promise<Response> {
  let ultimo: unknown;
  for (let i = 0; i < TENTATIVAS; i++) {
    try {
      const h: Record<string, string> = {};
      if (auth) h.Authorization = auth;
      if (faixa) h.Range = `bytes=${faixa.inicio}-${faixa.fim}`;
      const res = await fetch(url, { headers: h, credentials: 'include' });
      if (res.ok) return res;
      // 4xx (fora o 429) não melhora tentando de novo: o endereço venceu ou é recusado.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) throw Object.assign(new Error(`HTTP ${res.status}`), { final: true });
      ultimo = new Error(`HTTP ${res.status}`);
    } catch (e) {
      if ((e as { final?: boolean }).final) throw e;
      ultimo = e;
    }
    await dormir(1000 * 2 ** i);
  }
  throw ultimo;
}

/** Os atributos de uma tag (`BANDWIDTH=…,URI="…"`). */
function atributos(linha: string): Record<string, string> {
  const r: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  for (let m; (m = re.exec(linha)); ) r[m[1]] = m[2].replace(/^"|"$/g, '');
  return r;
}

const linhas = (texto: string) => texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/**
 * Numa lista mestra, a variante de maior qualidade e, se o áudio vem à parte, a
 * lista dele. Vale primeiro a resolução e só depois a banda: um 720p com banda
 * alta (codec pior) não ganha de um 1080p; no empate de resolução, a banda maior
 * costuma ser a que traz o áudio melhor.
 */
function escolherVariante(texto: string, base: string): { video: string; audio: string | null } | null {
  const ls = linhas(texto);
  let melhor: { url: string; area: number; banda: number; audio?: string } | null = null;
  ls.forEach((l, i) => {
    if (!l.startsWith('#EXT-X-STREAM-INF')) return;
    const a = atributos(l.slice(l.indexOf(':') + 1));
    const uri = ls.slice(i + 1).find((x) => !x.startsWith('#'));
    const banda = Number(a.BANDWIDTH ?? a['AVERAGE-BANDWIDTH'] ?? 0);
    const [lar, alt] = (a.RESOLUTION ?? '0x0').split('x').map(Number);
    const area = (lar || 0) * (alt || 0);
    const m = melhor as { area: number; banda: number } | null;
    if (uri && (!m || area > m.area || (area === m.area && banda > m.banda))) melhor = { url: new URL(uri, base).href, area, banda, audio: a.AUDIO };
  });
  if (!melhor) return null;
  const { url, audio: grupo } = melhor as { url: string; audio?: string };
  let audio: string | null = null;
  if (grupo) {
    const faixas = ls
      .filter((l) => l.startsWith('#EXT-X-MEDIA'))
      .map((l) => atributos(l.slice(l.indexOf(':') + 1)))
      .filter((a) => a.TYPE === 'AUDIO' && a['GROUP-ID'] === grupo && a.URI);
    // Mais canais primeiro (5.1 antes do estéreo); no empate, a padrão do site (o idioma original).
    const canais = (a: Record<string, string>) => parseInt(a.CHANNELS ?? '2', 10) || 2;
    const f = [...faixas].sort((x, y) => canais(y) - canais(x) || Number(y.DEFAULT === 'YES') - Number(x.DEFAULT === 'YES'))[0];
    if (f) audio = new URL(f.URI, base).href;
  }
  return { video: url, audio };
}

function lerLista(texto: string, base: string): Lista {
  const pedacos: Pedaco[] = [];
  let mapa: Pedaco | null = null;
  let chave: Chave | null = null;
  let seq = 0;
  let faixa: { tam: number; inicio?: number } | null = null;
  const fimPorArquivo = new Map<string, number>();
  const comFaixa = (url: string, f: { tam: number; inicio?: number } | null) => {
    if (!f) return undefined;
    const inicio = f.inicio ?? fimPorArquivo.get(url) ?? 0;
    fimPorArquivo.set(url, inicio + f.tam);
    return { inicio, fim: inicio + f.tam - 1 };
  };
  const tamEInicio = (v: string) => {
    const [tam, inicio] = v.split('@');
    return { tam: Number(tam), inicio: inicio == null ? undefined : Number(inicio) };
  };
  for (const l of linhas(texto)) {
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = Number(l.split(':')[1]) || 0;
    else if (l.startsWith('#EXT-X-KEY:')) {
      const a = atributos(l.slice(11));
      chave = a.METHOD === 'NONE' ? null : { metodo: a.METHOD, uri: a.URI && new URL(a.URI, base).href, iv: a.IV };
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = atributos(l.slice(11));
      const url = new URL(a.URI, base).href;
      mapa = { url, seq: -1, chave, faixa: comFaixa(url, a.BYTERANGE ? tamEInicio(a.BYTERANGE) : null) };
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) faixa = tamEInicio(l.slice(17));
    else if (!l.startsWith('#')) {
      const url = new URL(l, base).href;
      pedacos.push({ url, seq: seq++, chave, faixa: comFaixa(url, faixa) });
      faixa = null;
    }
  }
  return { mapa, pedacos };
}

const chaves = new Map<string, Promise<CryptoKey>>();

async function decifrar(dados: ArrayBuffer, p: Pedaco): Promise<ArrayBuffer> {
  if (!p.chave) return dados;
  // SAMPLE-AES e afins são DRM: não há como abrir aqui.
  if (p.chave.metodo !== 'AES-128' || !p.chave.uri) throw new Error('drm');
  const uri = p.chave.uri;
  if (!chaves.has(uri))
    chaves.set(
      uri,
      pedir(uri).then(async (r) => crypto.subtle.importKey('raw', await r.arrayBuffer(), 'AES-CBC', false, ['decrypt'])),
    );
  const k = await chaves.get(uri)!;
  const iv = new Uint8Array(16);
  if (p.chave.iv) {
    const hex = p.chave.iv.replace(/^0x/i, '').padStart(32, '0');
    for (let i = 0; i < 16; i++) iv[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  } else new DataView(iv.buffer).setUint32(12, p.seq);
  return crypto.subtle.decrypt({ name: 'AES-CBC', iv }, k, dados);
}

/** Baixa a lista inteira; cada pedaço vira um Blob na hora, que o Chrome pode guardar em disco. */
async function baixarLista(lista: Lista, rotulo: string): Promise<Blob[]> {
  const partes: Blob[] = new Array(lista.pedacos.length);
  let feitos = 0;
  let bytes = 0;
  let proximo = 0;
  const mostrar = () => {
    estado(`${rotulo}: ${feitos} de ${lista.pedacos.length} pedaços (${mb(bytes)})`);
    ($('feito') as HTMLElement).style.width = `${(feitos / lista.pedacos.length) * 100}%`;
  };
  mostrar();
  const trabalhador = async () => {
    while (proximo < lista.pedacos.length) {
      const i = proximo++;
      const p = lista.pedacos[i];
      const dados = await decifrar(await (await pedir(p.url, p.faixa)).arrayBuffer(), p);
      // Cada pedaço tem de ser mídia de verdade: um servidor que devolve uma página
      // de erro, um script ou um executável no lugar do vídeo para tudo aqui.
      if (!tipoDaMidia(new Uint8Array(dados, 0, Math.min(dados.byteLength, 400)), !!lista.mapa)) throw new Error('nao-midia');
      partes[i] = new Blob([dados]);
      feitos++;
      bytes += dados.byteLength;
      mostrar();
    }
  };
  await Promise.all(Array.from({ length: Math.min(SIMULTANEOS, lista.pedacos.length) }, trabalhador));
  if (lista.mapa) {
    const m = lista.mapa;
    const init = await decifrar(await (await pedir(m.url, m.faixa)).arrayBuffer(), m);
    if (tipoDaMidia(new Uint8Array(init, 0, Math.min(init.byteLength, 400)), true) !== 'mp4') throw new Error('nao-midia');
    partes.unshift(new Blob([init]));
  }
  return partes;
}

async function lerMidia(url: string): Promise<Lista> {
  const texto = await (await pedir(url)).text();
  if (!texto.startsWith('#EXTM3U')) throw new Error('O endereço não devolveu uma lista HLS (a sessão pode ter vencido: recarregue a aula).');
  return lerLista(texto, url);
}

async function entregar(partes: Blob[], tipo: string, nome: string): Promise<void> {
  const url = URL.createObjectURL(new Blob(partes, { type: tipo }));
  const id = await chrome.downloads
    .download({ url, filename: nome, conflictAction: 'uniquify', saveAs: false })
    .catch(() => chrome.downloads.download({ url, filename: nome.replace(/[^/]+(\.\w+)$/, 'Aula$1'), conflictAction: 'uniquify', saveAs: false }));
  await registrarDownload(id);
  // O Blob só pode ser solto quando o navegador terminou de gravar.
  await new Promise<void>((pronto, falhou) => {
    const ouvir = (d: chrome.downloads.DownloadDelta) => {
      if (d.id !== id || !d.state) return;
      if (d.state.current === 'complete') pronto();
      else if (d.state.current === 'interrupted') falhou(new Error('O Chrome não conseguiu gravar o arquivo.'));
      else return;
      chrome.downloads.onChanged.removeListener(ouvir);
    };
    chrome.downloads.onChanged.addListener(ouvir);
  });
  URL.revokeObjectURL(url);
}

/**
 * A página do curso costuma exigir o Referer e o Origin dela; o fetch não deixa
 * pôr esses cabeçalhos, então uma regra de sessão os põe nos pedidos desta aba.
 */
async function cabecalhosDaPagina(pedido: Pedido): Promise<() => Promise<void>> {
  const aba = await chrome.tabs.getCurrent();
  if (!aba?.id) return async () => {};
  const valor = (n: string) => pedido.cabecalhos.find((h) => h.nome.toLowerCase() === n)?.valor;
  const referer = valor('referer') ?? pedido.pagina ?? undefined;
  const origem = valor('origin') ?? (referer ? new URL(referer).origin : undefined);
  const set = [
    ...(referer ? [{ header: 'referer', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: referer }] : []),
    ...(origem ? [{ header: 'origin', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: origem }] : []),
  ];
  if (!set.length) return async () => {};
  const id = aba.id;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id],
      addRules: [
        {
          id,
          priority: 1,
          action: { type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType, requestHeaders: set },
          condition: { tabIds: [id], resourceTypes: ['xmlhttprequest' as chrome.declarativeNetRequest.ResourceType] },
        },
      ],
    });
  } catch {
    /* sem a regra, tenta assim mesmo */
  }
  return () => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] }).catch(() => {});
}

async function principal() {
  const id = new URLSearchParams(location.search).get('id');
  const k = `baixar:${id}`;
  const pedido = (await chrome.storage.session.get(k))[k] as Pedido | undefined;
  if (!pedido) return estado('Este download não existe mais. Abra a aula e peça de novo pelo ícone do Astroflix.');
  $('titulo').textContent = pedido.titulo;
  document.title = `Baixando ${pedido.titulo} · Astroflix`;
  auth = pedido.cabecalhos.find((h) => h.nome.toLowerCase() === 'authorization')?.valor ?? null;
  const soltar = await cabecalhosDaPagina(pedido);
  const sair = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener('beforeunload', sair);
  try {
    let url = pedido.url;
    let audio: string | null = null;
    const texto = await (await pedir(url)).text();
    if (!texto.startsWith('#EXTM3U')) throw new Error('o endereço não devolveu uma lista HLS (a sessão pode ter vencido)');
    if (texto.includes('#EXT-X-STREAM-INF')) {
      const v = escolherVariante(texto, url);
      if (!v) throw new Error('A lista HLS não tem nenhum vídeo.');
      url = v.video;
      audio = v.audio;
    }
    const lista = texto.includes('#EXT-X-STREAM-INF') ? await lerMidia(url) : lerLista(texto, url);
    if (!lista.pedacos.length) throw new Error('A lista HLS veio vazia.');
    const partes = await baixarLista(lista, audio ? 'Vídeo' : 'Baixando');
    estado('Gravando o arquivo…');
    await entregar(partes, lista.mapa ? 'video/mp4' : 'video/mp2t', nomeDoArquivo(pedido.titulo, lista.mapa ? 'mp4' : 'ts', pedido.pasta));
    if (audio) {
      // O áudio que vem à parte fica num arquivo ao lado: juntar exige o ffmpeg.
      const la = await lerMidia(audio);
      const pa = await baixarLista(la, 'Áudio');
      const ext = la.mapa ? 'm4a' : /\.aac(\?|$)/i.test(la.pedacos[0]?.url ?? '') ? 'aac' : 'ts';
      estado('Gravando o áudio…');
      await entregar(pa, la.mapa ? 'audio/mp4' : 'audio/aac', nomeDoArquivo(`${pedido.titulo} (áudio)`, ext, pedido.pasta));
    }
    window.removeEventListener('beforeunload', sair);
    await chrome.storage.session.remove(k);
    estado(audio ? 'Pronto: o vídeo e o áudio (que este site manda separados) estão em Downloads/Astroflix.' : 'Pronto: está em Downloads/Astroflix.');
    $('nota').textContent = 'Esta aba fecha sozinha.';
    setTimeout(() => window.close(), 3000);
  } catch (e) {
    window.removeEventListener('beforeunload', sair);
    const m = (e as Error).message;
    estado(
      m === 'drm'
        ? 'Este vídeo tem DRM: o site só deixa assistir no player dele.'
        : m === 'nao-midia'
        ? 'Parado por segurança: o servidor mandou algo que não é vídeo nem áudio. Nada foi gravado.'
        : `Não deu para baixar: ${m}. Se a aula ficou muito tempo aberta, recarregue-a, dê play e peça de novo.`,
    );
    $('estado').classList.add('erro');
    $('nota').textContent = '';
  } finally {
    await soltar();
  }
}

void principal();
