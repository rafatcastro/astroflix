import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { transaction, type Db } from './db';
import type { AppConfig } from './config';

// Os downloads ("Baixar") foram de ~/.astroflix/downloads para a pasta Downloads
// do sistema e, em 12/2026, voltaram para ~/.astroflix/downloads (a pedido do dono:
// tudo que o app baixa num lugar só). `moverDownloadsParaPadrao` faz cada mudança
// uma vez, com a chave dela.

/**
 * A pasta Downloads desta pessoa. No Linux ela pode ter outro nome
 * ("Transferências"), e no Windows pode ter sido movida para outro disco: as duas
 * são lidas do sistema, com ~/Downloads como último recurso.
 */
export function pastaDeDownloadsDoSistema(plataforma = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const home = os.homedir();
  const padrao = path.join(env.USERPROFILE && plataforma === 'win32' ? env.USERPROFILE : home, 'Downloads');
  try {
    if (plataforma === 'linux') {
      const r = execFileSync('xdg-user-dir', ['DOWNLOAD'], { encoding: 'utf8', timeout: 2000 }).trim();
      // Sem a pasta configurada, o xdg-user-dir responde a própria home.
      if (r && path.isAbsolute(r) && path.resolve(r) !== path.resolve(home)) return r;
    }
    if (plataforma === 'win32') {
      const r = execFileSync(
        'reg',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', '{374DE290-123F-4565-9164-39C4925E467B}'],
        { encoding: 'utf8', timeout: 3000, windowsHide: true },
      );
      const m = /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(r);
      if (m) {
        const valor = m[1].trim().replace(/%([^%]+)%/g, (_, nome: string) => env[nome] ?? env[nome.toUpperCase()] ?? `%${nome}%`);
        if (path.isAbsolute(valor) && !valor.includes('%')) return valor;
      }
    }
  } catch {
    // Sem xdg-user-dir ou sem acesso ao registro: o padrão.
  }
  return padrao;
}

const CHAVE_FEITO = 'downloads.movidos';
// Arquivos que não deu para mover numa abertura (preso no Windows, sem espaço):
// tentados de novo na próxima, até sair tudo. [origem, destino].
const CHAVE_RESTOS = 'downloads.restos';

/** Move um arquivo sem sobrescrever. Devolve onde ele ficou, ou null se falhou. */
function moverArquivo(origem: string, destino: string): string | null {
  try {
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    if (fs.existsSync(destino)) {
      // O mesmo arquivo já está lá (uma tentativa anterior copiou e não apagou): fica
      // o de lá e o antigo sai. Outro tamanho é outro arquivo: o nosso vai como "(2)".
      if (fs.statSync(destino).size === fs.statSync(origem).size) {
        fs.rmSync(origem, { force: true });
        return destino;
      }
      const ext = path.extname(destino);
      const base = destino.slice(0, destino.length - ext.length);
      for (let n = 2; fs.existsSync(destino); n++) destino = `${base} (${n})${ext}`;
    }
    try {
      fs.renameSync(origem, destino);
    } catch {
      // Outro disco: copia para um nome provisório e só então troca, para uma
      // cópia interrompida nunca ficar com o nome de verdade.
      const provisorio = `${destino}.movendo`;
      fs.copyFileSync(origem, provisorio);
      fs.renameSync(provisorio, destino);
      fs.rmSync(origem, { force: true });
    }
    return destino;
  } catch (err) {
    console.error(`Não deu para mover ${origem}:`, err);
    return null;
  }
}

/** Junta `de` em `para`, arquivo a arquivo. Anota em `mapa` o que foi, em `restos` o que falhou. */
function juntar(de: string, para: string, mapa: Map<string, string>, restos: Array<[string, string]>): void {
  for (const e of fs.readdirSync(de, { withFileTypes: true })) {
    const origem = path.join(de, e.name);
    const destino = path.join(para, e.name);
    if (e.isDirectory()) {
      juntar(origem, destino, mapa, restos);
      continue;
    }
    if (!e.isFile()) continue;
    if (e.name === '.DS_Store') {
      fs.rmSync(origem, { force: true });
      continue;
    }
    const foi = moverArquivo(origem, destino);
    if (foi) mapa.set(origem, foi);
    else restos.push([origem, destino]);
  }
  apagarSeVazia(de);
}

function apagarSeVazia(dir: string): void {
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    /* ignora */
  }
}

const mesmoDisco = (a: string, b: string) => {
  try {
    return fs.statSync(a).dev === fs.statSync(b).dev;
  } catch {
    return true;
  }
};

/**
 * Uma vez: o que foi baixado na pasta antiga (o padrão ~/.astroflix/downloads ou a
 * que a pessoa escolheu) vai para a pasta Downloads, e o banco passa a apontar para
 * lá. Antes do buildApp, que retoma os downloads: nada está escrevendo nessas
 * pastas ainda.
 *
 * - Cada curso ganha uma pasta nova em Downloads: se já existe uma com o mesmo nome
 *   (a pessoa extraiu o zip do curso ali), vai como "Nome (2)". Juntar com a dela
 *   faria "Remover download" apagar arquivos que não são do app.
 * - A pasta escolhida noutro disco não é copiada (centenas de GB, com o app
 *   travado na abertura): vira uma pasta conectada, onde o app só acrescenta.
 * - Só se dá por feito quando tudo saiu; o que falhou é tentado de novo depois.
 */
export function moverDownloadsParaPadrao(
  db: Db,
  config: AppConfig,
  antigas: string[],
  // Cada mudança de pasta tem a sua chave: a de 'downloads.movidos' (para a pasta do
  // sistema) já está gravada em quem passou por ela.
  chaveFeito = CHAVE_FEITO,
  // A pasta Downloads do sistema nunca é apagada, nem vazia.
  apagarAntigasVazias = true,
): void {
  if (db.prepare('SELECT 1 FROM settings WHERE key=?').get(chaveFeito)) return;
  const nova = config.downloadsDir;
  const lerChave = (k: string) => (db.prepare('SELECT value FROM settings WHERE key=?').get(k) as { value: string } | undefined)?.value;
  const gravar = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const escolhida = lerChave('armazenamento.pasta');
  const atualizarBaixado = db.prepare('UPDATE baixados SET arquivo=? WHERE arquivo=?');
  const restos: Array<[string, string]> = [];
  let falhou = false;

  // O que ficou de uma abertura anterior.
  try {
    for (const [de, para] of JSON.parse(lerChave(CHAVE_RESTOS) ?? '[]') as Array<[string, string]>) {
      if (!fs.existsSync(de)) continue;
      const foi = moverArquivo(de, para);
      if (foi) {
        atualizarBaixado.run(foi, de);
        apagarSeVazia(path.dirname(de));
      } else restos.push([de, para]);
    }
  } catch {
    /* chave estragada: o que ficou lá não conta mais como baixado */
  }

  const raizes = [escolhida, ...antigas].filter((r): r is string => !!r).map((r) => path.resolve(r));
  const pastas = db.prepare('SELECT course_id, raiz, pasta FROM pastas_baixadas WHERE conectada=0').all() as Array<{
    course_id: string;
    raiz: string;
    pasta: string;
  }>;
  const usada = db.prepare('SELECT 1 FROM pastas_baixadas WHERE raiz=? AND lower(pasta)=lower(?)');
  for (const p of pastas) {
    if (path.resolve(p.raiz) === path.resolve(nova) || !raizes.includes(path.resolve(p.raiz))) continue;
    try {
      if (fs.existsSync(p.pasta) && !mesmoDisco(p.pasta, nova)) {
        db.prepare('UPDATE pastas_baixadas SET conectada=1 WHERE course_id=?').run(p.course_id);
        continue;
      }
      let destino = path.join(nova, path.basename(p.pasta));
      for (let n = 2; fs.existsSync(destino) || usada.get(nova, destino); n++) destino = path.join(nova, `${path.basename(p.pasta)} (${n})`);
      const mapa = new Map<string, string>();
      if (fs.existsSync(p.pasta)) {
        // Sem permissão (macOS) ou sem a pasta Downloads: falha aqui, antes de mexer em
        // qualquer coisa, e o curso fica como estava até a próxima abertura.
        fs.mkdirSync(destino, { recursive: true });
        juntar(p.pasta, destino, mapa, restos);
      }
      transaction(db, () => {
        for (const [de, para] of mapa) atualizarBaixado.run(para, de);
        db.prepare('UPDATE pastas_baixadas SET raiz=?, pasta=? WHERE course_id=?').run(nova, destino, p.course_id);
      });
    } catch (err) {
      falhou = true;
      console.error(`Não deu para mover os downloads do curso ${p.course_id}:`, err);
    }
  }
  gravar.run(CHAVE_RESTOS, JSON.stringify(restos));
  if (falhou || restos.length) return;
  db.prepare(`DELETE FROM settings WHERE key IN ('armazenamento.pasta', '${CHAVE_RESTOS}')`).run();
  gravar.run(chaveFeito, new Date().toISOString());
  // A pasta padrão antiga, vazia, sai (a escolhida pela pessoa, mesmo vazia, fica).
  if (apagarAntigasVazias) for (const a of antigas) apagarSeVazia(a);
}
