# Configurações enxutas, pomodoro opcional e fim do "Sem categoria"

Sete mudanças pedidas juntas (01/12/2026), aprovadas como pacote. Objetivo comum: menos tela de
configuração, o que é automático não aparece, e nada fica num limbo ("Sem categoria", pasta de
downloads escondida em `~/.astroflix`).

## Abordagens

- Contador na barra de menus: **comando próprio no `lib.rs`** (escolhido) vs liberar a API de bandeja
  do Tauri para a página. O comando só deixa a interface trocar o texto de um item; a API inteira
  daria à página do localhost controle livre da bandeja.
- O resto não tinha alternativa real: segue os padrões que o app já usa (settings, `PRAGMA
  user_version`, migração de pasta como em `pasta-de-dados.ts`).

## 1. Pomodoro opcional

- `ConfigPomodoro.ativo` (padrão **false**, inclusive para quem já usa), em `pomodoro.config`.
- Configurações: um switch. Ligado, os quatro tempos aparecem em grade (2 colunas na janela larga, 1
  na estreita, rótulo acima do campo).
- Home: "Iniciar pomodoro" e o mostrador só com o switch ligado.
- Desligar com o timer correndo para o timer (senão a pausa trava o vídeo sem controle na tela).
- macOS: item na barra de menus com o tempo (`🍅 18:42` no foco, `☕ 03:10` na pausa, `🍅` esperando
  o próximo foco), atualizado a cada segundo; some quando o timer para. Clicar traz a janela. Comando
  Rust `pomodoro_barra(texto: Option<String>)`, liberado na capability `interface`. Fora do macOS,
  nada (a bandeja do Windows não mostra texto).

## 2. Downloads na pasta Downloads do sistema

- Sai a linha da pasta (caminho, tamanho, "Abrir pasta", "Trocar…") e a rota `PUT /api/armazenamento`.
- Padrão: macOS `~/Downloads`; Linux `xdg-user-dir DOWNLOAD` (cai em `~/Downloads`); Windows a
  pasta Downloads do registro (`User Shell Folders`, `{374DE290-123F-4565-9164-39C4925E467B}`), cai
  em `%USERPROFILE%\Downloads`. `DATA_DIR` definido à mão (dev) mantém `DATA_DIR/downloads`.
- Migração, uma vez, ao abrir: a pasta de cada curso da raiz atual (padrão antigo ou escolhida) é
  movida para a nova com `rename`; caminhos em `baixados`, `pastas_baixadas` e o `.part` são
  corrigidos; a chave `armazenamento.pasta` sai. O que não move (outro disco, nome ocupado) fica e
  toca pela rede. Pastas conectadas não mudam.
- Cada curso vira uma pasta direto em Downloads. No macOS, o sistema pede permissão uma vez.

## 3 e 7. Conta concentra as conexões

Seções Google Drive, Telegram, Anki e Obsidian somem; viram linhas dentro de Conta, abaixo do e-mail:
- Google Drive: só o estado; "Conectar" se não conectado; sem "Desconectar" (vem do login).
- Telegram: como hoje (Conectado como… / Desconectar / Conectar com QR).
- Anki: estado + "Testar de novo"; "Como conectar" num `details` que abre sozinho quando fechado.
  `/settings#anki` leva à linha.
- Obsidian: switch; ligado mostra cofre, nota, estado e "Sincronizar agora"; sem CLI, a instrução.
- Sem conta (build sem Supabase), as linhas aparecem mesmo assim, sob o título "Conexões".

## 4. Extensão sem chave manual

- Sai "Chave manual" das Configurações e a tela "Colar uma chave" do popup.
- Popup sem app: tenta de novo a cada 3 s ("Procurando o Astroflix…") com "Tentar agora".
- Servidor grava `extensao.visto` (hora) em cada chamada com a chave certa.
- Configurações: visto nos últimos 30 dias → a seção some. Senão, só "Conectar a extensão" (grava a
  pasta, abre `chrome://extensions`, mostra os 3 passos). "Atualizar a extensão" sai (o app já
  regrava ao abrir).

## 5. Fim do "Sem categoria"

- Migração (v19): se há curso, PDF ou flashcard geral sem categoria, cria a categoria "Geral" e move
  tudo para ela (sobe para a nuvem pelos gatilhos de sempre).
- Apagar a categoria apaga os cursos (mesmo caminho do `DELETE /api/courses/:id`: cache, capas,
  conversões saem; pasta local e downloads ficam), os PDFs (só da estante) e os flashcards dela (não
  as notas do Anki). Confirmação com as contagens.
- O que chega sem categoria (extensão, "Adicionar" fora de uma categoria, descida da nuvem de outra
  máquina antiga) vai para a última categoria aberta, ou para "Geral" criada na hora.
- Saem: o cartão "Sem categoria", ⌘⇧. (`inicio.mostrarSemCategoria`), `/c/sem`, a opção no pomodoro.

## 6. Painel Estudo só com dados

- Nada no Total (nenhuma aula ≥ 1 min nem pomodoro): o painel some.
- Período vazio com histórico: uma linha "Nada registrado hoje." no lugar dos dois quadros.
- Um lado vazio: só o outro, na largura toda.
- Pomodoro ligado e sem dados: só o botão "Iniciar pomodoro", discreto.

## Fora do escopo

Menu de Pausar/Pular no item da barra de menus; detectar extensão removida do Chrome.
