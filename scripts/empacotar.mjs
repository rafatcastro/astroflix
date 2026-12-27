#!/usr/bin/env node
// Junta o servidor inteiro — código, dependências e a interface embutida — num
// único dist/astroflix.cjs.
//
// É esse arquivo que, mais adiante, vira o
// executável único (o sidecar do app desktop). Nada de node_modules no
// destino, nada de compilar na instalação.
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const raiz = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const saida = path.join(raiz, 'dist', 'astroflix.cjs');

// Limpa a pasta antes: sobra de um build anterior (outro formato, outro nome)
// seria publicada junto e dobraria o download sem servir para nada.
fs.rmSync(path.dirname(saida), { recursive: true, force: true });

const resultado = await esbuild.build({
  // principal.ts escolhe entre o servidor (index.ts) e o host da extensão (host-nativo.ts).
  entryPoints: [path.join(raiz, 'server', 'src', 'principal.ts')],
  outfile: saida,
  bundle: true,
  platform: 'node',
  target: 'node22',
  // CommonJS, e não ESM, por dois motivos que se somam: o Node SEA (o executável
  // único) só aceita CommonJS como entrada, e em CommonJS o require é nativo —
  // então o Fastify e suas dependências, que são CJS e chamam require em tempo
  // de execução, funcionam sem nenhuma gambiarra.
  format: 'cjs',
  // Shebang: faz o arquivo ser executável direto, que é o que o campo "bin" do
  // npm espera.
  banner: { js: '#!/usr/bin/env node' },
  // Em CommonJS não existe import.meta.url; __filename é o equivalente e mantém
  // o createRequire válido no ramo que o bundle não usa.
  define: { 'import.meta.url': '__filename' },
  // Sem minificar: quando alguém for investigar um problema, vai ler ISTO. O
  // ganho de tamanho não compensa perder a pista.
  minify: false,
  metafile: true,
  logLevel: 'info',
});

fs.chmodSync(saida, 0o755);

const tamanho = fs.statSync(saida).size;
const web = fs.existsSync(path.join(raiz, 'web', 'dist'));
console.log(`\ndist/astroflix.cjs — ${(tamanho / 1024 / 1024).toFixed(2)} MB${web ? '' : '  (ATENÇÃO: sem a interface embutida)'}`);

// Um require() que o esbuild não conseguiu resolver vira erro só em produção,
// na máquina de outra pessoa. Melhor descobrir aqui.
const externos = Object.keys(resultado.metafile.inputs).filter((f) => f.includes('node_modules'));
console.log(`empacotou ${Object.keys(resultado.metafile.inputs).length} arquivos (${externos.length} de dependências)`);
