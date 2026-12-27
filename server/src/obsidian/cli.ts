import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// A CLI oficial do Obsidian (Configurações → Geral → CLI). Ela fala com o Obsidian
// aberto; com ele fechado, abriria o app, então quem chama confere `aberto()` antes:
// a sincronização das revisões nunca pode abrir o Obsidian sozinha a cada minuto.
// Erro de uso (nota ou cofre que não existe) sai com código 0 e uma mensagem
// ("Error: …", "Vault not found."), então a saída é conferida aqui.

export interface CliObsidian {
  /** Roda um comando e devolve a saída; falha com a mensagem da CLI. */
  rodar(args: string[]): Promise<string>;
  /** O Obsidian está aberto nesta máquina? */
  aberto(): boolean;
  /** Os cofres que o Obsidian conhece (nome, caminho). */
  cofres(): Promise<Array<{ nome: string; caminho: string }>>;
}

// App aberto pelo Dock não herda o PATH do terminal (o mesmo caso do ffmpeg).
const CANDIDATOS: Record<string, string[]> = {
  darwin: ['/usr/local/bin/obsidian', '/opt/homebrew/bin/obsidian', '/Applications/Obsidian.app/Contents/MacOS/obsidian-cli'],
  linux: ['/usr/local/bin/obsidian', '/usr/bin/obsidian'],
  win32: [],
};

export function acharCli(): string | null {
  const nome = process.platform === 'win32' ? 'obsidian.exe' : 'obsidian';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const p = path.join(dir, nome);
    if (dir && fs.existsSync(p)) return p;
  }
  return (CANDIDATOS[process.platform] ?? []).find((p) => fs.existsSync(p)) ?? null;
}

function obsidianAberto(): boolean {
  if (process.platform === 'win32') {
    const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Obsidian.exe', '/NH'], { encoding: 'utf8', windowsHide: true });
    return /obsidian\.exe/i.test(r.stdout ?? '');
  }
  const r = spawnSync('pgrep', ['-x', process.platform === 'darwin' ? 'Obsidian' : 'obsidian'], { encoding: 'utf8' });
  return r.status === 0;
}

export class FalhaObsidian extends Error {}

export function criarCli(binario: string | null = acharCli()): CliObsidian | null {
  if (!binario) return null;
  const rodar = (args: string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(binario, args, { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (erro, stdout, stderr) => {
        const saida = String(stdout ?? '');
        if (erro) return reject(new FalhaObsidian(String(stderr || erro.message).trim()));
        const t = saida.trim();
        if (/^Error:/i.test(t) || /^Vault not found/i.test(t)) return reject(new FalhaObsidian(t));
        resolve(saida);
      });
    });
  return {
    rodar,
    aberto: obsidianAberto,
    async cofres() {
      const saida = await rodar(['vaults', 'verbose']);
      return saida
        .split('\n')
        .map((l) => l.split('\t'))
        .filter((c) => c.length >= 2 && c[0].trim())
        .map(([nome, caminho]) => ({ nome: nome.trim(), caminho: caminho.trim() }));
    },
  };
}
