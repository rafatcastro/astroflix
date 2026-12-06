// Depois do `vite build --mode firefox`: empacota dist-firefox/ em
// astroflix-firefox.zip (o que se manda ao addons.mozilla.org para assinar, ou se
// instala no Firefox Developer Edition/Nightly) e põe na pasta a chave do app
// desta máquina (astroflix.json, a mesma que o app grava na extensão do Chrome),
// para o popup conectar sozinho quando carregada pelo about:debugging. A chave
// nunca entra no zip: ele pode ir para fora desta máquina.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const aqui = path.dirname(new URL(import.meta.url).pathname);
const dist = path.join(aqui, 'dist-firefox');
const zip = path.join(aqui, 'astroflix-firefox.zip');

fs.rmSync(zip, { force: true });
execFileSync('zip', ['-qr', zip, '.', '-x', 'astroflix.json', '.DS_Store'], { cwd: dist });

const dados = process.env.DATA_DIR ?? (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? '', 'Astroflix') : path.join(os.homedir(), '.astroflix'));
const chave = path.join(dados, 'extensao', 'astroflix.json');
if (fs.existsSync(chave)) fs.copyFileSync(chave, path.join(dist, 'astroflix.json'));
else console.warn('Sem a chave do app (abra o Astroflix uma vez): a extensão do Firefox não vai conectar sozinha.');

console.log(`Firefox: ${path.relative(process.cwd(), dist)}/ (about:debugging → Carregar extensão temporária → manifest.json)`);
console.log(`         ${path.relative(process.cwd(), zip)} (para assinar no addons.mozilla.org ou instalar no Developer Edition)`);
