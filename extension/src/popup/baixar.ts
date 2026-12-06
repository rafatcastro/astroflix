// "Baixar direto": com o app fechado, o vídeo da aula vai para Downloads/Astroflix,
// para a pessoa organizar depois (importando a pasta no app). O chrome.downloads só
// grava dentro da pasta de downloads do Chrome, então o caminho é relativo a ela.
//
// Segurança: o nome e a extensão do arquivo são sempre dados aqui (nunca os do
// servidor), o começo do arquivo é conferido antes de baixar (tem de ser mídia de
// verdade) e o vigia de downloads cancela e apaga o que o Chrome (Safe Browsing)
// marcar como perigoso ou o que chegar com um tipo que não é vídeo nem áudio.
import type { VideoVisto } from './app';

export const PASTA = 'Astroflix';

/** Nome de arquivo aceito em macOS, Windows e Linux (o Chrome recusa o resto). */
export function nomeDoArquivo(titulo: string, ext: string): string {
  const limpo = titulo
    .replace(/[\\/:*?"<>|~\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    .trim();
  return `${PASTA}/${limpo || 'Aula'}.${ext}`;
}

export const ehHls = (url: string) => /\.m3u8(\?|$)/i.test(url);
const ehDash = (url: string) => /\.mpd(\?|$)/i.test(url);

/** O Authorization é o único cabeçalho útil que o Chrome deixa a extensão mandar; Cookie e Referer ele põe sozinho. */
export function autorizacao(v: VideoVisto): string | null {
  return v.cabecalhos.find((h) => h.nome.toLowerCase() === 'authorization')?.valor ?? null;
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

/** Os primeiros bytes do endereço, sem baixar o resto (o servidor pode ignorar o Range). */
async function comecoDoArquivo(v: VideoVisto): Promise<{ bytes: Uint8Array; tipo: string } | null> {
  try {
    const auth = autorizacao(v);
    const res = await fetch(v.url, {
      headers: { Range: 'bytes=0-1023', ...(auth ? { Authorization: auth } : {}) },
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
 * Começa o download e diz o que aconteceu. O .mp4 vai direto pelo gerenciador de
 * downloads do Chrome. O HLS (.m3u8) é uma lista de pedaços: quem baixa e junta é
 * uma aba da extensão (o popup fecha ao perder o foco), que no fim entrega o
 * arquivo ao mesmo gerenciador.
 */
export async function baixarDireto(v: VideoVisto, titulo: string): Promise<string> {
  if (ehDash(v.url)) throw new Error('Este vídeo é DASH (.mpd), com áudio e vídeo separados: só o Astroflix consegue juntar. Abra o app para mandar a aula.');
  if (ehHls(v.url)) {
    const id = crypto.randomUUID();
    await chrome.storage.session.set({ [`baixar:${id}`]: { url: v.url, titulo, cabecalhos: v.cabecalhos, pagina: v.pagina } });
    await chrome.tabs.create({ url: chrome.runtime.getURL(`src/baixar/index.html?id=${id}`), active: false });
    return `Baixando na maior qualidade numa aba do Astroflix ao lado. Vai para Downloads/${PASTA}.`;
  }
  // A extensão sai do que o arquivo é, não do endereço: um .mp4 que na verdade é
  // outra coisa não chega ao disco.
  const comeco = await comecoDoArquivo(v);
  let ext = (/\.(mp4|m4v|webm)(\?|$)/i.exec(v.url)?.[1] ?? 'mp4').toLowerCase();
  if (comeco) {
    const tipo = tipoDaMidia(comeco.bytes);
    if (!tipo || tipo === 'aac' || /html|javascript|json|xml|x-ms|x-apple|x-sh|zip|executable/i.test(comeco.tipo))
      throw new Error('Não baixei por segurança: o endereço não devolveu um vídeo.');
    ext = tipo === 'webm' ? 'webm' : tipo === 'ts' ? 'ts' : ext === 'm4v' ? 'm4v' : 'mp4';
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
  await pedir(nomeDoArquivo(titulo, ext)).catch(() => pedir(nomeDoArquivo('Aula', ext)));
  return `Baixando para Downloads/${PASTA}. Acompanhe nos downloads do Chrome.`;
}

const MIME_OK = /^(video|audio)\/|^application\/(octet-stream|mp4|vnd\.apple\.mpegurl|x-mpegurl)$|^binary\//i;
const DANGER_OK = new Set(['safe', 'accepted']);

/**
 * Vigia os downloads desta extensão (registrado no background.js, que acorda a cada
 * mudança): o que o Safe Browsing do Chrome acusar, ou o que o servidor mandar
 * com um tipo que não é mídia, é cancelado e apagado do disco.
 */
export function vigiarDownloads() {
  chrome.downloads.onChanged.addListener(async (d) => {
    if (!d.danger && !d.mime && !d.state && !d.filename) return;
    const [item] = await chrome.downloads.search({ id: d.id });
    if (!item || item.byExtensionId !== chrome.runtime.id) return;
    const perigoso = item.danger && !DANGER_OK.has(item.danger);
    const naoMidia = item.mime && !item.url.startsWith('blob:') && !MIME_OK.test(item.mime);
    if (!perigoso && !naoMidia) return;
    if (item.state === 'in_progress') await chrome.downloads.cancel(item.id).catch(() => {});
    if (item.exists && item.state === 'complete') await chrome.downloads.removeFile(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id }).catch(() => {});
    console.warn('[Astroflix] download recusado:', perigoso ? `Chrome acusou ${item.danger}` : `tipo ${item.mime}`, item.url);
  });
}
