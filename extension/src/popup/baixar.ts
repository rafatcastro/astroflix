// "Baixar direto": com o app fechado, o vídeo da aula vai para Downloads/Astroflix,
// para a pessoa organizar depois (importando a pasta no app). O chrome.downloads só
// grava dentro da pasta de downloads do Chrome, então o caminho é relativo a ela.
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
    return `Baixando numa aba do Astroflix ao lado (o vídeo vem em pedaços). Vai para Downloads/${PASTA}.`;
  }
  const ext = (/\.(mp4|m4v|webm)(\?|$)/i.exec(v.url)?.[1] ?? 'mp4').toLowerCase();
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
