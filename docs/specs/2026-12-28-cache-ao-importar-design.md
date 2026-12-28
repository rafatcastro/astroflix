# Cache ao importar (Drive e Telegram) e o fim da transmissão indevida

## Por quê

Desde 12/2026 importar um curso do Drive ou do Telegram baixa o curso inteiro para `DATA_DIR/downloads`.
O dono quer o comportamento anterior: o app adianta as próximas aulas no **cache automático** e as apaga ao
concluir. Além disso, toda aula do Drive passou a abrir como **transmissão** (o ao vivo em HLS), em que não dá
para avançar na barra nem mudar a velocidade.

## O que foi achado

1. `depoisDeLer` → `baixarCurso` (`routes/drive.ts`) e `baixarCurso` em `criar` (`routes/telegram.ts`) baixam
   o curso todo ao importar.
2. No Mac o player sempre abre a aula com `?aoVivo=1` (o WebKit toca HLS), e com isso `GET /api/lessons/:id`
   pula o `pedirAula`. Resultado: as 2 aulas seguintes nunca iam para o cache.
3. Qualquer erro do `<video>` numa aula remota, até uma queda de rede, chega ao `verifyPlayback`, que em
   `Lesson.tsx` troca "toca, sem arquivo" por "não toca". Isso liga o ao vivo. Com o curso inteiro baixando e
   disputando a rede, o vídeo engasga e cada aula vira transmissão (no banco, as aulas seguem `playable=1`).

## Abordagens

- Cache: **(A, escolhida)** o servidor sempre adianta a janela e o ao vivo só impede que a aula *aberta* entre
  no cache. (B) a página só pediria o ao vivo para a aula que não toca: resolve no Mac, mas deixa no servidor a
  regra que confunde "ao vivo" com "não adiantar nada".
- Transmissão: **(A, escolhida)** o ao vivo só entra quando a aula não toca pelo formato (`playable=0`) ou
  quando o player acusa erro de decodificação/formato (código 3/4) com o vídeo chegando. Queda de rede mantém
  o player normal e mostra o aviso de conexão. (B) tirar o ao vivo das aulas remotas: o HEVC ou o `.ts`
  disfarçado de `.mp4` do Drive voltaria a mostrar só "não toca".

## Desenho

- Importar do Drive (link e categoria) e do Telegram não chama mais `baixarCurso`. O "Baixar" manual continua
  igual.
- `pedirAula(lessonId, { semAberta })`: com o ao vivo, a aberta não vai para o cache, mas as `JANELA`
  seguintes vão.
- `Lesson.tsx`: na aula remota, `verifyPlayback` só roda quando o vídeo chegou e o erro é 3/4. O ajuste
  "semArquivo ⇒ não toca" vale só nesse caso.
- Limpeza, uma vez (`settings` `downloads.semAutomatico`): os cursos do Drive e do Telegram em
  `downloads.pendentes` saem da fila. O `.part` e os arquivos já baixados ficam (o stream continua preferindo
  o baixado). Limite: um "Baixar" manual de um desses cursos, ainda pela metade, também sai e precisa ser
  pedido de novo, porque a fila não guarda quem pediu.
- O AGENTS.md volta a descrever o cache ao importar.

## Fora do escopo

O tamanho da janela (2) e o limite do cache não mudam.
