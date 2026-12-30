// Ler, baixar e juntar um vídeo HLS dentro de uma aba da extensão. Serve à aba do
// "Baixar direto" (um vídeo, entregue em Downloads/Astroflix) e à do .zip de todas
// as mídias da página (os vídeos HLS entram no .zip junto com o resto).
import { prepararAcesso, tipoDaMidia } from '../popup/baixar';

export interface Cabecalho {
  nome: string;
  valor: string;
}

interface Chave {
  metodo: string;
  uri?: string;
  iv?: string;
}

interface Faixa {
  inicio: number;
  fim: number;
}

interface Pedaco {
  url: string;
  seq: number;
  chave: Chave | null;
  faixa?: Faixa;
}

export interface Lista {
  mapa: Pedaco | null;
  pedacos: Pedaco[];
}

export type Pedir = (url: string, faixa?: Faixa) => Promise<Response>;

const SIMULTANEOS = 6;
const TENTATIVAS = 4;

export const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Os pedidos desta aba como os da página: Authorization junto e, por host, a regra de
 * Cookie/Referer/Origin presa a esta aba (os pedaços podem vir de outro host que a
 * lista: cada um ganha a dele antes do primeiro pedido). `soltar` tira as regras.
 */
export function criarPedidor(ctx: { pagina: string | null; cabecalhos: Cabecalho[]; tabId: number }): { pedir: Pedir; soltar: () => Promise<void> } {
  const auth = ctx.cabecalhos.find((h) => h.nome.toLowerCase() === 'authorization')?.valor ?? null;
  const regras = new Map<string, Promise<number | null>>();
  const acesso = (url: string) => {
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {}
    if (!host || ctx.tabId < 0) return Promise.resolve(null);
    if (!regras.has(host)) regras.set(host, prepararAcesso(url, ctx.pagina, ctx.cabecalhos, ctx.tabId));
    return regras.get(host)!;
  };
  const pedir: Pedir = async (url, faixa) => {
    let ultimo: unknown;
    await acesso(url);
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
  };
  const soltar = async () => {
    const ids = (await Promise.all(regras.values())).filter((x): x is number => x != null);
    if (ids.length) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids }).catch(() => {});
  };
  return { pedir, soltar };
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

async function decifrar(pedir: Pedir, dados: ArrayBuffer, p: Pedaco): Promise<ArrayBuffer> {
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

/** O andamento: quantos pedaços de quantos e os bytes até aqui. */
export type Andamento = (feitos: number, total: number, bytes: number) => void;

/** Baixa a lista inteira; cada pedaço vira um Blob na hora, que o Chrome pode guardar em disco. */
export async function baixarLista(pedir: Pedir, lista: Lista, andamento: Andamento = () => {}): Promise<Blob[]> {
  const partes: Blob[] = new Array(lista.pedacos.length);
  let feitos = 0;
  let bytes = 0;
  let proximo = 0;
  andamento(0, lista.pedacos.length, 0);
  const trabalhador = async () => {
    while (proximo < lista.pedacos.length) {
      const i = proximo++;
      const p = lista.pedacos[i];
      const dados = await decifrar(pedir, await (await pedir(p.url, p.faixa)).arrayBuffer(), p);
      // Cada pedaço tem de ser mídia de verdade: um servidor que devolve uma página
      // de erro, um script ou um executável no lugar do vídeo para tudo aqui.
      if (!tipoDaMidia(new Uint8Array(dados, 0, Math.min(dados.byteLength, 400)), !!lista.mapa)) throw new Error('nao-midia');
      partes[i] = new Blob([dados]);
      feitos++;
      bytes += dados.byteLength;
      andamento(feitos, lista.pedacos.length, bytes);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SIMULTANEOS, lista.pedacos.length) }, trabalhador));
  if (lista.mapa) {
    const m = lista.mapa;
    const init = await decifrar(pedir, await (await pedir(m.url, m.faixa)).arrayBuffer(), m);
    if (tipoDaMidia(new Uint8Array(init, 0, Math.min(init.byteLength, 400)), true) !== 'mp4') throw new Error('nao-midia');
    partes.unshift(new Blob([init]));
  }
  return partes;
}

export async function lerMidia(pedir: Pedir, url: string): Promise<Lista> {
  const texto = await (await pedir(url)).text();
  if (!texto.startsWith('#EXTM3U')) throw new Error('O endereço não devolveu uma lista HLS (a sessão pode ter vencido: recarregue a aula).');
  return lerLista(texto, url);
}

/**
 * Abre o endereço do .m3u8: se é uma lista mestra, fica a variante de maior
 * qualidade (e a lista do áudio, quando vem à parte).
 */
export async function abrirHls(pedir: Pedir, url: string): Promise<{ video: Lista; audio: string | null }> {
  const texto = await (await pedir(url)).text();
  if (!texto.startsWith('#EXTM3U')) throw new Error('o endereço não devolveu uma lista HLS (a sessão pode ter vencido)');
  if (!texto.includes('#EXT-X-STREAM-INF')) return { video: lerLista(texto, url), audio: null };
  const v = escolherVariante(texto, url);
  if (!v) throw new Error('A lista HLS não tem nenhum vídeo.');
  return { video: await lerMidia(pedir, v.video), audio: v.audio };
}

/** A extensão do áudio que veio à parte. */
export const extDoAudio = (la: Lista) => (la.mapa ? 'm4a' : /\.aac(\?|$)/i.test(la.pedacos[0]?.url ?? '') ? 'aac' : 'ts');
