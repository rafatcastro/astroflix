import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

// A aula que não toca direto (.ts, .mkv, gravação com áudio MP2/AC3) tocava só
// depois de baixada inteira e convertida: num .ts de 355 MB do Drive, minutos de
// "Preparando…". Aqui o ffmpeg lê o próprio stream do app (que já sabe tirar do
// baixado, do cache, do disco, do Drive ou do Telegram) e vai cortando em pedaços
// HLS enquanto lê, sem recodificar o vídeo (só o áudio vira AAC, que é barato). O
// player do WebKit toca HLS nativo: começa no primeiro pedaço, em segundos.
//
// Os pedaços ficam em DATA_DIR/ao-vivo/<aula> (fora do cache, que varre o que não
// conhece): as 3 aulas mais recentes ficam para reabrir sem reler; o resto sai.

const MANTER = 3;
const ESPERA_PRIMEIRO_PEDACO_MS = 45_000;

interface Trabalho {
  proc: ChildProcess | null;
  pasta: string;
  terminou: boolean;
  erro: string | null;
}

const trabalhos = new Map<string, Trabalho>();

const ARQUIVO = /^(index\.m3u8|init\.mp4|seg\d{5}\.m4s)$/;
export const arquivoDoAoVivoValido = (nome: string) => ARQUIVO.test(nome);

function codecDoVideo(entrada: string): Promise<string | null> {
  return new Promise((resolve) => {
    const p = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', entrada]);
    let out = '';
    const t = setTimeout(() => p.kill('SIGKILL'), 20_000);
    p.stdout.on('data', (d) => (out += String(d)));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      clearTimeout(t);
      resolve(out.trim().split(/\s/)[0] || null);
    });
  });
}

function arrumar(raiz: string, aulaAtual: string): void {
  let pastas: Array<{ nome: string; mtime: number }>;
  try {
    pastas = fs
      .readdirSync(raiz)
      .map((nome) => ({ nome, mtime: fs.statSync(path.join(raiz, nome)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return;
  }
  const dia = Date.now() - 24 * 3600_000;
  pastas.forEach((p, i) => {
    if (p.nome === aulaAtual) return;
    const t = trabalhos.get(p.nome);
    // Só uma aula toca por vez: a leitura de outra aula deixada no meio para, para
    // não disputar a rede com a que está aberta.
    if (t?.proc) {
      t.proc.kill('SIGKILL');
      trabalhos.delete(p.nome);
      fs.rmSync(path.join(raiz, p.nome), { recursive: true, force: true });
      return;
    }
    if (i >= MANTER || p.mtime < dia) {
      trabalhos.delete(p.nome);
      fs.rmSync(path.join(raiz, p.nome), { recursive: true, force: true });
    }
  });
}

function iniciar(raiz: string, aula: string, entrada: string): Trabalho {
  const pasta = path.join(raiz, aula);
  const t: Trabalho = { proc: null, pasta, terminou: false, erro: null };
  trabalhos.set(aula, t);
  arrumar(raiz, aula);
  fs.rmSync(pasta, { recursive: true, force: true });
  fs.mkdirSync(pasta, { recursive: true });
  void (async () => {
    // HEVC só toca no WebKit marcado como hvc1; H.264 não pode levar a marca.
    const codec = await codecDoVideo(entrada);
    if (trabalhos.get(aula) !== t) return;
    const args = [
      '-nostdin', '-v', 'error', '-y',
      '-i', entrada,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'copy', ...(codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
      '-c:a', 'aac', '-b:a', '160k', '-ac', '2',
      '-f', 'hls',
      '-hls_time', '6',
      '-hls_list_size', '0',
      '-hls_playlist_type', 'event',
      '-hls_segment_type', 'fmp4',
      '-hls_fmp4_init_filename', 'init.mp4',
      '-hls_flags', 'independent_segments+temp_file',
      '-hls_segment_filename', path.join(pasta, 'seg%05d.m4s'),
      path.join(pasta, 'index.m3u8'),
    ];
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    t.proc = p;
    let log = '';
    p.stderr?.on('data', (d) => (log = (log + String(d)).slice(-2000)));
    p.on('error', () => {
      t.erro = 'sem-ffmpeg';
      t.proc = null;
    });
    p.on('close', (code) => {
      t.proc = null;
      if (code === 0) t.terminou = true;
      else if (!t.erro) t.erro = log.trim().split('\n').pop() || `ffmpeg saiu com ${code}`;
    });
  })();
  return t;
}

const temPedaco = (pasta: string) => {
  try {
    return fs.readFileSync(path.join(pasta, 'index.m3u8'), 'utf8').includes('#EXTINF');
  } catch {
    return false;
  }
};
const acabado = (pasta: string) => {
  try {
    return fs.readFileSync(path.join(pasta, 'index.m3u8'), 'utf8').includes('#EXT-X-ENDLIST');
  } catch {
    return false;
  }
};

/**
 * A lista de pedaços da aula, começando a leitura se preciso. Espera o primeiro
 * pedaço existir (o player desiste de uma lista vazia). null + motivo se falhou.
 */
export async function listaDoAoVivo(
  dataDir: string,
  aula: string,
  entrada: string,
): Promise<{ lista: string } | { erro: string }> {
  const raiz = path.join(dataDir, 'ao-vivo');
  const pasta = path.join(raiz, aula);
  let t = trabalhos.get(aula);
  // Já lida por inteiro (nesta ou noutra abertura do app): só serve.
  if (!t && acabado(pasta)) {
    t = { proc: null, pasta, terminou: true, erro: null };
    trabalhos.set(aula, t);
  }
  // Leitura que falhou ou parou com o app fechado: começa de novo.
  if (!t || (t.erro && !t.proc) || (!t.proc && !t.terminou)) t = iniciar(raiz, aula, entrada);
  // Reaberta: marca como recente para o arrumar não a tirar.
  try {
    const agora = new Date();
    fs.utimesSync(pasta, agora, agora);
  } catch {
    // pasta ainda nascendo
  }
  const limite = Date.now() + ESPERA_PRIMEIRO_PEDACO_MS;
  while (!temPedaco(pasta)) {
    if (t.erro) return { erro: t.erro };
    if (t.terminou || Date.now() > limite) return { erro: 'sem-pedaco' };
    await new Promise((r) => setTimeout(r, 300));
  }
  return { lista: fs.readFileSync(path.join(pasta, 'index.m3u8'), 'utf8') };
}

export function arquivoDoAoVivo(dataDir: string, aula: string, nome: string): string | null {
  if (!arquivoDoAoVivoValido(nome) || !/^[\w-]+$/.test(aula)) return null;
  const f = path.join(dataDir, 'ao-vivo', aula, nome);
  return fs.existsSync(f) ? f : null;
}

/** Ao fechar o app: nenhum ffmpeg fica rodando sozinho. */
export function pararAoVivo(): void {
  for (const t of trabalhos.values()) t.proc?.kill('SIGKILL');
}
