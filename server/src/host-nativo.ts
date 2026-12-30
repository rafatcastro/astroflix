import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { pathComExtras } from './desktop';
import { pastaDeDownloadsDoSistema } from './pasta-downloads';

// O host de "native messaging" da extensão: o navegador abre este mesmo executável
// (o sidecar do app) para baixar um vídeo com o yt-dlp, mesmo com o Astroflix
// fechado. A extensão sozinha não consegue: há site que só entrega o vídeo com o
// Referer da página e os cookies dela, e o yt-dlp com `--referer` e os cookies é
// o que baixa (na maior qualidade, juntando vídeo e áudio com o ffmpeg).
//
// Segurança: só a extensão do Astroflix pode abrir o host (o navegador confere o
// `allowed_origins`/`allowed_extensions` do manifesto que o app grava); o endereço
// tem de ser http(s); o arquivo só pode ir para Downloads/Astroflix (nome limpo,
// sem `..`); o yt-dlp roda sem shell, sem arquivo de configuração e sem playlist;
// os cookies vão num arquivo temporário (0600, apagado no fim) no formato do
// navegador, que o yt-dlp só manda ao domínio de cada cookie; e o arquivo final é
// conferido pelos bytes: o que não é mídia é apagado.

export const NOME_DO_HOST = 'com.astroflix.baixar';
const ID_FIREFOX = 'extensao@astroflix';

/** O navegador abre o host com a origem da extensão (Chrome) ou o id dela (Firefox) nos argumentos. */
export function ehHostNativo(argv: string[]): boolean {
  return argv.some((a) => a.startsWith('chrome-extension://') || a === ID_FIREFOX || a.endsWith(`${NOME_DO_HOST}.json`));
}

// ---------- Protocolo: 4 bytes de tamanho (little-endian) + JSON ----------

function enviar(msg: unknown): void {
  const corpo = Buffer.from(JSON.stringify(msg), 'utf8');
  const tam = Buffer.alloc(4);
  tam.writeUInt32LE(corpo.length, 0);
  process.stdout.write(Buffer.concat([tam, corpo]));
}

function aoReceber(fn: (msg: Record<string, unknown>) => void): void {
  let buf = Buffer.alloc(0);
  process.stdin.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4) {
      const tam = buf.readUInt32LE(0);
      if (tam > 1024 * 1024) return process.exit(1); // nada legítimo é tão grande
      if (buf.length < 4 + tam) break;
      const json = buf.subarray(4, 4 + tam).toString('utf8');
      buf = buf.subarray(4 + tam);
      try {
        fn(JSON.parse(json) as Record<string, unknown>);
      } catch {
        enviar({ tipo: 'fim', ok: false, erro: 'mensagem inválida' });
      }
    }
  });
  // O navegador fechou a porta: o download em andamento para junto.
  process.stdin.on('end', () => process.exit(0));
}

// ---------- O download ----------

interface CookieDoNavegador {
  name: string;
  value: string;
  domain: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  hostOnly?: boolean;
  expirationDate?: number;
}

const limpo = (s: unknown, max = 120) =>
  String(s ?? '')
    .replace(/[\\/:*?"<>|~\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, max)
    .trim();

const semQuebra = (s: unknown) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim();

/** Cookies no formato do Netscape, que o yt-dlp lê; cada um só vai ao domínio dele. */
function arquivoDeCookies(cookies: CookieDoNavegador[]): string | null {
  const linhas = cookies
    .filter((c) => c && typeof c.name === 'string' && typeof c.domain === 'string' && /^[.a-z0-9-]+$/i.test(c.domain))
    .map((c) => {
      const dominio = c.hostOnly ? c.domain.replace(/^\./, '') : c.domain.startsWith('.') ? c.domain : `.${c.domain}`;
      return [
        `${c.httpOnly ? '#HttpOnly_' : ''}${dominio}`,
        c.hostOnly ? 'FALSE' : 'TRUE',
        semQuebra(c.path || '/'),
        c.secure ? 'TRUE' : 'FALSE',
        String(Math.floor(c.expirationDate ?? 0)),
        semQuebra(c.name),
        semQuebra(c.value),
      ].join('\t');
    });
  if (!linhas.length) return null;
  const arq = path.join(os.tmpdir(), `astroflix-cookies-${randomBytes(8).toString('hex')}.txt`);
  fs.writeFileSync(arq, `# Netscape HTTP Cookie File\n${linhas.join('\n')}\n`, { mode: 0o600 });
  return arq;
}

/** Pelos primeiros bytes: é um arquivo de vídeo ou áudio? (o resto é apagado) */
function ehMidia(arquivo: string): boolean {
  const b = Buffer.alloc(16);
  const fd = fs.openSync(arquivo, 'r');
  try {
    fs.readSync(fd, b, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  const caixa = b.toString('latin1', 4, 8);
  if (['ftyp', 'moov', 'mdat', 'free', 'wide', 'styp', 'moof'].includes(caixa)) return true; // MP4, MOV, M4A
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true; // MKV, WebM
  if (b[0] === 0x47) return true; // MPEG-TS
  if (b.toString('latin1', 0, 4) === 'OggS' || b.toString('latin1', 0, 4) === 'fLaC') return true;
  if (b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return true; // MP3, AAC
  if (b.toString('latin1', 0, 4) === 'RIFF') return ['WAVE', 'AVI '].includes(b.toString('latin1', 8, 12));
  return false;
}

/**
 * O arquivo pronto com este nome que já está na pasta, ou null. Antes, um nome
 * repetido virava "Nome (2)", "Nome (3)"… e a mesma mídia era baixada de novo a
 * cada pedido, sem fim. Pedaços do yt-dlp (".part", ".f137.mp4") não contam: com
 * eles o yt-dlp continua de onde parou.
 */
function jaBaixado(pasta: string, nome: string): string | null {
  const existentes = fs.existsSync(pasta) ? fs.readdirSync(pasta) : [];
  const pronto = existentes.find((f) => {
    if (!f.startsWith(`${nome}.`)) return false;
    const ext = f.slice(nome.length + 1);
    return /^[a-z0-9]{2,5}$/i.test(ext) && !/^(part|ytdl|temp|tmp)$/i.test(ext);
  });
  return pronto ? path.join(pasta, pronto) : null;
}

const raizDosDownloads = () => path.join(pastaDeDownloadsDoSistema(), 'Astroflix');

/** A pasta dentro de Downloads/Astroflix, ou null se o pedido tenta sair dela. */
function pastaDoPedido(msg: Record<string, unknown>): string | null {
  const raiz = raizDosDownloads();
  const pasta = path.resolve(raiz, limpo(msg.pasta, 80));
  return pasta === raiz || pasta.startsWith(raiz + path.sep) ? pasta : null;
}

function baixar(msg: Record<string, unknown>): void {
  let url: URL;
  try {
    url = new URL(String(msg.url));
    if (!/^https?:$/.test(url.protocol)) throw new Error();
  } catch {
    return enviar({ tipo: 'fim', ok: false, erro: 'endereço inválido' });
  }
  const raiz = raizDosDownloads();
  const pasta = pastaDoPedido(msg);
  if (!pasta) return enviar({ tipo: 'fim', ok: false, erro: 'pasta inválida' });
  fs.mkdirSync(pasta, { recursive: true });
  const nome = limpo(msg.nome) || 'Vídeo';
  // Já baixado com este nome: não baixa de novo.
  const existente = jaBaixado(pasta, nome);
  if (existente) return enviar({ tipo: 'fim', ok: true, existia: true, arquivo: existente });
  const cookies = Array.isArray(msg.cookies) ? arquivoDeCookies(msg.cookies as CookieDoNavegador[]) : null;

  const args = [
    '--ignore-config', // nenhum yt-dlp.conf da máquina muda o que roda aqui
    '--no-playlist',
    '--newline',
    '--no-simulate',
    '--print',
    'after_move:filepath',
    '--progress-template',
    'download:BAIXANDO %(progress._percent_str)s',
    // Sem -f: o padrão do yt-dlp já é o melhor vídeo + o melhor áudio (ou o melhor
    // arquivo pronto, sem ffmpeg). MP4 quando os codecs cabem, MKV quando não.
    '--merge-output-format',
    'mp4/mkv',
    '-o',
    path.join(pasta, `${nome}.%(ext)s`),
  ];
  if (msg.referer) args.push('--referer', semQuebra(msg.referer));
  if (msg.userAgent) args.push('--user-agent', semQuebra(msg.userAgent));
  if (msg.origin) args.push('--add-headers', `Origin:${semQuebra(msg.origin)}`);
  if (msg.authorization) args.push('--add-headers', `Authorization:${semQuebra(msg.authorization)}`);
  if (cookies) args.push('--cookies', cookies);
  args.push('--', url.href);

  const p = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let final: string | null = null;
  let erro = '';
  const linha = (l: string) => {
    const m = /BAIXANDO\s*([\d.]+)%/.exec(l);
    if (m) return enviar({ tipo: 'progresso', pct: Number(m[1]) });
    const t = l.trim();
    if (t && path.isAbsolute(t) && fs.existsSync(t)) final = t;
    else if (/ERROR/.test(l)) erro = t;
  };
  for (const s of [p.stdout, p.stderr]) {
    let resto = '';
    s.on('data', (d: Buffer) => {
      const partes = (resto + d.toString()).split(/\r?\n|\r/);
      resto = partes.pop() ?? '';
      partes.forEach(linha);
    });
  }
  p.on('error', () => {
    if (cookies) fs.rmSync(cookies, { force: true });
    enviar({ tipo: 'fim', ok: false, erro: 'sem-ytdlp' });
    process.exit(0);
  });
  p.on('close', (codigo) => {
    if (cookies) fs.rmSync(cookies, { force: true });
    const arquivo = final as string | null;
    if (codigo === 0 && arquivo) {
      // O arquivo tem de estar dentro de Downloads/Astroflix e ser mídia de verdade.
      if (!path.resolve(arquivo).startsWith(raiz + path.sep) || !ehMidia(arquivo)) {
        fs.rmSync(arquivo, { force: true });
        enviar({ tipo: 'fim', ok: false, erro: 'Apagado por segurança: o que veio não é vídeo nem áudio.' });
      } else enviar({ tipo: 'fim', ok: true, arquivo });
    } else enviar({ tipo: 'fim', ok: false, erro: erro || `o yt-dlp saiu com ${codigo}` });
    process.exit(0);
  });
}

/** O processo inteiro quando o navegador abre o host: lê os pedidos e responde. */
export function rodarHostNativo(): void {
  // Aberto pelo navegador, o PATH é o mínimo do sistema: o yt-dlp e o ffmpeg do Homebrew ficam fora.
  process.env.PATH = pathComExtras(process.env.PATH ?? '', process.platform, fs.existsSync, process.env);
  // Nada além do protocolo pode sair no stdout: o navegador fecharia a porta.
  console.log = console.info = (...a: unknown[]) => console.error(...a);
  aoReceber((msg) => {
    if (msg.tipo === 'ping') {
      const v = spawnSync('yt-dlp', ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      return enviar({ tipo: 'pong', ytdlp: v.status === 0 ? v.stdout.trim() : null });
    }
    if (msg.tipo === 'baixar') return baixar(msg);
    // A extensão pergunta antes de baixar pelo navegador (o histórico de downloads
    // do Chrome não vê o que o yt-dlp gravou).
    if (msg.tipo === 'existe') {
      const pasta = pastaDoPedido(msg);
      return enviar({ tipo: 'existe', arquivo: pasta ? jaBaixado(pasta, limpo(msg.nome) || 'Vídeo') : null });
    }
    enviar({ tipo: 'fim', ok: false, erro: 'pedido desconhecido' });
  });
}

// ---------- Registro no navegador (feito pelo app ao abrir) ----------

/**
 * O id que o Chrome dá a uma extensão carregada sem compactação: o SHA-256 do
 * caminho da pasta, com os 32 primeiros dígitos hex trocados por a–p. No Windows,
 * o caminho em UTF-16 com a letra do disco maiúscula.
 */
export function idDaExtensaoDescompactada(pasta: string, plataforma = process.platform): string {
  const bytes =
    plataforma === 'win32' ? Buffer.from(pasta.replace(/^[a-z]:/, (d) => d.toUpperCase()), 'utf16le') : Buffer.from(pasta, 'utf8');
  return createHash('sha256')
    .update(bytes)
    .digest('hex')
    .slice(0, 32)
    .split('')
    .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
    .join('');
}

/** As pastas de NativeMessagingHosts de cada navegador (só as dos navegadores instalados). */
function pastasDosNavegadores(): { pasta: string; firefox: boolean; registro?: string }[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    const sup = path.join(home, 'Library', 'Application Support');
    return [
      ['Google/Chrome', false],
      ['Google/Chrome Beta', false],
      ['Chromium', false],
      ['BraveSoftware/Brave-Browser', false],
      ['Microsoft Edge', false],
      ['Arc/User Data', false],
      ['Vivaldi', false],
      ['com.operasoftware.Opera', false],
      ['Mozilla', true],
    ]
      .filter(([p]) => fs.existsSync(path.join(sup, p as string)))
      .map(([p, f]) => ({ pasta: path.join(sup, p as string, 'NativeMessagingHosts'), firefox: f as boolean }));
  }
  if (process.platform === 'linux') {
    return [
      ['.config/google-chrome', false],
      ['.config/chromium', false],
      ['.config/BraveSoftware/Brave-Browser', false],
      ['.config/microsoft-edge', false],
      ['.mozilla', true],
    ]
      .filter(([p]) => fs.existsSync(path.join(home, p as string)))
      .map(([p, f]) => ({ pasta: path.join(home, p as string, f ? 'native-messaging-hosts' : 'NativeMessagingHosts'), firefox: f as boolean }));
  }
  if (process.platform === 'win32') {
    // No Windows o navegador acha o manifesto pelo registro; o arquivo fica na pasta de dados.
    return [
      { chave: 'Software\\Google\\Chrome\\NativeMessagingHosts', firefox: false },
      { chave: 'Software\\Chromium\\NativeMessagingHosts', firefox: false },
      { chave: 'Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts', firefox: false },
      { chave: 'Software\\Microsoft\\Edge\\NativeMessagingHosts', firefox: false },
      { chave: 'Software\\Mozilla\\NativeMessagingHosts', firefox: true },
    ].map((r) => ({ pasta: '', firefox: r.firefox, registro: r.chave }));
  }
  return [];
}

/**
 * Grava o manifesto do host em cada navegador instalado, apontando para este
 * executável e liberando só a extensão do Astroflix. Só no app empacotado: em
 * desenvolvimento o executável é o node, que não sabe ser o host.
 */
export function instalarHostNativo(dataDir: string, pastaDaExtensao: string): void {
  const exe = process.execPath;
  if (!/astroflix/i.test(path.basename(exe))) return;
  const ids = new Set([idDaExtensaoDescompactada(pastaDaExtensao)]);
  try {
    ids.add(idDaExtensaoDescompactada(fs.realpathSync(pastaDaExtensao)));
  } catch {
    /* a pasta ainda não existe: o caminho como está */
  }
  const base = { name: NOME_DO_HOST, description: 'Astroflix: baixa o vídeo da página com o yt-dlp', path: exe, type: 'stdio' };
  const chrome = { ...base, allowed_origins: [...ids].map((id) => `chrome-extension://${id}/`) };
  const firefox = { ...base, allowed_extensions: [ID_FIREFOX] };
  for (const n of pastasDosNavegadores()) {
    try {
      const conteudo = JSON.stringify(n.firefox ? firefox : chrome, null, 2);
      if (n.registro) {
        const arq = path.join(dataDir, `${NOME_DO_HOST}${n.firefox ? '.firefox' : ''}.json`);
        fs.writeFileSync(arq, conteudo);
        spawnSync('reg', ['add', `HKCU\\${n.registro}\\${NOME_DO_HOST}`, '/ve', '/t', 'REG_SZ', '/d', arq, '/f'], { windowsHide: true, timeout: 5000 });
      } else {
        fs.mkdirSync(n.pasta, { recursive: true });
        const arq = path.join(n.pasta, `${NOME_DO_HOST}.json`);
        if (!fs.existsSync(arq) || fs.readFileSync(arq, 'utf8') !== conteudo) fs.writeFileSync(arq, conteudo);
      }
    } catch {
      /* navegador sem permissão de escrita: ele fica sem o host, a extensão baixa do jeito antigo */
    }
  }
}
