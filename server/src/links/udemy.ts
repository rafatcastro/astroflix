import type { Cabecalho } from './pagina';
import type { VideoAchado } from './ytdlp';
import { obterNavegador, type Navegador } from './navegador';

// Curso da Udemy por link. A página do curso é montada por JavaScript e o
// extrator do yt-dlp para a Udemy vive quebrado, mas a própria Udemy tem a API
// que o player usa (api-2.0): o currículo com as seções e as aulas e, por aula,
// os endereços do vídeo. O pedido sai de dentro do Chrome do perfil do Astroflix,
// onde a pessoa entrou na conta pelo "Entrar no site": assim ele vai com os
// cookies dela e já passado pelo Cloudflare, que recusa o fetch do Node.
//
// Aula com DRM (Widevine, a maioria dos cursos novos) não é baixada: fica de fora
// da lista e o log conta quantas. Os endereços do vídeo são assinados e vencem
// em horas, então o item guarda a página da aula e o endereço é pedido de novo
// na hora de baixar cada uma (ver enderecoDaAula).

export const ehUdemy = (link: string): boolean => {
  try {
    return /(^|\.)udemy\.com$/i.test(new URL(link).hostname);
  } catch {
    return false;
  }
};

/** Página de uma aula: ".../course/<slug>/learn/lecture/<id>#curso=<id do curso>". */
const AULA = /^https:\/\/[^/]+\/course\/[^/]+\/learn\/lecture\/(\d+)#curso=(\d+)$/;
export const ehAulaUdemy = (url: string) => AULA.test(url);

function alvoDoLink(link: string): { origem: string; slug: string | null; id: string | null } | null {
  try {
    const u = new URL(link);
    const slug = /^\/course\/([^/]+)/.exec(u.pathname)?.[1] ?? null;
    const id = u.searchParams.get('course_id') ?? u.searchParams.get('courseId');
    if (!slug && !id) return null;
    return { origem: u.origin, slug: slug && slug !== 'course-dashboard-redirect' ? slug : null, id: id && /^\d+$/.test(id) ? id : null };
  } catch {
    return null;
  }
}

// Roda dentro da página (um JSON da própria API, leve, no domínio do curso).
// Os parâmetros entram por JSON.stringify, nunca colados no texto.
const SCRIPT_BASE = `
const tok = (document.cookie.match(/(?:^|; )access_token=([^;]+)/) || [])[1];
const h = { Accept: 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest' };
if (tok) { h.Authorization = 'Bearer ' + tok; h['X-Udemy-Authorization'] = 'Bearer ' + tok; }
const get = async (u) => {
  const r = await fetch(u, { headers: h, credentials: 'include' });
  const t = await r.text();
  let json = null;
  try { json = JSON.parse(t); } catch {}
  return { status: r.status, json };
};`;

const CAMPOS_ASSET = 'asset_type,length,media_sources,stream_urls,media_license_token,course_is_drmed';

function scriptDoCurso(p: { slug: string | null; id: string | null }): string {
  return `(async () => {
${SCRIPT_BASE}
const p = ${JSON.stringify(p)};
const curso = await get('/api-2.0/courses/' + (p.id || p.slug) + '/?fields[course]=id,title');
if (curso.status !== 200 || !curso.json || !curso.json.id) return JSON.stringify({ etapa: 'curso', status: curso.status });
const itens = [];
let prox = '/api-2.0/courses/' + curso.json.id + '/subscriber-curriculum-items/?page_size=200&caching_intent=True'
  + '&fields[lecture]=title,object_index,asset,is_published&fields[chapter]=title,object_index&fields[quiz]=title'
  + '&fields[asset]=${CAMPOS_ASSET}';
while (prox) {
  const r = await get(prox);
  if (r.status !== 200 || !r.json) return JSON.stringify({ etapa: 'curriculo', status: r.status, id: curso.json.id, titulo: curso.json.title });
  itens.push(...(r.json.results || []));
  prox = r.json.next || null;
}
return JSON.stringify({ id: curso.json.id, titulo: curso.json.title, itens });
})()`;
}

function scriptDaAula(cursoId: string, aulaId: string): string {
  return `(async () => {
${SCRIPT_BASE}
const r = await get('/api-2.0/users/me/subscribed-courses/' + ${JSON.stringify(cursoId)} + '/lectures/' + ${JSON.stringify(aulaId)}
  + '/?fields[lecture]=title,asset&fields[asset]=${CAMPOS_ASSET}');
return JSON.stringify({ status: r.status, asset: r.json && r.json.asset });
})()`;
}

interface Asset {
  asset_type?: string;
  length?: number;
  media_sources?: Array<{ type?: string; src?: string; label?: string }> | null;
  stream_urls?: { Video?: Array<{ type?: string; file?: string; label?: string }> } | null;
  media_license_token?: string | null;
  course_is_drmed?: boolean;
}

/**
 * A aula tem DRM? Olha só os tipos das fontes, não os endereços: a extensão manda
 * o currículo sem eles (assinados e longos, estourariam o pedido).
 */
function temDrm(asset: Asset): boolean {
  if (asset.media_license_token) return true;
  const tipos = (asset.media_sources ?? []).map((m) => m.type ?? '');
  if (tipos.some((t) => /mpegurl|video\/mp4/i.test(t)) || (asset.stream_urls?.Video ?? []).length) return false;
  if (tipos.some((t) => /dash/i.test(t))) return true;
  return !!asset.course_is_drmed;
}

/** De onde baixar, na ordem de preferência: o HLS (até 1080p) e os MP4 do maior para o menor. Null = sem vídeo. */
function fontes(asset: Asset): { drm: boolean; urls: string[] } {
  if (asset.media_license_token) return { drm: true, urls: [] };
  const urls: string[] = [];
  for (const m of asset.media_sources ?? []) if (/mpegurl/i.test(m.type ?? '') && m.src) urls.push(m.src);
  const mp4 = [...(asset.stream_urls?.Video ?? []), ...(asset.media_sources ?? []).map((m) => ({ type: m.type, file: m.src, label: m.label }))]
    .filter((v) => /video\/mp4/i.test(v.type ?? '') && v.file)
    .sort((a, b) => (parseInt(b.label ?? '', 10) || 0) - (parseInt(a.label ?? '', 10) || 0));
  for (const v of mp4) if (!urls.includes(v.file!)) urls.push(v.file!);
  // Só o DASH: é o que a Udemy entrega com o Widevine.
  const soDash = !urls.length && (asset.media_sources ?? []).some((m) => /dash/i.test(m.type ?? ''));
  return { drm: soDash || (!urls.length && !!asset.course_is_drmed), urls };
}

async function comNavegador<T>(dataDir: string, fn: (nav: Navegador) => Promise<T>): Promise<T> {
  const usado = await obterNavegador(dataDir);
  if (!usado) throw new Error('sem-navegador');
  try {
    return await fn(usado.nav);
  } finally {
    usado.soltar();
  }
}

export interface CursoUdemy {
  titulo: string | null;
  itens: VideoAchado[];
}

/** Lê o currículo. Erros: sem-navegador, udemy-link, precisa-entrar, udemy-curso, drm, sem-videos. */
export async function lerCursoUdemy(dataDir: string, link: string, signal: AbortSignal, registrar: (msg: string) => void): Promise<CursoUdemy> {
  const alvo = alvoDoLink(link);
  if (!alvo) throw new Error('udemy-link');
  registrar(`udemy: curso ${alvo.slug ?? alvo.id}, lendo pela API no navegador (perfil do Astroflix)…`);
  const bruto = await comNavegador(dataDir, (nav) =>
    nav.avaliar(`${alvo.origem}/api-2.0/contexts/me/?header=True`, scriptDoCurso(alvo), { signal, maxMs: 120_000 }),
  );
  const r = JSON.parse(String(bruto ?? '{}')) as CurriculoBruto & { etapa?: string; status?: number };
  if (r.etapa) {
    registrar(`udemy: a API respondeu ${r.status} em "${r.etapa}"`);
    if (r.status === 401 || r.status === 403) throw new Error('precisa-entrar');
    throw new Error(r.etapa === 'curso' ? 'udemy-curso' : 'precisa-entrar');
  }
  const c = montarCurso(alvo.origem, alvo.slug, r, registrar);
  if (!c.itens.length) throw new Error(c.drm ? 'drm' : 'sem-videos');
  return { titulo: c.titulo, itens: c.itens };
}

/** O currículo como a API devolve (o app pelo Chrome invisível, ou a extensão pelo Chrome da pessoa). */
export interface CurriculoBruto {
  id?: number;
  titulo?: string;
  itens?: Array<{ _class: string; id: number; title?: string; asset?: Asset; is_published?: boolean }>;
}

/** As aulas em vídeo sem DRM, com a seção de cada uma; as outras só são contadas. */
export function montarCurso(
  origem: string,
  slug: string | null,
  r: CurriculoBruto,
  registrar: (msg: string) => void = () => undefined,
): { titulo: string | null; itens: VideoAchado[]; drm: number; outros: number } {
  const itens: VideoAchado[] = [];
  let modulo: string | null = null;
  let drm = 0;
  let outros = 0;
  for (const it of r.itens ?? []) {
    if (it._class === 'chapter') {
      modulo = (it.title ?? '').trim() || null;
      continue;
    }
    if (it._class !== 'lecture') continue;
    if (it.is_published === false) continue;
    const asset = it.asset ?? {};
    if (asset.asset_type && !/video/i.test(asset.asset_type)) {
      outros++;
      continue;
    }
    if (temDrm(asset)) {
      drm++;
      registrar(`udemy: DRM, fica de fora: ${it.title}`);
      continue;
    }
    itens.push({
      url: `${origem}/course/${slug ?? r.id}/learn/lecture/${it.id}#curso=${r.id}`,
      titulo: (it.title ?? '').trim() || `Aula ${it.id}`,
      duracaoSec: asset.length && asset.length > 0 ? Math.round(asset.length) : null,
      modulo,
    });
  }
  registrar(`udemy: "${r.titulo}", ${itens.length} aula(s) em vídeo, ${drm} com DRM (de fora), ${outros} sem vídeo (artigo, quiz…)`);
  return { titulo: r.titulo ?? null, itens, drm, outros };
}

/**
 * O endereço do vídeo da aula, pedido agora (os assinados vencem), e os
 * cabeçalhos para o yt-dlp: os cookies da Udemy (a chave do HLS sai do domínio
 * dela) e o User-Agent do navegador. Null quando a aula não tem vídeo baixável.
 */
export async function enderecoDoNavegadorDoApp(
  dataDir: string,
  url: string,
  signal: AbortSignal,
): Promise<{ urls: string[]; cabecalhos: Cabecalho[]; drm: boolean } | null> {
  const m = AULA.exec(url);
  if (!m) return null;
  const origem = new URL(url).origin;
  return comNavegador(dataDir, async (nav) => {
    const bruto = await nav.avaliar(`${origem}/api-2.0/contexts/me/?header=True`, scriptDaAula(m[2], m[1]), { signal });
    const r = JSON.parse(String(bruto ?? '{}')) as { status?: number; asset?: Asset | null };
    if (r.status === 401 || r.status === 403) throw new Error('A Udemy recusou (sessão vencida?): use "Entrar no site" de novo e "Tentar de novo"');
    if (r.status !== 200 || !r.asset) throw new Error(`a Udemy respondeu ${r.status ?? '?'} ao pedir a aula`);
    const f = fontes(r.asset);
    const cookies = await nav.cookies([origem, 'https://www.udemy.com', 'https://udemy.com']).catch(() => []);
    const cabecalhos: Cabecalho[] = [];
    if (cookies.length) cabecalhos.push({ nome: 'Cookie', valor: cookies.map((c) => `${c.name}=${c.value}`).join('; ') });
    if (nav.userAgent) cabecalhos.push({ nome: 'User-Agent', valor: nav.userAgent });
    return { urls: f.urls, cabecalhos, drm: f.drm };
  });
}

// ---------- A extensão do navegador da pessoa ----------

// O Chrome invisível do app pode tropeçar no anti-robô da Udemy ou ficar sem a
// sessão. A extensão está no Chrome em que a pessoa já assiste à Udemy, logada:
// a cada 30 s ela pergunta ao app quais aulas vêm a seguir (pedidosUdemy, em
// importar.ts), pede o endereço delas à Udemy ali e devolve. O download usa o
// que ela trouxe; sem a extensão por perto, volta ao Chrome invisível.

interface Endereco {
  urls: string[];
  cabecalhos: Cabecalho[];
  drm: boolean;
}
const daExtensao = new Map<string, Endereco & { quando: number }>();
/** Os endereços assinados duram horas; depois disso, pede de novo. */
const VALIDADE_MS = 90 * 60_000;
let contatoDaExtensao = 0;
const queridas = new Set<string>();

export const extensaoPerguntou = () => void (contatoDaExtensao = Date.now());
const extensaoPorPerto = () => Date.now() - contatoDaExtensao < 2 * 60_000;

/** A aula ainda precisa que a extensão traga o endereço. */
export const precisaDeEndereco = (url: string) => {
  const e = daExtensao.get(url);
  return !e || Date.now() - e.quando > VALIDADE_MS;
};
/** As que o download está esperando agora vão primeiro na lista para a extensão. */
export const aulasQueridas = () => [...queridas];

export function guardarDaExtensao(url: string, status: number | null, asset: unknown, cabecalhos: Cabecalho[]): void {
  if (!ehAulaUdemy(url) || status !== 200 || !asset || typeof asset !== 'object') return;
  const f = fontes(asset as Asset);
  daExtensao.set(url, { urls: f.urls, drm: f.drm, cabecalhos, quando: Date.now() });
  queridas.delete(url);
}

/**
 * O endereço da aula para o download: o que a extensão trouxe; se ela está por
 * perto e ainda não trouxe, espera até 75 s (ela pergunta a cada 30 s); senão, o
 * Chrome invisível do app.
 */
export async function enderecoDaAula(
  dataDir: string,
  url: string,
  signal: AbortSignal,
  registrar: (msg: string) => void,
): Promise<Endereco | null> {
  const fresca = () => (precisaDeEndereco(url) ? null : daExtensao.get(url)!);
  let e: Endereco | null = fresca();
  if (!e && extensaoPorPerto()) {
    queridas.add(url);
    registrar('udemy: esperando a extensão do navegador trazer o endereço…');
    const fim = Date.now() + 75_000;
    while (!(e = fresca()) && Date.now() < fim && !signal.aborted) await new Promise((r) => setTimeout(r, 1000));
    queridas.delete(url);
  }
  if (e) {
    registrar('udemy: endereço trazido pela extensão do navegador');
    daExtensao.delete(url);
    return e;
  }
  if (signal.aborted) throw new Error('cancelado');
  registrar('udemy: pedindo o endereço pelo Chrome do app (extensão não respondeu)');
  try {
    return await enderecoDoNavegadorDoApp(dataDir, url, signal);
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    throw new Error(`${m}. Deixe o Chrome aberto com a extensão do Astroflix e use "Tentar de novo"`);
  }
}
