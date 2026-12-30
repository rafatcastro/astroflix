# Extensão do Astroflix no Safari

**Pedido (30/12/2026):** uma extensão como a do `conversion-extension`, que roda no Chrome e no Safari,
mantendo as mesmas funcionalidades da atual.

## Desenho

Um código só (`extension/src`), três saídas: `dist/` (Chrome, embutida no app), `dist-firefox/` e
`dist-safari/`. A do Safari segue o caminho do `conversion-extension`: `vite build --mode safari` e o
`safari-web-extension-converter` da Apple embrulhando a pasta num app do macOS (`empacotar-safari.sh`,
`--macos-only --copy-resources`), compilado pelo `xcodebuild`. Precisa do Xcode completo.

O manifest do Safari é o do Firefox sem o `gecko`: background como página de eventos (`background.scripts`)
e `chrome` trocado por `browser` (Promise em toda API). Saem `downloads` e `nativeMessaging`.

## O que o Safari não tem, e o que entra no lugar

| Falta | No lugar |
| --- | --- |
| `chrome.downloads` | `<a download>` de dentro da aba da extensão (`src/plataforma.ts`). O .zip e o HLS já eram montados numa aba; o vídeo direto e o botão sobre a mídia passam a ir pela aba do `src/baixar/` (`direto: { ext }`). Vai para a pasta de downloads do Safari. |
| Histórico de downloads (`jaExiste`, vigia do Safe Browsing) | Não há: no Safari a mesma mídia pode baixar de novo. A conferência pelos bytes continua antes de entregar. |
| `webRequest` em background não persistente (alguns Safari) | O `hover.js` avisa os vídeos da página (lista de recursos e `currentSrc`), só quando o background marcou `semWebRequest`. Sem os cabeçalhos capturados; os cookies vêm do `chrome.cookies`. |
| Native messaging com o host do Astroflix | Não há (no Safari ele fala com o app embrulho). O caminho do yt-dlp pelo host já era só de reserva. |

A guarda do servidor aceita a origem `safari-web-extension://` nas rotas `/api/extensao/*`, com a mesma chave.
