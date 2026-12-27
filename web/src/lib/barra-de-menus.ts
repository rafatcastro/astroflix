// O contador do pomodoro na barra de menus do macOS (lib.rs, `pomodoro_barra`). O
// comando só troca o texto de um item: a página do localhost não ganha a API de
// bandeja inteira. Fora do macOS o comando não faz nada, e fora do app (Vite puro)
// o invoke falha em silêncio.
let ultimo: string | null | undefined;

export function mostrarNaBarra(texto: string | null): void {
  if (texto === ultimo) return;
  ultimo = texto;
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('pomodoro_barra', { texto }))
    .catch(() => undefined);
}
