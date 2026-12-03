import path from 'node:path';
import { VIDEO_EXTS } from '../scan/derive';
import type { ArquivoDrive, ClienteDrive } from './api';
import { FalhaDrive } from './tipos';

// A pasta espelho: ao importar uma pasta grande do Drive, a pessoa arruma antes o
// que é curso, módulo e o que fica de fora, e o app monta no Drive dela
// `Astroflix/<Categoria>/<Curso>/<Módulo>/…` com atalhos para os arquivos originais.
// O curso passa a ler o espelho: o walk usa o nome do atalho e o id do alvo, então os
// nomes que ela deu viram os módulos do app e o vídeo continua vindo do original.
// Escopo drive.file: o app só escreve no que ele mesmo criou; os originais nunca são
// tocados (mover os arquivos dela pediria o escopo "drive" inteiro, restrito, e só
// serviria aos que ela mesma enviou).
//
// Toda pasta e atalho criados levam `appProperties.astroflixOrigem` = id do original.
// É por ele que aplicar de novo (o app fechou no meio) acha o que já existe em vez de
// duplicar, e que o re-escaneio acha os arquivos novos da origem.

const PASTA = 'application/vnd.google-apps.folder';
const ATALHO = 'application/vnd.google-apps.shortcut';
const SIMULTANEAS = 6;

const K_RAIZ = 'astroflixRaiz';
const K_CATEGORIA = 'astroflixCategoria';
const K_CURSO = 'astroflixCurso';
const K_ORIGEM = 'astroflixOrigem';

export interface ArquivoOrigem {
  id: string; // o alvo, quando é atalho
  nome: string;
  bytes: number;
  video: boolean;
}

export interface PastaOrigem {
  id: string;
  nome: string;
  arquivos: ArquivoOrigem[];
  pastas: string[];
}

export interface NoPrevia {
  id: string;
  nome: string;
  /** Só os diretos desta pasta: a interface soma a subárvore. */
  videos: number;
  outros: number;
  bytes: number;
  filhos: NoPrevia[];
}

const aspas = (v: string) => v.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const ordemNatural = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });

function limitador(n: number) {
  let ativas = 0;
  const fila: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (ativas >= n) await new Promise<void>((ok) => fila.push(ok));
    else ativas++;
    try {
      return await fn();
    } finally {
      const proximo = fila.shift();
      if (proximo) proximo();
      else ativas--;
    }
  };
}

// O que entra no espelho: arquivos "de verdade" (Docs, Planilhas e afins o walk
// também ignora) e pastas, seguindo atalhos.
function classificar(f: ArquivoDrive): { tipo: 'pasta' | 'arquivo'; id: string } | null {
  if (f.name.startsWith('.')) return null;
  const mime = f.mimeType === ATALHO ? f.shortcutDetails?.targetMimeType : f.mimeType;
  const id = f.mimeType === ATALHO ? f.shortcutDetails?.targetId : f.id;
  if (!mime || !id) return null;
  if (mime === PASTA) return { tipo: 'pasta', id };
  if (mime.startsWith('application/vnd.google-apps.')) return null;
  return { tipo: 'arquivo', id };
}

/**
 * Lê só a árvore da pasta (uma listagem por pasta, 6 por vez), sem buscar os alvos dos
 * atalhos: a pré-visualização precisa das pastas e das contagens, não de metadados.
 */
export async function lerArvore(
  cliente: ClienteDrive,
  raizId: string,
  aoAvancar?: (pastasLidas: number) => void,
): Promise<{ arvore: NoPrevia; pastas: Map<string, PastaOrigem> }> {
  const raiz = await cliente.getArquivo(raizId);
  if (raiz.mimeType !== PASTA) throw new FalhaDrive('nao-e-pasta');

  const pastas = new Map<string, PastaOrigem>();
  const limitar = limitador(SIMULTANEAS);
  // Atalho para um ancestral faria a leitura não terminar: cada pasta, uma vez.
  const vistas = new Set<string>([raiz.id]);

  const ler = async (id: string, nome: string): Promise<void> => {
    const filhos = await limitar(() => cliente.listarFilhos(id));
    const pasta: PastaOrigem = { id, nome, arquivos: [], pastas: [] };
    const subs: Array<{ id: string; nome: string }> = [];
    for (const f of filhos) {
      const c = classificar(f);
      if (!c) continue;
      if (c.tipo === 'pasta') {
        if (vistas.has(c.id)) continue;
        vistas.add(c.id);
        subs.push({ id: c.id, nome: f.name });
      } else {
        pasta.arquivos.push({
          id: c.id,
          nome: f.name,
          bytes: Number(f.size ?? 0),
          video: VIDEO_EXTS.has(path.extname(f.name).toLowerCase()),
        });
      }
    }
    subs.sort((a, b) => ordemNatural.compare(a.nome, b.nome));
    pasta.arquivos.sort((a, b) => ordemNatural.compare(a.nome, b.nome));
    pasta.pastas = subs.map((s) => s.id);
    pastas.set(id, pasta);
    aoAvancar?.(pastas.size);
    await Promise.all(subs.map((s) => ler(s.id, s.nome)));
  };
  await ler(raiz.id, raiz.name);

  const montar = (id: string): NoPrevia => {
    const p = pastas.get(id)!;
    const videos = p.arquivos.filter((a) => a.video).length;
    return {
      id,
      nome: p.nome,
      videos,
      outros: p.arquivos.length - videos,
      bytes: p.arquivos.reduce((s, a) => s + a.bytes, 0),
      filhos: p.pastas.filter((s) => pastas.has(s)).map(montar),
    };
  };
  return { arvore: montar(raiz.id), pastas };
}

export interface PlanoCurso {
  origemId: string;
  nome: string;
  categoria: { id: string; nome: string };
}

export interface PlanoEspelho {
  cursos: PlanoCurso[];
  /** Nome novo de qualquer pasta (módulo), pelo id do original. */
  nomes: Map<string, string>;
  /** Pastas dentro de um curso que ficam de fora (com tudo o que há nelas). */
  excluidos: Set<string>;
}

async function primeiro(cliente: ClienteDrive, q: string): Promise<ArquivoDrive | null> {
  return (await cliente.listarComMarcas(`${q} and trashed=false`))[0] ?? null;
}

async function acharRaiz(cliente: ClienteDrive, criar: boolean): Promise<string | null> {
  const ja = await primeiro(cliente, `appProperties has { key='${K_RAIZ}' and value='1' } and mimeType='${PASTA}'`);
  if (ja) return ja.id;
  if (!criar) return null;
  return (await cliente.criarPasta('Astroflix', null, { [K_RAIZ]: '1' })).id;
}

async function acharCategoria(
  cliente: ClienteDrive,
  raiz: string,
  categoria: { id: string; nome: string },
  criar: boolean,
): Promise<string | null> {
  const ja = await primeiro(
    cliente,
    `'${raiz}' in parents and appProperties has { key='${K_CATEGORIA}' and value='${aspas(categoria.id)}' }`,
  );
  if (ja) {
    if (ja.name !== categoria.nome) await cliente.renomear(ja.id, categoria.nome);
    return ja.id;
  }
  if (!criar) return null;
  return (await cliente.criarPasta(categoria.nome, raiz, { [K_CATEGORIA]: categoria.id })).id;
}

function contar(pastas: Map<string, PastaOrigem>, id: string, excluidos: Set<string>): number {
  const p = pastas.get(id);
  if (!p) return 0;
  return p.arquivos.length + p.pastas.filter((s) => !excluidos.has(s)).reduce((n, s) => n + 1 + contar(pastas, s, excluidos), 0);
}

/**
 * Monta o espelho de cada curso do plano. Idempotente: o que já existe (achado pela
 * marca de origem) é renomeado se preciso e reaproveitado. Devolve a pasta espelho de
 * cada curso, na ordem do plano.
 */
export async function aplicarEspelho(
  cliente: ClienteDrive,
  pastas: Map<string, PastaOrigem>,
  plano: PlanoEspelho,
  aoAvancar?: (feitos: number, total: number) => void,
): Promise<Array<{ origemId: string; espelhoId: string; categoriaId: string }>> {
  const limitar = limitador(SIMULTANEAS);
  const total = plano.cursos.reduce((n, c) => n + 1 + contar(pastas, c.origemId, plano.excluidos), 0);
  let feitos = 0;
  const avancar = () => aoAvancar?.(++feitos, total);
  aoAvancar?.(0, total);

  const raiz = (await acharRaiz(cliente, true))!;
  const categorias = new Map<string, Promise<string>>();
  const categoriaDe = (c: PlanoCurso['categoria']) => {
    let p = categorias.get(c.id);
    if (!p) {
      p = acharCategoria(cliente, raiz, c, true).then((id) => id!);
      categorias.set(c.id, p);
    }
    return p;
  };

  const espelharPasta = async (origemId: string, espelhoId: string): Promise<void> => {
    const origem = pastas.get(origemId);
    if (!origem) return;
    const existentes = new Map<string, ArquivoDrive>();
    for (const f of await limitar(() => cliente.listarComMarcas(`'${espelhoId}' in parents and trashed=false`))) {
      const o = f.appProperties?.[K_ORIGEM];
      if (o) existentes.set(o, f);
    }
    const trabalhos: Promise<void>[] = [];
    for (const a of origem.arquivos) {
      trabalhos.push(
        (async () => {
          const ja = existentes.get(a.id);
          if (!ja) await limitar(() => cliente.criarAtalho(a.nome, a.id, espelhoId, { [K_ORIGEM]: a.id }));
          avancar();
        })(),
      );
    }
    for (const sub of origem.pastas) {
      if (plano.excluidos.has(sub)) continue;
      const nome = plano.nomes.get(sub)?.trim() || pastas.get(sub)?.nome || 'Pasta';
      trabalhos.push(
        (async () => {
          const ja = existentes.get(sub);
          let id: string;
          if (ja && ja.mimeType === PASTA) {
            id = ja.id;
            if (ja.name !== nome) await limitar(() => cliente.renomear(id, nome));
          } else {
            id = (await limitar(() => cliente.criarPasta(nome, espelhoId, { [K_ORIGEM]: sub }))).id;
          }
          avancar();
          await espelharPasta(sub, id);
        })(),
      );
    }
    await Promise.all(trabalhos);
  };

  const saida: Array<{ origemId: string; espelhoId: string; categoriaId: string }> = [];
  // Um curso por vez: a barra anda em ordem e uma falha não deixa vários pela metade.
  for (const c of plano.cursos) {
    const categoria = await categoriaDe(c.categoria);
    const ja = await primeiro(cliente, `appProperties has { key='${K_CURSO}' and value='${aspas(c.origemId)}' } and mimeType='${PASTA}'`);
    let espelhoId: string;
    if (ja) {
      espelhoId = ja.id;
      if (!ja.parents?.includes(categoria)) await cliente.mover(espelhoId, categoria);
      if (ja.name !== c.nome) await cliente.renomear(espelhoId, c.nome);
    } else {
      espelhoId = (await cliente.criarPasta(c.nome, categoria, { [K_CURSO]: c.origemId, [K_ORIGEM]: c.origemId })).id;
    }
    avancar();
    await espelharPasta(c.origemId, espelhoId);
    saida.push({ origemId: c.origemId, espelhoId, categoriaId: c.categoria.id });
  }
  return saida;
}

/** A pasta do curso é um espelho (criado pelo app)? Devolve o id do original. */
export async function origemDoEspelho(cliente: ClienteDrive, pastaId: string): Promise<string | null> {
  const p = await cliente.getArquivo(pastaId);
  return p.appProperties?.[K_CURSO] ?? null;
}

/**
 * Arquivo novo numa pasta original que já tem espelho ganha o atalho dele. Subpasta
 * nova na origem não entra sozinha: o app não guarda o que a pessoa deixou de fora, e
 * trazer uma pasta que ela excluiu seria pior que pedir para organizar de novo.
 */
export async function sincronizarNovos(cliente: ClienteDrive, espelhoId: string, origemId: string): Promise<number> {
  const limitar = limitador(SIMULTANEAS);
  let criados = 0;
  const sincronizar = async (espelho: string, origem: string): Promise<void> => {
    const [noEspelho, naOrigem] = await Promise.all([
      limitar(() => cliente.listarComMarcas(`'${espelho}' in parents and trashed=false`)),
      limitar(() => cliente.listarFilhos(origem)),
    ]);
    const existentes = new Set(noEspelho.map((f) => f.appProperties?.[K_ORIGEM]).filter(Boolean));
    const trabalhos: Promise<unknown>[] = [];
    for (const f of naOrigem) {
      const c = classificar(f);
      if (c?.tipo !== 'arquivo' || existentes.has(c.id)) continue;
      trabalhos.push(
        limitar(() => cliente.criarAtalho(f.name, c.id, espelho, { [K_ORIGEM]: c.id })).then(() => {
          criados++;
        }),
      );
    }
    for (const f of noEspelho) {
      const o = f.appProperties?.[K_ORIGEM];
      if (f.mimeType === PASTA && o) trabalhos.push(sincronizar(f.id, o));
    }
    await Promise.all(trabalhos);
  };
  await sincronizar(espelhoId, origemId);
  return criados;
}

/** O curso mudou de categoria no app: a pasta dele vai para a da categoria nova. */
export async function moverParaCategoria(
  cliente: ClienteDrive,
  espelhoId: string,
  categoria: { id: string; nome: string },
): Promise<void> {
  const raiz = (await acharRaiz(cliente, true))!;
  const destino = (await acharCategoria(cliente, raiz, categoria, true))!;
  await cliente.mover(espelhoId, destino);
}

/** A categoria foi renomeada no app: a pasta dela no espelho também (se existir). */
export async function renomearCategoria(cliente: ClienteDrive, categoria: { id: string; nome: string }): Promise<void> {
  const raiz = await acharRaiz(cliente, false);
  if (raiz) await acharCategoria(cliente, raiz, categoria, false);
}
