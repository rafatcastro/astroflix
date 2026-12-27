import type { EstadoDownload } from './drive/baixar';
import type { EstadoImportacao } from './links/importar';

// O resumo dos downloads para a barra de menus do macOS (desktop/src-tauri/src/lib.rs).
// Quem escreve os textos é o servidor: a casca só os mostra e devolve as ações
// pela entrada padrão (ver `acaoDaCasca` em app.ts). Vai pela saída padrão, e não
// pela janela, para continuar atualizando com a janela fechada.

export type AcaoDownload = 'pausar' | 'continuar' | 'priorizar' | 'dispensar';

export interface ResumoDownloads {
  /** O texto na barra de menus ("↓ 31%"); vazio = sem item. */
  titulo: string;
  /** A primeira linha do menu ("Baixando 1 curso · 2,1 MB/s"). */
  cabecalho: string;
  /** A pasta de downloads, para "Abrir a pasta de downloads". */
  pasta: string;
  itens: Array<{ id: string; texto: string; acoes: AcaoDownload[] }>;
}

function bytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toLocaleString('pt-BR', { maximumFractionDigits: i >= 2 ? 1 : 0 })} ${u[i]}`;
}

const pct = (feitos: number, total: number) => (total > 0 ? Math.min(100, Math.floor((feitos / total) * 100)) : 0);
// O menu do macOS não quebra linha: título longo empurra o resto para fora.
const curto = (t: string) => (t.length > 42 ? `${t.slice(0, 41)}…` : t);

export function resumirDownloads(
  cursos: EstadoDownload[],
  links: Array<{ titulo: string; estado: EstadoImportacao }>,
  pasta: string,
): ResumoDownloads {
  const itens: ResumoDownloads['itens'] = [];
  let posicao = 0;
  for (const e of cursos) {
    const p = pct(e.bytesFeitos, e.bytesTotal) || pct(e.feitos, e.total);
    let detalhe: string;
    const acoes: AcaoDownload[] = [];
    if (e.ativo && !e.naFila) {
      detalhe = `${p}%${e.velocidade ? ` · ${bytes(e.velocidade)}/s` : ''}`;
      acoes.push('pausar');
    } else if (e.naFila) {
      detalhe = `na fila (${++posicao}º) · ${p}%`;
      acoes.push('priorizar', 'pausar');
    } else if (e.cancelado) {
      detalhe = `pausado · ${p}%`;
      acoes.push('continuar', 'priorizar', 'dispensar');
    } else {
      detalhe = e.tentarEm ? `tentando de novo · ${p}%` : `parou · ${p}%`;
      acoes.push('continuar', 'priorizar', 'dispensar');
    }
    itens.push({ id: e.courseId, texto: `${curto(e.titulo)} — ${detalhe}`, acoes });
  }
  for (const l of links) {
    const atual = l.estado.atual?.pct != null ? ` (${Math.round(l.estado.atual.pct)}%)` : '';
    itens.push({ id: '', texto: `${curto(l.titulo)} — vídeo ${Math.min(l.estado.feitos + 1, l.estado.total)} de ${l.estado.total}${atual}`, acoes: [] });
  }

  const ativos = cursos.filter((e) => e.ativo && !e.naFila);
  const velocidade = ativos.reduce((s, e) => s + (e.velocidade ?? 0), 0);
  const andando = ativos.length + links.length;
  let titulo = '';
  if (itens.length) {
    const principal = ativos[0];
    if (principal) titulo = `↓ ${pct(principal.bytesFeitos, principal.bytesTotal) || pct(principal.feitos, principal.total)}%`;
    else if (links.length) titulo = '↓';
    else titulo = '⏸';
  }
  const cabecalho = andando
    ? `Baixando ${andando} curso${andando === 1 ? '' : 's'}${velocidade > 0 ? ` · ${bytes(velocidade)}/s` : ''}`
    : 'Nenhum download em andamento';
  return { titulo, cabecalho, pasta, itens };
}
