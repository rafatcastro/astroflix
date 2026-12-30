// A aba que junta todas as mídias da página num .zip (o clique na extensão com o
// app fechado). O background.js lista o que a página mostra e o que o player pediu
// pela rede; aqui cada arquivo é baixado, conferido pelos bytes (só mídia entra),
// os vídeos HLS são montados na maior qualidade, e no fim o navegador pergunta onde
// salvar o .zip. Fica numa aba, e não no popup, porque o popup fecha ao perder o
// foco; e não no background, porque o service worker não cria endereço de Blob.
import { nomeLimpo, tipoConferido } from '../popup/baixar';
import { abrirHls, baixarLista, type Cabecalho, criarPedidor, extDoAudio, lerMidia, type Pedir } from '../baixar/hls';
import { crc32, Zip } from './zip';
import { salvarPeloLink, semDownloads } from '../plataforma';
import '../baixar/baixar.css';

interface Arquivo {
  url: string;
  nome: string;
  cabecalhos: Cabecalho[];
}

export interface PedidoZip {
  /** A chave `tudo:<id>` que o popup acompanha. */
  idPedido: number;
  titulo: string;
  pagina: string;
  /** Na ordem da página; `hls` = lista .m3u8 (montada aqui), senão o arquivo direto. */
  itens: (Arquivo & { hls?: boolean })[];
}

const SIMULTANEOS = 4;
// Um pedaço de Blob a cada 8 MB: muitos Blobs pequenos pesam mais que os dados.
const BLOCO = 8 * 1024 * 1024;

const $ = (id: string) => document.getElementById(id)!;
const estado = (t: string) => ($('estado').textContent = t);
const mb = (n: number) =>
  n >= 1024 ** 3
    ? `${(n / 1024 ** 3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB`
    : `${(n / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;

/**
 * Baixa um arquivo inteiro, conferindo o começo antes de guardar o resto (uma
 * página de erro ou um executável no lugar da foto para aqui) e calculando o CRC
 * do .zip no caminho, sem ler tudo de novo depois.
 */
async function baixarArquivo(pedir: Pedir, url: string, aoAndar: (bytes: number) => void): Promise<{ partes: Blob[]; crc: number; ext: string }> {
  const res = await pedir(url);
  if (!res.body) throw new Error('sem corpo');
  const leitor = res.body.getReader();
  const partes: Blob[] = [];
  let bloco: Uint8Array[] = [];
  let noBloco = 0;
  let crc = 0;
  let ext: string | null = null;
  let comeco = new Uint8Array(0);
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    if (!ext) {
      const junto = new Uint8Array(comeco.length + value.length);
      junto.set(comeco);
      junto.set(value, comeco.length);
      comeco = junto;
      if (comeco.length >= 400) {
        const tipo = tipoConferido(comeco, res.headers.get('content-type') ?? '');
        if (!tipo) {
          void leitor.cancel().catch(() => {});
          throw new Error('nao-midia');
        }
        ext = tipo.ext;
      }
    }
    crc = crc32(crc, value);
    bloco.push(value);
    noBloco += value.length;
    aoAndar(value.length);
    if (noBloco >= BLOCO) {
      partes.push(new Blob(bloco as BlobPart[]));
      bloco = [];
      noBloco = 0;
    }
  }
  if (bloco.length) partes.push(new Blob(bloco as BlobPart[]));
  // Arquivo menor que 400 bytes (um ícone): conferido com o que veio.
  ext ??= tipoConferido(comeco, res.headers.get('content-type') ?? '')?.ext ?? null;
  if (!ext) throw new Error('nao-midia');
  return { partes, crc, ext };
}

async function principal() {
  const id = new URLSearchParams(location.search).get('id');
  const k = `zip:${id}`;
  const pedido = (await chrome.storage.session.get(k))[k] as PedidoZip | undefined;
  if (!pedido) return estado('Este pedido não existe mais. Abra a página e clique de novo no ícone do Astroflix.');
  const kTudo = `tudo:${pedido.idPedido}`;
  const avisar = async (patch: Record<string, unknown>) => {
    const atual = (await chrome.storage.session.get(kTudo))[kTudo] ?? {};
    await chrome.storage.session.set({ [kTudo]: { ...atual, ...patch } });
  };
  $('titulo').textContent = pedido.titulo;
  document.title = `Juntando ${pedido.titulo} · Astroflix`;
  const tabId = (await chrome.tabs.getCurrent())?.id ?? -1;
  const sair = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener('beforeunload', sair);

  const zip = new Zip();
  const total = pedido.itens.length;
  const resultados: ({ nome: string; partes: Blob[]; crc?: number }[] | null)[] = new Array(total).fill(null);
  const soltas: (() => Promise<void>)[] = [];
  let feitos = 0;
  let recusados = 0;
  let bytes = 0;
  const mostrar = () => {
    estado(`${feitos + recusados} de ${total} mídia(s) · ${mb(bytes)}${recusados ? ` · ${recusados} recusada(s)` : ''}`);
    ($('feito') as HTMLElement).style.width = `${total ? ((feitos + recusados) / total) * 100 : 0}%`;
  };
  mostrar();

  // Os vídeos HLS são pesados (dezenas de pedaços, 6 por vez cada): um de cada vez,
  // enquanto os arquivos diretos vão 4 por vez ao lado.
  const numero = (i: number) => (total > 1 ? `${String(i + 1).padStart(3, '0')} - ` : '');
  const nomeDe = (i: number, ext: string, sufixo = '') => `${numero(i)}${nomeLimpo(pedido.itens[i].nome) || 'Mídia'}${sufixo}.${ext}`;

  const um = async (i: number) => {
    const it = pedido.itens[i];
    const { pedir, soltar } = criarPedidor({ pagina: pedido.pagina, cabecalhos: it.cabecalhos, tabId });
    soltas.push(soltar);
    try {
      if (it.hls) {
        const { video, audio } = await abrirHls(pedir, it.url);
        if (!video.pedacos.length) throw new Error('lista vazia');
        let antes = 0;
        const andar = (_f: number, _t: number, b: number) => {
          bytes += b - antes;
          antes = b;
          mostrar();
        };
        const arquivos = [{ nome: nomeDe(i, video.mapa ? 'mp4' : 'ts'), partes: await baixarLista(pedir, video, andar) }];
        if (audio) {
          // O áudio que o site manda à parte vai ao lado: juntar exige o ffmpeg.
          const la = await lerMidia(pedir, audio);
          antes = 0;
          arquivos.push({ nome: nomeDe(i, extDoAudio(la), ' (áudio)'), partes: await baixarLista(pedir, la, andar) });
        }
        resultados[i] = arquivos;
      } else {
        const r = await baixarArquivo(pedir, it.url, (b) => {
          bytes += b;
          mostrar();
        });
        resultados[i] = [{ nome: nomeDe(i, r.ext), partes: r.partes, crc: r.crc }];
      }
      feitos++;
    } catch (e) {
      recusados++;
      console.warn('[Astroflix] fora do .zip:', (e as Error).message, it.url);
    }
    mostrar();
    await avisar({ feitos, recusados });
  };

  try {
    const diretos = pedido.itens.map((_, i) => i).filter((i) => !pedido.itens[i].hls);
    const hls = pedido.itens.map((_, i) => i).filter((i) => pedido.itens[i].hls);
    const trabalhador = async () => {
      for (let i = diretos.shift(); i != null; i = diretos.shift()) await um(i);
    };
    await Promise.all([
      ...Array.from({ length: SIMULTANEOS }, trabalhador),
      (async () => {
        for (const i of hls) await um(i);
      })(),
    ]);

    if (!feitos) throw new Error('nenhuma mídia respondeu (o site pode exigir login, ou os endereços venceram: recarregue a página)');
    estado('Montando o .zip…');
    // Na ordem da página, mesmo que tenham terminado fora de ordem.
    for (const r of resultados) for (const a of r ?? []) await zip.acrescentar(zip.nomeLivre(a.nome), a.partes, a.crc);
    const blob = zip.fechar();
    const nome = `${nomeLimpo(pedido.titulo, 80) || 'Mídias'}.zip`;
    await avisar({ feitos, recusados, fase: 'salvar', tamanho: blob.size });
    window.removeEventListener('beforeunload', sair);
    await salvar(blob, nome, pedido, avisar, { feitos, recusados });
  } catch (e) {
    window.removeEventListener('beforeunload', sair);
    const m = (e as Error).message;
    estado(`Não deu para montar o .zip: ${m}.`);
    $('estado').classList.add('erro');
    $('nota').textContent = '';
    await avisar({ ativo: false, erro: m, fim: Date.now() });
  } finally {
    for (const s of soltas) await s();
    await chrome.storage.session.remove(k);
  }
}

/**
 * Entrega o .zip ao navegador com o "Salvar como". Se a pessoa cancela, a aba fica
 * com o botão para tentar de novo (o .zip continua montado aqui).
 */
async function salvar(
  blob: Blob,
  nome: string,
  pedido: PedidoZip,
  avisar: (p: Record<string, unknown>) => Promise<void>,
  contas: { feitos: number; recusados: number },
): Promise<void> {
  const url = URL.createObjectURL(blob);
  const botao = $('salvar') as HTMLButtonElement;
  const pronto = `${contas.feitos} mídia(s) · ${mb(blob.size)}${contas.recusados ? ` · ${contas.recusados} ficaram de fora (não eram mídia ou não responderam)` : ''}`;
  const tentar = async () => {
    botao.hidden = true;
    estado(`Escolha onde salvar o .zip (${pronto}).`);
    $('nota').textContent = 'Não feche esta aba até o .zip ser gravado.';
    if (semDownloads()) {
      // Safari: entregue pelo <a download>, sem "Salvar como" nem aviso de fim; o
      // botão fica para salvar de novo se o Safari não gravou.
      // O Blob não é solto: o "Salvar" ainda o usa, e fechar a aba o libera.
      salvarPeloLink(url, nome);
      estado(`Pronto: ${nome} vai para a pasta de downloads do Safari (${pronto}).`);
      $('nota').textContent = 'Se não apareceu nos downloads, clique em "Salvar".';
      botao.hidden = false;
      await avisar({ ativo: false, fase: 'pronto', fim: Date.now(), zip: nome });
      chrome.action.setBadgeText({ tabId: pedido.idPedido, text: String(contas.feitos) }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ tabId: pedido.idPedido, color: '#16a34a' }).catch(() => {});
      return;
    }
    let id: number;
    try {
      id = await chrome.downloads.download({ url, filename: nome, saveAs: true, conflictAction: 'uniquify' });
    } catch {
      // Cancelou o "Salvar como" (ou o nome foi recusado): o .zip fica aqui.
      estado(`O .zip está pronto (${pronto}), mas não foi salvo.`);
      $('nota').textContent = '';
      botao.hidden = false;
      await avisar({ ativo: false, fase: 'cancelado' });
      return;
    }
    const ok = await new Promise<boolean>((fim) => {
      const ouvir = (d: chrome.downloads.DownloadDelta) => {
        if (d.id !== id || !d.state) return;
        if (d.state.current === 'in_progress') return;
        chrome.downloads.onChanged.removeListener(ouvir);
        fim(d.state.current === 'complete');
      };
      chrome.downloads.onChanged.addListener(ouvir);
    });
    if (!ok) {
      estado(`O .zip está pronto (${pronto}), mas o navegador não terminou de gravar.`);
      botao.hidden = false;
      await avisar({ ativo: false, fase: 'cancelado' });
      return;
    }
    URL.revokeObjectURL(url);
    estado(`Pronto: ${nome} salvo (${pronto}).`);
    $('nota').textContent = 'Esta aba fecha sozinha.';
    await avisar({ ativo: false, fase: 'pronto', fim: Date.now(), zip: nome });
    chrome.action.setBadgeText({ tabId: pedido.idPedido, text: String(contas.feitos) }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId: pedido.idPedido, color: '#16a34a' }).catch(() => {});
    setTimeout(() => window.close(), 3000);
  };
  botao.onclick = () => void tentar();
  await tentar();
}

void principal();
