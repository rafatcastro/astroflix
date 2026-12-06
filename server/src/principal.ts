// A entrada do executável (o sidecar do app). O mesmo binário tem dois papéis: o
// servidor do app, ou o host de native messaging que o navegador abre para a
// extensão baixar um vídeo com o yt-dlp (ver host-nativo.ts). A decisão vem antes
// de carregar o servidor: o host não pode abrir o banco nem escrever no stdout.
// Primeiro import de todos, como no index.ts: o host também puxa o node:sqlite (pela pasta Downloads).
import './quiet';
import { ehHostNativo, rodarHostNativo } from './host-nativo';

if (ehHostNativo(process.argv.slice(2))) rodarHostNativo();
else void import('./index');
