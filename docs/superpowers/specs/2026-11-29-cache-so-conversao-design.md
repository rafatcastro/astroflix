# Cache só para conversão — design

## Intenção

Diminuir o disco gasto pelas aulas do Drive e do Telegram. Hoje, abrir uma aula grava ela e as 2
seguintes em `DATA_DIR/cache` (até 10 GB). O stream direto da origem já existe
(`routes/stream.ts`: baixado → cache → origem); o cache passa a existir **só para o que a janela não
toca** e precisa ser convertido. Abrir a próxima aula mais devagar é aceito pelo dono.

## Objetivos

- Aula tocável (`PLAYABLE_EXTS`: `.mp4`, `.webm`, `.mov`, `.m4v`…) nunca vai para o cache: toca da
  origem.
- Aula não tocável (`.ts`, `.mkv`, `.avi`…) vai para o cache, só ela (sem a janela das próximas), e é
  convertida como hoje.
- Vídeo tocável pela extensão que falha no player (codec, ex. HEVC) pede a conversão, e só então vai
  para o cache.
- Limpeza: sai do cache **assim que a aula é concluída** (manual ou automática) e também depois de
  **24 h sem ser aberta** (varredura ao abrir o app e a cada hora). O limite de tamanho continua como
  teto.
- Primeira abertura depois da atualização: o que está no cache e não foi convertido sai.

## Não-objetivos

- "Baixar", pasta conectada e `baixados` não mudam; o baixado continua com prioridade no stream.
- Sem transcodificação ao vivo.
- Sem opção nas Configurações para voltar à janela de pré-download.

## Abordagens consideradas

- **A. Cache só para conversão + limpeza na conclusão e em 24 h** (escolhida): resolve o disco e
  mantém tocando os formatos que dependem de conversão.
- B. Interruptor "Guardar as próximas aulas", desligado por padrão: mais código e uma opção que o
  dono não quer.
- C. Cache só da aula aberta, apagada ao trocar: ainda baixa toda aula inteira.
- Transcodificar ao vivo: complexo e o seek fica ruim.

## O que fica para quem constrói

- Onde ligar o "falhou no player → pedir conversão" (provavelmente o erro de vídeo do `Lesson`
  chamando uma rota que põe a aula na fila do cache).
- Gancho da conclusão: no ponto onde `progress.completed` vira 1 (rota de progresso/concluir).
- O `JANELA` deixa de ser usado para o cache; `capas` e o resto que liam o arquivo do cache
  degradam para a origem como já fazem.
- Atualizar o AGENTS.md (trecho do cache automático em `drive/`).
