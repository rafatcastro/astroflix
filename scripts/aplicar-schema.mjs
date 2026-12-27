// pnpm run schema: aplica supabase/schema.sql no banco do projeto (idempotente; rodar
// de novo a cada tabela ou função nova). A senha do banco fica em .env.local
// (ignorado pelo git), em SUPABASE_DB_PASSWORD; o endereço sai da URL do projeto em
// .supabase.local.json. Na primeira vez o script descobre a região do pooler (a
// conexão direta do Supabase é só IPv6) e grava SUPABASE_DB_URL em .env.local.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arquivoEnv = path.join(raiz, '.env.local');

function lerEnv() {
  if (!fs.existsSync(arquivoEnv)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(arquivoEnv, 'utf8')
      .split('\n')
      .map((l) => /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(l))
      .filter(Boolean)
      .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]),
  );
}
function gravarEnv(chave, valor) {
  let texto = fs.existsSync(arquivoEnv) ? fs.readFileSync(arquivoEnv, 'utf8') : '';
  const linha = `${chave}=${valor}`;
  texto = new RegExp(`^${chave}=.*$`, 'm').test(texto) ? texto.replace(new RegExp(`^${chave}=.*$`, 'm'), linha) : `${texto ? texto.replace(/\n?$/, '\n') : ''}${linha}\n`;
  fs.writeFileSync(arquivoEnv, texto, { mode: 0o600 });
}

const env = { ...lerEnv(), ...process.env };
const projeto = (() => {
  try {
    const url = JSON.parse(fs.readFileSync(path.join(raiz, '.supabase.local.json'), 'utf8')).url;
    return new URL(url).hostname.split('.')[0];
  } catch {
    return env.SUPABASE_URL ? new URL(env.SUPABASE_URL).hostname.split('.')[0] : null;
  }
})();

if (spawnSync('psql', ['--version']).status !== 0) {
  console.error('Falta o psql: brew install libpq && brew link --force libpq');
  process.exit(1);
}

const roda = (url, args) => spawnSync('psql', [url, '-v', 'ON_ERROR_STOP=1', ...args], { encoding: 'utf8', timeout: 20_000 });

let url = env.SUPABASE_DB_URL;
if (!url) {
  const senha = env.SUPABASE_DB_PASSWORD;
  if (!senha || !projeto) {
    if (!fs.existsSync(arquivoEnv) || !('SUPABASE_DB_PASSWORD' in lerEnv())) gravarEnv('SUPABASE_DB_PASSWORD', '');
    console.error(
      `Falta a senha do banco em .env.local (SUPABASE_DB_PASSWORD=...).\n` +
        `Gere uma em https://supabase.com/dashboard/project/${projeto ?? '<projeto>'}/database/settings → "Reset database password"\n` +
        `(não afeta o app: ele usa a chave publishable, não a senha).`,
    );
    process.exit(1);
  }
  const regioes = ['sa-east-1', 'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'eu-central-1', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-north-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2', 'ap-south-1', 'ca-central-1'];
  const candidatos = regioes.flatMap((r) => ['aws-0', 'aws-1'].map((c) => `postgresql://postgres.${projeto}:${encodeURIComponent(senha)}@${c}-${r}.pooler.supabase.com:5432/postgres`));
  console.log('Procurando o pooler do projeto…');
  let erroSenha = false;
  for (const c of candidatos) {
    const r = roda(c, ['-c', 'select 1']);
    if (r.status === 0) {
      url = c;
      break;
    }
    if (/password authentication failed/i.test(r.stderr)) {
      erroSenha = true;
      break;
    }
  }
  if (!url) {
    console.error(erroSenha ? 'Senha do banco errada (SUPABASE_DB_PASSWORD em .env.local).' : 'Não achei o pooler. Ponha SUPABASE_DB_URL em .env.local (Supabase → Connect → Session pooler).');
    process.exit(1);
  }
  gravarEnv('SUPABASE_DB_URL', url);
}

const r = roda(url, ['-q', '-f', path.join(raiz, 'supabase', 'schema.sql')]);
process.stdout.write(r.stdout ?? '');
if (r.status !== 0) {
  console.error(r.stderr || r.error?.message);
  process.exit(1);
}
console.log('schema.sql aplicado.');
