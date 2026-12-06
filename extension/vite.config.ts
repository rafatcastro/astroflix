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
export default defineConfig(({ mode }) => {
  const firefox = mode === 'firefox';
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
  return {
    plugins: [react(), crx({ manifest: firefox ? (doFirefox as unknown as typeof manifest) : manifest, browser: firefox ? 'firefox' : 'chrome' })],
    define: firefox ? { chrome: 'browser' } : {},
    build: {
      outDir: firefox ? 'dist-firefox' : 'dist',
      emptyOutDir: true,
      // Sem minificar: o executeScript manda o texto de cada `func` para a página,
      // e um erro no console da aba fica legível. O tamanho não importa aqui.
      minify: false,
      // A aba do "Baixar direto" de um HLS: não está no manifest, então entra aqui.
      rollupOptions: { input: { baixar: 'src/baixar/index.html' } },
    },
  };
});
