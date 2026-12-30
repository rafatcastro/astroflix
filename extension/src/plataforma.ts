// O que muda entre os navegadores e não dá para resolver só no manifest.
//
// O Safari não tem a API `downloads` (nem o "Salvar como" dela, nem o histórico de
// downloads): lá o arquivo montado numa página da extensão (o .zip, o HLS, o vídeo
// direto) é entregue pelo <a download>, e o Safari grava na pasta de downloads dele
// (ou pergunta onde, se a pessoa configurou assim). Detecta-se pela falta da API, e
// não pelo nome do navegador, para valer também num Safari futuro que a ganhe.

/** O navegador não tem `chrome.downloads` (Safari). */
export const semDownloads = (): boolean => typeof chrome.downloads?.download !== 'function';

/**
 * Entrega um endereço de Blob pelo <a download>, de dentro de uma página da extensão.
 * Não há como saber quando o navegador terminou de gravar: quem chama espera um pouco
 * antes de soltar o Blob (`soltarDepois`).
 */
export function salvarPeloLink(url: string, nome: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = nome.split('/').pop() || 'Arquivo';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
}

/** Solta o Blob depois de o navegador ter tido tempo de copiá-lo para o disco. */
export function soltarDepois(url: string, ms = 120_000): void {
  setTimeout(() => URL.revokeObjectURL(url), ms);
}
