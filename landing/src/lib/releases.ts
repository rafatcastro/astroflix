import { RELEASES_API_URL, RELEASES_URL } from '../config';

export type Plataforma = 'mac' | 'windows' | 'linux' | 'outra';

export interface LinksDownload {
  versao: string | null;
  macArm: string;
  macIntel: string;
  windows: string;
  linuxAppImage: string;
  linuxDeb: string;
}

export const LINKS_PADRAO: LinksDownload = {
  versao: null,
  macArm: RELEASES_URL,
  macIntel: RELEASES_URL,
  windows: RELEASES_URL,
  linuxAppImage: RELEASES_URL,
  linuxDeb: RELEASES_URL,
};

export function detectarPlataforma(): Plataforma {
  if (typeof navigator === 'undefined') return 'outra';
  const ua = `${navigator.userAgent} ${navigator.platform}`.toLowerCase();
  if (ua.includes('mac')) return 'mac';
  if (ua.includes('win')) return 'windows';
  if (ua.includes('linux') && !ua.includes('android')) return 'linux';
  return 'outra';
}

export function rotuloPrincipal(plataforma: Plataforma): string {
  switch (plataforma) {
    case 'mac':
      return 'Baixar para macOS';
    case 'windows':
      return 'Baixar para Windows';
    case 'linux':
      return 'Baixar para Linux';
    default:
      return 'Baixar o Astroflix';
  }
}

export function linkPrincipal(plataforma: Plataforma, links: LinksDownload): string {
  switch (plataforma) {
    case 'mac':
      return links.macArm;
    case 'windows':
      return links.windows;
    case 'linux':
      return links.linuxAppImage;
    default:
      return RELEASES_URL;
  }
}

interface GithubAsset {
  name: string;
  browser_download_url: string;
}

interface GithubRelease {
  tag_name?: string;
  assets?: GithubAsset[];
}

// Busca os instaladores da última release publicada. Se o GitHub limitar a API
// ou não houver rede, todos os botões já apontam para /releases/latest.
export async function buscarUltimaRelease(signal?: AbortSignal): Promise<LinksDownload> {
  const res = await fetch(RELEASES_API_URL, {
    headers: { Accept: 'application/vnd.github+json' },
    signal,
  });
  if (!res.ok) return LINKS_PADRAO;

  const data = (await res.json()) as GithubRelease;
  const assets = data.assets ?? [];

  const achar = (teste: (nome: string) => boolean) =>
    assets.find((a) => teste(a.name.toLowerCase()))?.browser_download_url ?? RELEASES_URL;

  return {
    versao: data.tag_name ?? null,
    macArm: achar((n) => n.endsWith('.dmg') && (n.includes('aarch64') || n.includes('arm64'))),
    macIntel: achar((n) => n.endsWith('.dmg') && (n.includes('x64') || n.includes('x86_64'))),
    windows: achar((n) => n.endsWith('-setup.exe') || n.endsWith('.exe') || n.endsWith('.msi')),
    linuxAppImage: achar((n) => n.endsWith('.appimage')),
    linuxDeb: achar((n) => n.endsWith('.deb')),
  };
}
