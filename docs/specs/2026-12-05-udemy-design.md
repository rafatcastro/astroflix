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

## Pela extensão do navegador (o caminho preferido)

O Chrome invisível do app pode ser barrado pelo anti-robô ou ficar sem a sessão. A extensão roda no Chrome
em que a pessoa já assiste à Udemy:

1. **Popup:** numa página `udemy.com/course/…`, o botão "Importar o curso todo da Udemy" lê o currículo
   dentro da aba. Os endereços não vão, só os tipos das fontes (para o DRM). O popup manda o currículo para
   `POST /api/extensao/udemy/curso`, que cria o curso com `montarCurso` + `criarCursoDeLinks`.
2. **Endereços:** o `background.js` tem um alarme de 30 s.
   - Ele pergunta `GET /api/extensao/udemy/pedidos`. A resposta lista as aulas que o download está esperando
     e até 5 das próximas da fila, sem endereço trazido nos últimos 90 min.
   - Ele pede cada endereço à Udemy (fetch com a sessão; recusado, de dentro de uma aba da Udemy).
   - Ele devolve tudo em `POST /api/extensao/udemy/enderecos`, com os cookies e o User-Agent.
3. **Download** (`enderecoDaAula`):
   - Usa o endereço trazido pela extensão.
   - Se a extensão perguntou nos últimos 2 min, espera até 75 s por ele.
   - Senão, usa o Chrome invisível do app.
   - A mensagem de erro pede para deixar o Chrome aberto com a extensão.
4. **Manifesto:** ganhou as permissões `alarms` e `cookies` (versão 1.6.0).
