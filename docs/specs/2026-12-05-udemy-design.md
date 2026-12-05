# Importar curso da Udemy por link

**Pedido:** colar o link de um curso comprado na Udemy em Adicionar → "De um link" e o app importar.

## Por que não o caminho genérico

- A página do curso é montada por JavaScript e não tem links de aula com vídeo.
- O extrator da Udemy no yt-dlp quebra com frequência e precisa de cookies.
- O fetch do Node bate no Cloudflare.

## Desenho

- `links/udemy.ts`. A leitura reconhece `*.udemy.com` (`ehUdemy`) e pula o resto da descoberta.
- A API (`/api-2.0/courses/<slug>` e `/subscriber-curriculum-items`) é chamada por `Navegador.avaliar`,
  dentro do Chrome invisível do perfil do Astroflix, numa página leve da própria API (`contexts/me`).
  O pedido leva os cookies do login feito em "Entrar no site".
- Seção (`chapter`) → `modulo` do item → sub-playlist `NN - Seção` no manifesto
  (`criarCursoDeLinks`). A janela mostra os cabeçalhos das seções na lista.
- **DRM:** aula com `media_license_token` (ou só DASH) não entra. O DRM não é contornado. Curso todo
  com DRM dá o erro `drm`.
- **Download:** o item tem como `url` a página da aula, com `#curso=<id>`. Ao baixar, `enderecoDaAula`
  pede o endereço de novo, porque os assinados vencem em horas. Tenta o HLS e depois os MP4, do maior
  para o menor, e passa ao yt-dlp os cookies e o User-Agent do perfil.
- **Erros:** `udemy-link`, `udemy-curso`, `precisa-entrar` (401/403), `drm`, `sem-navegador`.
