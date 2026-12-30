import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import manifest from './manifest.json';

// O CRXJS lê o manifest com os caminhos do código-fonte (src/…) e escreve em dist/
// o manifest com os arquivos gerados. O dist/ é o que vai embutido no app
// (EXTENSAO, por scripts/gerar-bundled.mjs) e gravado em DATA_DIR/extensao.
//
// `vite build --mode firefox` (pnpm build:firefox) gera a mesma extensão para o
// Firefox em dist-firefox/: o Firefox não tem service worker de extensão (o
// background é uma página de eventos, `background.scripts`), exige um id próprio
// (gecko) e o `chrome.*` dele não devolve Promise em todo lugar, então o código
// usa o `browser.*`, que devolve.
//
// `vite build --mode safari` (pnpm build:safari) gera a do Safari em dist-safari/,
// que o empacotar-safari.sh embrulha num app (o Safari só carrega extensão de dentro
// de um app do macOS). O background é página de eventos como no Firefox (o service
// worker do Safari não ouve o webRequest), e saem as permissões que ele não tem:
// `downloads` (o arquivo é entregue pelo <a download>, ver plataforma.ts) e
// `nativeMessaging` (lá ele fala com o app embrulho, não com o host do Astroflix).
export default defineConfig(({ mode }) => {
  const firefox = mode === 'firefox';
  const safari = mode === 'safari';
  const doFirefox = {
    ...manifest,
    background: { scripts: [manifest.background.service_worker], type: 'module' as const },
    browser_specific_settings: {
      gecko: {
        id: 'extensao@astroflix',
        strict_min_version: '128.0',
        // Nada sai do computador da pessoa: a extensão só fala com o app local.
        data_collection_permissions: { required: ['none'] },
      },
    },
  };
  const doSafari = {
    ...manifest,
    background: { scripts: [manifest.background.service_worker], type: 'module' as const, persistent: false },
    permissions: manifest.permissions.filter((p) => p !== 'downloads' && p !== 'nativeMessaging'),
  };
  const doNavegador = firefox ? doFirefox : safari ? doSafari : manifest;
  return {
    // O CRXJS só conhece chrome e firefox; para o Safari, o formato do Firefox
    // (background.scripts) é o que serve.
    plugins: [react(), crx({ manifest: doNavegador as unknown as typeof manifest, browser: firefox || safari ? 'firefox' : 'chrome' })],
    define: firefox || safari ? { chrome: 'browser' } : {},
    build: {
      outDir: firefox ? 'dist-firefox' : safari ? 'dist-safari' : 'dist',
      emptyOutDir: true,
      // Sem minificar: o executeScript manda o texto de cada `func` para a página,
      // e um erro no console da aba fica legível. O tamanho não importa aqui.
      minify: false,
      // As abas do "Baixar direto" de um HLS e do .zip de todas as mídias da página:
      // não estão no manifest, então entram aqui.
      rollupOptions: { input: { baixar: 'src/baixar/index.html', zip: 'src/zip/index.html' } },
    },
  };
});
