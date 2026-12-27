import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Porta 5174 para não disputar a 5173 com o workspace `web` em desenvolvimento.
  server: { port: 5174, strictPort: true },
  build: { outDir: 'dist' },
});
