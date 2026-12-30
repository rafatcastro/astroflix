// "Baixar direto": com o app fechado, o vídeo da aula vai para Downloads/Astroflix,
// para a pessoa organizar depois (importando a pasta no app). O chrome.downloads só
// grava dentro da pasta de downloads do Chrome, então o caminho é relativo a ela.
//
// Segurança: o nome e a extensão do arquivo são sempre dados aqui (nunca os do
// servidor), o começo do arquivo é conferido antes de baixar (tem de ser mídia de
// verdade) e o vigia de downloads cancela e apaga o que o Chrome (Safe Browsing)
// marcar como perigoso ou o que chegar com um tipo que não é vídeo nem áudio.
import type { VideoVisto } from './app';
import { semDownloads } from '../plataforma';

export const PASTA = 'Astroflix';

/** Um nome aceito em macOS, Windows e Linux (o Chrome recusa o resto). */
export function nomeLimpo(texto: string, max = 120): string {
  return texto
    .replace(/[\\/:*?"<>|~\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, max)
    .trim();
}

/** O caminho dentro da pasta de downloads do Chrome. `pasta`: já relativa a ela (padrão Astroflix). */
export function nomeDoArquivo(titulo: string, ext: string, pasta = PASTA): string {
  return `${pasta}/${nomeLimpo(titulo) || 'Aula'}.${ext}`;
}

export const ehHls = (url: string) => /\.m3u8(\?|$)/i.test(url);
const ehDash = (url: string) => /\.mpd(\?|$)/i.test(url);

/** O Authorization é o único cabeçalho útil que o Chrome deixa a extensão mandar; Cookie e Referer ele põe sozinho. */
export function autorizacao(v: VideoVisto): string | null {
  return v.cabecalhos.find((h) => h.nome.toLowerCase() === 'authorization')?.valor ?? null;
}

type Cabecalho = { nome: string; valor: string };
type Op = chrome.declarativeNetRequest.HeaderOperation;

const registravel = (host: string) => host.split('.').slice(-2).join('.');

/**
 * O Cookie para pedir `url` como a página pede: o que o player mandou (capturado
 * pelo webRequest) com os valores de agora do navegador por cima, mais os da
 * página se ela é do mesmo site (o cookie de sessão que um CDN do próprio site
 * confere). Cookie de outro site nunca vai junto.
 */
async function cookieDe(url: string, pagina: string | null, capturado?: string): Promise<string | null> {
  const todos = new Map<string, string>();
  for (const par of (capturado ?? '').split(/;\s*/)) {
    const i = par.indexOf('=');
    if (i > 0) todos.set(par.slice(0, i), par.slice(i + 1));
  }
  const doNavegador = async (u: string) => (await chrome.cookies.getAll({ url: u }).catch(() => [])) as chrome.cookies.Cookie[];
  for (const c of await doNavegador(url)) todos.set(c.name, c.value);
  try {
    if (pagina && registravel(new URL(pagina).hostname) === registravel(new URL(url).hostname))
      for (const c of await doNavegador(pagina)) if (!todos.has(c.name)) todos.set(c.name, c.value);
  } catch {
    /* endereço inválido: só os do próprio host */
  }
  return todos.size ? [...todos].map(([n, v]) => `${n}=${v}`).join('; ') : null;
}

function idDaRegra(chave: string): number {
  let h = 7;
  for (const c of chave) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (Math.abs(h) % 900_000_000) + 1_000_000;
}

/**
 * Faz os pedidos da extensão a este host irem como os da página: Cookie, Referer e
 * Origin dela. O fetch e o downloads.download não podem pôr esses cabeçalhos (o
 * navegador os proíbe), então uma regra de sessão do declarativeNetRequest os põe,
 * presa ao host do arquivo e só aos pedidos da extensão: `tabId` -1 são os do
 * background e do gerenciador de downloads; a aba do HLS passa o id dela. Devolve o
 * id da regra (null se não houve o que pôr).
 */
export async function prepararAcesso(url: string, pagina: string | null, cabecalhos: Cabecalho[] = [], tabId = -1): Promise<number | null> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  const valor = (n: string) => cabecalhos.find((h) => h.nome.toLowerCase() === n)?.valor;
  const referer = valor('referer') ?? pagina ?? undefined;
  let origem = valor('origin');
  try {
    origem ??= referer ? new URL(referer).origin : undefined;
  } catch {}
  const cookie = await cookieDe(url, pagina, valor('cookie'));
  const set = (
    [
      ['cookie', cookie],
      ['referer', referer],
      ['origin', origem],
    ] as const
  )
    .filter(([, v]) => v)
    .map(([header, value]) => ({ header, operation: 'set' as Op, value: value as string }));
  if (!set.length) return null;
  const id = idDaRegra(`${host}|${tabId}`);
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id],
      addRules: [
        {
          id,
          priority: 2,
          action: { type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType, requestHeaders: set },
          condition: { requestDomains: [host], tabIds: [tabId] },
        },
      ],
    });
    return id;
  } catch (e) {
    console.warn('[Astroflix] sem a regra de cabeçalhos:', (e as Error).message);
    return null;
  }
}

// As caixas com que um MP4 (ou um pedaço de fMP4) pode começar.
const CAIXAS_MP4 = new Set(['ftyp', 'styp', 'moof', 'sidx', 'emsg', 'prft', 'moov', 'mdat', 'free', 'skip', 'wide']);

/**
 * Pelos primeiros bytes, que mídia é (ou null, se não é mídia nenhuma). É o que
 * barra uma página de erro, um script ou um executável servido no lugar do vídeo.
 * `fmp4`: pedaço de uma lista com EXT-X-MAP, que não é TS nem ADTS.
 */
export function tipoDaMidia(b: Uint8Array, fmp4 = false): 'mp4' | 'ts' | 'webm' | 'aac' | null {
  if (b.length < 8) return null;
  const caixa = String.fromCharCode(b[4], b[5], b[6], b[7]);
  if (CAIXAS_MP4.has(caixa)) return 'mp4';
  if (fmp4) return null;
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return 'ts';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  // Áudio solto do HLS: ADTS, às vezes com uma etiqueta ID3 de tempo na frente.
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'aac';
  return null;
}

export type Grupo = 'video' | 'audio' | 'imagem';

/**
 * Qualquer arquivo de mídia, pelos primeiros bytes: a extensão sai daqui, nunca
 * do endereço nem do servidor. Fica de fora o que não é mídia (página, script,
 * executável, zip) e o SVG, que é texto e pode levar script.
 */
export function tipoDoArquivo(b: Uint8Array): { ext: string; grupo: Grupo } | null {
  if (b.length < 12) return null;
  const txt = (i: number, n: number) => String.fromCharCode(...b.slice(i, i + n));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', grupo: 'imagem' };
  if (b[0] === 0x89 && txt(1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a) return { ext: 'png', grupo: 'imagem' };
  if (txt(0, 4) === 'GIF8') return { ext: 'gif', grupo: 'imagem' };
  if (txt(0, 4) === 'RIFF') {
    const f = txt(8, 4);
    if (f === 'WEBP') return { ext: 'webp', grupo: 'imagem' };
    if (f === 'WAVE') return { ext: 'wav', grupo: 'audio' };
    if (f === 'AVI ') return { ext: 'avi', grupo: 'video' };
    return null;
  }
  if (txt(4, 4) === 'ftyp') {
    const marca = txt(8, 4);
    if (marca === 'avif' || marca === 'avis') return { ext: 'avif', grupo: 'imagem' };
    if (['heic', 'heix', 'hevc', 'mif1', 'msf1'].includes(marca)) return { ext: 'heic', grupo: 'imagem' };
    if (marca === 'M4A ' || marca === 'M4B ') return { ext: 'm4a', grupo: 'audio' };
    if (marca === 'qt  ') return { ext: 'mov', grupo: 'video' };
    return { ext: 'mp4', grupo: 'video' };
  }
  if (CAIXAS_MP4.has(txt(4, 4))) return { ext: 'mp4', grupo: 'video' };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: 'webm', grupo: 'video' };
  if (txt(0, 4) === 'OggS') return { ext: 'ogg', grupo: 'audio' };
  if (txt(0, 4) === 'fLaC') return { ext: 'flac', grupo: 'audio' };
  if (txt(0, 3) === 'ID3') return { ext: 'mp3', grupo: 'audio' };
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return (b[1] & 0x06) === 0 ? { ext: 'aac', grupo: 'audio' } : { ext: 'mp3', grupo: 'audio' };
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return { ext: 'ts', grupo: 'video' };
  return null;
}

// O Content-Type que denuncia que não é mídia, mesmo que os bytes enganem.
const TIPO_PROIBIDO = /html|javascript|ecmascript|json|xml|svg|x-ms|x-apple|x-sh|x-elf|zip|rar|7z|executable|x-dosexec|java-archive|pdf/i;

/**
 * Confere o endereço antes de baixar: lê o começo e diz o que é. null = não é
 * mídia (ou não respondeu), e nada é baixado.
 */
export async function conferir(url: string, auth: string | null = null): Promise<{ ext: string; grupo: Grupo } | null> {
  const c = await comecoDoArquivo(url, auth);
  return c ? tipoConferido(c.bytes, c.tipo) : null;
}

/** O que o arquivo é, pelos primeiros bytes e pelo Content-Type; null = não é mídia. */
export function tipoConferido(bytes: Uint8Array, contentType: string): { ext: string; grupo: Grupo } | null {
  if (TIPO_PROIBIDO.test(contentType)) return null;
  return tipoDoArquivo(bytes);
}

/** Os primeiros bytes do endereço, sem baixar o resto (o servidor pode ignorar o Range). */
async function comecoDoArquivo(url: string, auth: string | null): Promise<{ bytes: Uint8Array; tipo: string } | null> {
  try {
    const res = await fetch(url, {
      headers: { Range: 'bytes=0-1023', ...(auth ? { Authorization: auth } : {}) },
      cache: 'no-store',
      credentials: 'include',
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok || !res.body) return null;
    const leitor = res.body.getReader();
    const pedacos: Uint8Array[] = [];
    let total = 0;
    while (total < 400) {
      const { done, value } = await leitor.read();
      if (done) break;
      pedacos.push(value);
      total += value.length;
    }
    void leitor.cancel().catch(() => {});
    const bytes = new Uint8Array(total);
    let i = 0;
    for (const p of pedacos) bytes.set(p, (i += p.length) - p.length);
    return { bytes, tipo: res.headers.get('content-type') ?? '' };
  } catch {
    return null;
  }
}

/**
 * Abre a aba da extensão que baixa o HLS. `fim` termina quando ela acaba: true se
 * o arquivo foi entregue, false se deu erro ou a pessoa fechou a aba antes. A fila
 * dos vídeos da página espera por ele para não abrir uma aba por vídeo de uma vez.
 */
export async function abrirAbaDoHls(
  v: VideoVisto,
  titulo: string,
  pasta = PASTA,
  perguntar = false,
  // Safari: um arquivo só (não HLS), baixado pela aba porque lá não há chrome.downloads.
  direto?: { ext: string },
): Promise<{ fim: Promise<boolean>; existia?: boolean }> {
  if (!perguntar && (await jaExiste(titulo, pasta))) return { fim: Promise.resolve(true), existia: true };
  const id = crypto.randomUUID();
  const k = `baixar:${id}`;
  await chrome.storage.session.set({ [k]: { url: v.url, titulo, cabecalhos: v.cabecalhos, pagina: v.pagina, pasta, perguntar, direto } });
  const aba = await chrome.tabs.create({ url: chrome.runtime.getURL(`src/baixar/index.html?id=${id}`), active: false });
  const fim = new Promise<boolean>((resolver) => {
    const soltar = (ok: boolean) => {
      chrome.storage.onChanged.removeListener(mudou);
      chrome.tabs.onRemoved.removeListener(fechou);
      resolver(ok);
    };
    // A aba apaga o pedido ao terminar e marca `erro` nele ao falhar.
    const mudou = (mudancas: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'session' || !(k in mudancas)) return;
      const novo = mudancas[k].newValue as { erro?: string } | undefined;
      if (!novo) soltar(true);
      else if (novo.erro) soltar(false);
    };
    const fechou = (tabId: number) => {
      if (tabId === aba.id) soltar(false);
    };
    chrome.storage.onChanged.addListener(mudou);
    chrome.tabs.onRemoved.addListener(fechou);
  });
  return { fim };
}

/**
 * Começa o download e diz o que aconteceu. O .mp4 vai direto pelo gerenciador de
 * downloads do Chrome. O HLS (.m3u8) é uma lista de pedaços: quem baixa e junta é
 * uma aba da extensão (o popup fecha ao perder o foco), que no fim entrega o
 * arquivo ao mesmo gerenciador.
 */
export async function baixarDireto(v: VideoVisto, titulo: string, pasta = PASTA): Promise<string> {
  if (ehDash(v.url)) throw new Error('Este vídeo é DASH (.mpd), com áudio e vídeo separados: só o Astroflix consegue juntar. Abra o app para mandar a aula.');
  if (await jaExiste(titulo, pasta)) return `Já está em Downloads/${pasta}: não baixei de novo.`;
  if (ehHls(v.url)) {
    await abrirAbaDoHls(v, titulo, pasta);
    return `Baixando na maior qualidade numa aba do Astroflix ao lado. Vai para Downloads/${PASTA}.`;
  }
  await prepararAcesso(v.url, v.pagina, v.cabecalhos);
  // A extensão sai do que o arquivo é, não do endereço: um .mp4 que na verdade é
  // outra coisa não chega ao disco.
  const comeco = await comecoDoArquivo(v.url, autorizacao(v));
  let ext = (/\.(mp4|m4v|webm)(\?|$)/i.exec(v.url)?.[1] ?? 'mp4').toLowerCase();
  if (comeco) {
    const tipo = tipoDaMidia(comeco.bytes);
    if (!tipo || tipo === 'aac' || /html|javascript|json|xml|x-ms|x-apple|x-sh|zip|executable/i.test(comeco.tipo))
      throw new Error('Não baixei por segurança: o endereço não devolveu um vídeo.');
    ext = tipo === 'webm' ? 'webm' : tipo === 'ts' ? 'ts' : ext === 'm4v' ? 'm4v' : 'mp4';
  }
  if (semDownloads()) {
    await abrirAbaDoHls(v, titulo, pasta, false, { ext });
    return 'Baixando numa aba do Astroflix ao lado. Vai para a pasta de downloads do Safari.';
  }
  const auth = autorizacao(v);
  const pedir = (filename: string) =>
    chrome.downloads.download({
      url: v.url,
      filename,
      conflictAction: 'uniquify',
      saveAs: false,
      ...(auth ? { headers: [{ name: 'Authorization', value: auth }] } : {}),
    });
  // Um nome que o sistema recusa ainda assim baixa, com o nome genérico.
  await registrarDownload(await pedir(nomeDoArquivo(titulo, ext, pasta)).catch(() => pedir(nomeDoArquivo('Aula', ext, pasta))));
  return `Baixando para Downloads/${PASTA}. Acompanhe nos downloads do navegador.`;
}

const NOSSOS = 'nossosDownloads';

/**
 * Anota o download como desta extensão, para o vigia. O Chrome diz isso sozinho
 * (byExtensionId), o Firefox não.
 */
export async function registrarDownload(id: number | undefined): Promise<void> {
  if (id == null) return;
  const lista = ((await chrome.storage.session.get(NOSSOS))[NOSSOS] as number[] | undefined) ?? [];
  await chrome.storage.session.set({ [NOSSOS]: [...lista, id].slice(-2000) });
}

const MIME_OK = /^(video|audio)\/|^image\/(jpeg|png|gif|webp|avif|heic|heif)$|^application\/(octet-stream|mp4|vnd\.apple\.mpegurl|x-mpegurl)$|^binary\//i;
const DANGER_OK = new Set(['safe', 'accepted']);

/**
 * Vigia os downloads desta extensão (registrado no background.js, que acorda a cada
 * mudança): o que o Safe Browsing do Chrome acusar, ou o que o servidor mandar
 * com um tipo que não é mídia, é cancelado e apagado do disco.
 */
export function vigiarDownloads() {
  // Safari: sem API de downloads, nada a vigiar (a aba confere os bytes antes de entregar).
  if (semDownloads()) return;
  chrome.downloads.onChanged.addListener(async (d) => {
    if (!d.danger && !d.mime && !d.state && !d.filename) return;
    const [item] = await chrome.downloads.search({ id: d.id });
    if (!item) return;
    const nossos = ((await chrome.storage.session.get(NOSSOS))[NOSSOS] as number[] | undefined) ?? [];
    if (item.byExtensionId !== chrome.runtime.id && !nossos.includes(item.id)) return;
    const perigoso = item.danger && !DANGER_OK.has(item.danger);
    const naoMidia = item.mime && !item.url.startsWith('blob:') && !MIME_OK.test(item.mime);
    if (!perigoso && !naoMidia) return;
    if (item.state === 'in_progress') await chrome.downloads.cancel(item.id).catch(() => {});
    if (item.exists && item.state === 'complete') await chrome.downloads.removeFile(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id }).catch(() => {});
    console.warn('[Astroflix] download recusado:', perigoso ? `Chrome acusou ${item.danger}` : `tipo ${item.mime}`, item.url);
  });
}

/**
 * Baixa um arquivo já conferido. A extensão é a do conteúdo; o nome, o da página.
 * Devolve false se o Chrome recusou (ou a pessoa cancelou o "Salvar como") e
 * 'existia' se o arquivo já estava lá. `perguntar`: abre o "Salvar como" com o nome
 * sugerido, e a pessoa escolhe a pasta (o botão sobre a mídia).
 */
export async function baixarConferido(
  url: string,
  nome: string,
  ext: string,
  pasta: string,
  auth: string | null = null,
  perguntar = false,
  // De onde veio (a página e os cabeçalhos do player): só o Safari usa, para a aba que baixa.
  origem: { pagina: string | null; cabecalhos: Cabecalho[] } = { pagina: null, cabecalhos: [] },
): Promise<boolean | 'existia'> {
  if (semDownloads()) {
    if (!perguntar && (await jaExiste(nome, pasta))) return 'existia';
    const cabecalhos = auth && !origem.cabecalhos.some((h) => h.nome.toLowerCase() === 'authorization') ? [...origem.cabecalhos, { nome: 'Authorization', valor: auth }] : origem.cabecalhos;
    const { fim } = await abrirAbaDoHls({ url, pagina: origem.pagina, cabecalhos, quando: Date.now() }, nome, pasta, perguntar, { ext });
    return fim;
  }
  const pedir = (filename: string) =>
    chrome.downloads.download({
      url,
      filename,
      conflictAction: 'uniquify',
      saveAs: perguntar,
      ...(auth ? { headers: [{ name: 'Authorization', value: auth }] } : {}),
    });
  if (perguntar)
    // Sem segunda tentativa: cancelar o "Salvar como" também rejeita, e não pode reabrir.
    return pedir(`${nomeLimpo(nome) || 'Arquivo'}.${ext}`)
      .then(async (id) => (await registrarDownload(id), true))
      .catch(() => false);
  if (await jaExiste(nome, pasta)) return 'existia';
  return pedir(nomeDoArquivo(nome, ext, pasta))
    .catch(() => pedir(nomeDoArquivo('Arquivo', ext, pasta)))
    .then(async (id) => (await registrarDownload(id), true))
    .catch(() => false);
}

// ---------- yt-dlp pelo host do app (native messaging) ----------

// O vídeo vai pelo yt-dlp do computador, aberto pelo navegador através do host que
// o app registra (server/src/host-nativo.ts), mesmo com o Astroflix fechado: há
// site que só entrega o vídeo com o Referer e os cookies da página, e o yt-dlp
// ainda junta o melhor vídeo com o melhor áudio. Sem o host (app antigo, Windows
// sem o registro) ou sem o yt-dlp, fica o download do próprio navegador.

const HOST = 'com.astroflix.baixar';
let hostVisto: { ok: boolean; quando: number } | null = null;

/** O host responde e tem o yt-dlp? (a resposta vale por 1 minuto) */
export async function temYtDlpNoHost(): Promise<boolean> {
  if (hostVisto && Date.now() - hostVisto.quando < 60_000) return hostVisto.ok;
  const ok = await new Promise<boolean>((fim) => {
    let porta: chrome.runtime.Port;
    try {
      porta = chrome.runtime.connectNative(HOST);
    } catch {
      return fim(false);
    }
    const t = setTimeout(() => {
      porta.disconnect();
      fim(false);
    }, 20_000);
    porta.onMessage.addListener((m: { tipo?: string; ytdlp?: string | null }) => {
      if (m?.tipo !== 'pong') return;
      clearTimeout(t);
      porta.disconnect();
      fim(!!m.ytdlp);
    });
    porta.onDisconnect.addListener(() => {
      clearTimeout(t);
      fim(false);
    });
    porta.postMessage({ tipo: 'ping' });
  });
  hostVisto = { ok, quando: Date.now() };
  return ok;
}

/** Os cookies do arquivo e, se a página é do mesmo site, os dela; nunca os de outro site. */
async function cookiesPara(url: string, pagina: string | null): Promise<chrome.cookies.Cookie[]> {
  const pegar = async (u: string) => (await chrome.cookies.getAll({ url: u }).catch(() => [])) as chrome.cookies.Cookie[];
  const todos = new Map<string, chrome.cookies.Cookie>();
  for (const c of await pegar(url)) todos.set(`${c.domain}|${c.path}|${c.name}`, c);
  try {
    if (pagina && registravel(new URL(pagina).hostname) === registravel(new URL(url).hostname))
      for (const c of await pegar(pagina)) todos.set(`${c.domain}|${c.path}|${c.name}`, c);
  } catch {
    /* endereço inválido: só os do arquivo */
  }
  return [...todos.values()];
}

/**
 * Já há um arquivo pronto com este nome (qualquer extensão) em Downloads/<pasta>?
 * Antes, o download de novo virava "Nome (1)", "Nome (2)"… e a mesma mídia era
 * baixada sem fim. Olha o histórico de downloads do navegador (o que ainda está no
 * disco ou baixando) e, pelo host do app, a própria pasta, onde também está o que o
 * yt-dlp gravou.
 */
export async function jaExiste(titulo: string, pasta = PASTA): Promise<boolean> {
  const nome = nomeLimpo(titulo) || 'Aula';
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const caminho = `${pasta}/${nome}`.split('/').map(esc).join('[\\\\/]');
  // Safari: sem histórico de downloads para olhar.
  const achados = semDownloads()
    ? []
    : await chrome.downloads
        .search({ filenameRegex: `[\\\\/]${caminho}\\.[A-Za-z0-9]{2,5}$`, exists: true })
        .catch(() => [] as chrome.downloads.DownloadItem[]);
  if (achados.some((d) => d.state !== 'interrupted')) return true;
  return existeNoHost(nome, pasta === PASTA ? '' : pasta.slice(PASTA.length + 1));
}

/** Pergunta ao host do app se o arquivo está na pasta. Sem host (ou host antigo): false. */
function existeNoHost(nome: string, pasta: string): Promise<boolean> {
  return new Promise((fim) => {
    let porta: chrome.runtime.Port;
    try {
      porta = chrome.runtime.connectNative(HOST);
    } catch {
      return fim(false);
    }
    const t = setTimeout(() => {
      porta.disconnect();
      fim(false);
    }, 10_000);
    porta.onMessage.addListener((m: { tipo?: string; arquivo?: string | null }) => {
      clearTimeout(t);
      porta.disconnect();
      fim(m?.tipo === 'existe' && !!m.arquivo);
    });
    porta.onDisconnect.addListener(() => {
      clearTimeout(t);
      fim(false);
    });
    porta.postMessage({ tipo: 'existe', nome, pasta });
  });
}

export interface ResultadoYtDlp {
  ok: boolean;
  existia?: boolean;
  arquivo?: string;
  erro?: string;
}

/**
 * Baixa pelo yt-dlp para Downloads/Astroflix[/<pasta>]/<nome>.<ext>, com o Referer,
 * o User-Agent e os cookies da página. Termina quando o arquivo está pronto.
 */
export async function baixarComYtDlp(
  v: { url: string; pagina: string | null; cabecalhos?: Cabecalho[] },
  nome: string,
  pasta = '',
  aoProgresso?: (pct: number) => void,
): Promise<ResultadoYtDlp> {
  const valor = (n: string) => v.cabecalhos?.find((h) => h.nome.toLowerCase() === n)?.valor;
  const pedido = {
    tipo: 'baixar',
    url: v.url,
    nome,
    pasta,
    referer: valor('referer') ?? v.pagina ?? undefined,
    origin: valor('origin'),
    userAgent: valor('user-agent') ?? navigator.userAgent,
    authorization: valor('authorization'),
    cookies: (await cookiesPara(v.url, v.pagina)).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      hostOnly: c.hostOnly,
      expirationDate: c.expirationDate,
    })),
  };
  return new Promise((fim) => {
    let porta: chrome.runtime.Port;
    try {
      porta = chrome.runtime.connectNative(HOST);
    } catch (e) {
      return fim({ ok: false, erro: (e as Error).message });
    }
    let acabou = false;
    porta.onMessage.addListener((m: { tipo?: string; pct?: number; ok?: boolean; existia?: boolean; arquivo?: string; erro?: string }) => {
      if (m?.tipo === 'progresso' && typeof m.pct === 'number') aoProgresso?.(m.pct);
      if (m?.tipo === 'fim') {
        acabou = true;
        porta.disconnect();
        fim({ ok: !!m.ok, existia: !!m.existia, arquivo: m.arquivo, erro: m.erro });
      }
    });
    porta.onDisconnect.addListener(() => {
      if (!acabou) fim({ ok: false, erro: chrome.runtime.lastError?.message ?? 'o host fechou' });
    });
    porta.postMessage(pedido);
  });
}
