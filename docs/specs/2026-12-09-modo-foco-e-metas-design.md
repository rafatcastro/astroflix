# Modo foco e metas de estudo

## Por quê
O menu principal mostra tudo (categorias, painéis, revisão) e convida a pular de curso em curso.
O modo foco deixa um curso e um material na frente; as metas dão um alvo de tempo por dia e por semana.

## Modo foco
- Switch em Configurações → Conta ("Modo foco"), salvo nesta máquina (`foco.config` no localStorage, `lib/foco.ts`).
- Ligado, o menu principal (`/`) vira `TelaFoco` (`components/ModoFoco.tsx`): o curso em foco (continuar a
  aula onde parou, ou abrir o curso) e o PDF em foco (a estante de PDFs, que guarda a página). Categorias,
  busca, revisão e painel Estudo saem; as metas ficam.
- "Material" = PDF da estante (é o que tem "onde parei"); os arquivos dentro do curso já aparecem no curso.
- Sem escolha salva: o curso assistido por último e o PDF lido por último, gravados como escolha (assistir
  outra coisa pela busca não troca o foco sozinho).
- "Pular curso" / "Trocar PDF" abrem uma lista com filtro; o escolhido vira o foco. "Sair do modo foco" desliga.

## Metas
- Configurações → Conta ("Metas"): minutos por dia e por semana; vazio = sem meta (`metas.config`, `lib/metas.ts`).
- Medidas no tempo de aula assistida (`/api/estudo/resumo`, `hoje`/`semana`, semana começando na segunda).
- `ProgressoDasMetas` (`components/Metas.tsx`): barras no menu principal e na tela do foco; batida fica verde.
  Sem meta, não aparece.

## Fora
Sincronizar entre máquinas (é preferência local, como o pomodoro); contar pomodoros ou páginas de PDF na meta.
