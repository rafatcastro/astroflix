# Fila de downloads e barra de menus

## Pedido

O dono achou que os downloads só andavam com o app na frente, e pediu um "widget" no macOS para
acompanhar os downloads, poder ordenar a fila (pausar um, pôr outro na frente) e que o que termina
saia da lista.

## O que se viu

Medido com o app atrás de outra janela: o curso inteiro do Telegram seguia baixando (~2 MB/s, sem
paradas em 50 min), porque a casca segura uma atividade `UserInitiated` enquanto `baixador.ocupado()`.
Dois motivos para parecer parado:

- A fila baixa **um curso por vez**: o segundo pedido fica "Na fila" até o primeiro terminar.
- A importação por link (yt-dlp, `links/importar.ts`) não entrava no `ocupado()`: sem a atividade, o
  macOS põe o app em App Nap e ela para em segundo plano.

## Decisões

- **Barra de menus, não WidgetKit.** O widget do macOS só atualiza a cada vários minutos (orçamento
  de timeline), precisa de extensão assinada com App Group e não tem botão que mexa na fila. O item da
  barra de menus mostra o progresso ao vivo e leva o menu com as ações.
- **O servidor alimenta o item, não a janela.** A janela escondida para (WebKit segura os timers); o
  sidecar escreve `ASTROFLIX_DOWNLOADS=<json>` a cada mudança (verificada a cada 2 s) e lê as ações
  pela entrada padrão. Os textos já vêm prontos do servidor (`resumo-downloads.ts`): o Rust só os mostra.
- **O menu só é refeito quando os cursos ou as ações mudam**; o resto troca só o texto dos itens, para
  não fechar o menu que a pessoa está olhando.
- **Pausar ≠ cancelar.** O pausado fica na lista e volta pausado ao reabrir o app (`downloads.pausados`);
  "Tirar da lista" é desistir.
- **Passar na frente** interrompe o curso em andamento (sinal `CEDER`), que volta à fila logo atrás, com
  o `.part` guardado.
- **O que termina sai da lista** (antes ficava "Concluído" até o ×).
