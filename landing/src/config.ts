// Ponto único das URLs do repositório para `pnpm run repo` manter tudo sincronizado.
export const REPO_URL = 'https://github.com/rafatcastro/astroflix';
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
export const PRIVACY_URL = `${REPO_URL}/blob/main/PRIVACY.md`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;
export const ORIGEM_URL = 'https://github.com/OnaitsirC-MiromA/learnflix-v2';

const slug = REPO_URL.replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
export const RELEASES_API_URL = `https://api.github.com/repos/${slug}/releases/latest`;
