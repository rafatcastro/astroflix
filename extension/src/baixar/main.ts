// A aba que baixa um vídeo HLS sem o Astroflix aberto. O .m3u8 é só a lista dos
// pedaços: aqui ela é lida (a variante de maior qualidade), cada pedaço é baixado
// (e decifrado, no AES-128) e tudo é juntado num arquivo só, entregue ao
// gerenciador de downloads do Chrome em Downloads/Astroflix. Fica numa aba, e não
// no popup, porque o popup fecha ao perder o foco.
import { nomeDoArquivo, registrarDownload, tipoConferido } from '../popup/baixar';
import { salvarPeloLink, semDownloads, soltarDepois } from '../plataforma';
import { abrirHls, baixarLista, type Cabecalho, criarPedidor, extDoAudio, lerMidia } from './hls';
import './baixar.css';

interface Pedido {
  url: string;
  titulo: string;
  cabecalhos: Cabecalho[];
  pagina: string | null;
  pasta?: string;
  /** O botão sobre a mídia: o "Salvar como" no fim, a pessoa escolhe onde. */
  perguntar?: boolean;
  /**
   * Um arquivo só (.mp4, imagem), não uma lista HLS. Só no Safari, que não tem o
   * gerenciador de downloads: o arquivo é baixado aqui e entregue pelo <a download>.
   * `ext` já veio da conferência pelos bytes.
   */
  direto?: { ext: string };
}

const $ = (id: string) => document.getElementById(id)!;
const estado = (t: string) => ($('estado').textContent = t);
const mb = (n: number) => `${(n / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
const andamento = (rotulo: string) => (feitos: number, total: number, bytes: number) => {
  estado(`${rotulo}: ${feitos} de ${total} pedaços (${mb(bytes)})`);
  ($('feito') as HTMLElement).style.width = `${total ? (feitos / total) * 100 : 0}%`;
};

/**
 * Com `perguntar`, abre o "Salvar como" (só o nome, sem a pasta Astroflix); se a
 * pessoa cancela, o vídeo continua montado aqui e o botão "Salvar" tenta de novo.
 */
async function salvarComo(url: string, nome: string): Promise<number> {
  const botao = $('salvar') as HTMLButtonElement;
  for (;;) {
    estado('Escolha onde salvar…');
    try {
      return await chrome.downloads.download({ url, filename: nome.split('/').pop()!, conflictAction: 'uniquify', saveAs: true });
    } catch {
      estado('Não foi salvo. Clique em "Salvar" para escolher onde.');
      botao.hidden = false;
      await new Promise((r) => (botao.onclick = r));
      botao.hidden = true;
    }
  }
}

async function entregar(partes: Blob[], tipo: string, nome: string, perguntar = false): Promise<void> {
  const url = URL.createObjectURL(new Blob(partes, { type: tipo }));
  if (semDownloads()) {
    // Safari: sem gerenciador de downloads para acompanhar; a aba espera antes de soltar.
    salvarPeloLink(url, nome);
    soltarDepois(url);
    return;
  }
  const id = perguntar
    ? await salvarComo(url, nome)
    : await chrome.downloads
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

async function principal() {
  const id = new URLSearchParams(location.search).get('id');
  const k = `baixar:${id}`;
  const pedido = (await chrome.storage.session.get(k))[k] as Pedido | undefined;
  if (!pedido) return estado('Este download não existe mais. Abra a aula e peça de novo pelo ícone do Astroflix.');
  $('titulo').textContent = pedido.titulo;
  document.title = `Baixando ${pedido.titulo} · Astroflix`;
  const tabId = (await chrome.tabs.getCurrent())?.id ?? -1;
  const { pedir, soltar } = criarPedidor({ pagina: pedido.pagina, cabecalhos: pedido.cabecalhos, tabId });
  const sair = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener('beforeunload', sair);
  try {
    if (pedido.direto) {
      estado('Baixando…');
      const res = await pedir(pedido.url);
      const blob = await res.blob();
      // Conferido de novo pelos bytes que chegaram: o endereço pode ter mudado de resposta.
      if (!tipoConferido(new Uint8Array(await blob.slice(0, 1024).arrayBuffer()), res.headers.get('content-type') ?? '')) throw new Error('nao-midia');
      estado('Gravando o arquivo…');
      await entregar([blob], blob.type || 'application/octet-stream', nomeDoArquivo(pedido.titulo, pedido.direto.ext, pedido.pasta), pedido.perguntar);
      window.removeEventListener('beforeunload', sair);
      await chrome.storage.session.remove(k);
      estado(semDownloads() ? 'Pronto: está na pasta de downloads do Safari.' : 'Pronto.');
      $('nota').textContent = 'Esta aba fecha sozinha.';
      setTimeout(() => window.close(), 5000);
      return;
    }
    const { video: lista, audio } = await abrirHls(pedir, pedido.url);
    if (!lista.pedacos.length) throw new Error('A lista HLS veio vazia.');
    const partes = await baixarLista(pedir, lista, andamento(audio ? 'Vídeo' : 'Baixando'));
    estado('Gravando o arquivo…');
    await entregar(partes, lista.mapa ? 'video/mp4' : 'video/mp2t', nomeDoArquivo(pedido.titulo, lista.mapa ? 'mp4' : 'ts', pedido.pasta), pedido.perguntar);
    if (audio) {
      // O áudio que vem à parte fica num arquivo ao lado: juntar exige o ffmpeg.
      const la = await lerMidia(pedir, audio);
      const pa = await baixarLista(pedir, la, andamento('Áudio'));
      const ext = extDoAudio(la);
      estado('Gravando o áudio…');
      await entregar(pa, la.mapa ? 'audio/mp4' : 'audio/aac', nomeDoArquivo(`${pedido.titulo} (áudio)`, ext, pedido.pasta), pedido.perguntar);
    }
    window.removeEventListener('beforeunload', sair);
    await chrome.storage.session.remove(k);
    const onde = semDownloads() ? 'na pasta de downloads do Safari' : pedido.perguntar ? 'onde você escolheu' : 'em Downloads/Astroflix';
    estado(audio ? `Pronto: o vídeo e o áudio (que este site manda separados) estão ${onde}.` : `Pronto: está ${onde}.`);
    $('nota').textContent = 'Esta aba fecha sozinha.';
    setTimeout(() => window.close(), 3000);
  } catch (e) {
    window.removeEventListener('beforeunload', sair);
    const m = (e as Error).message;
    // A fila de vídeos da página (background.js) espera este aviso para seguir.
    await chrome.storage.session.set({ [k]: { ...pedido, erro: m } }).catch(() => {});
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
