# Revisão manual, com prazo

Aprovado em 01/12/2026. Substitui as listas automáticas (ontem, semana passada, mês passado).

## Por quê
A pessoa quer escolher o que revisar, não receber tudo o que concluiu. E quer ser cobrada: o que passou do
prazo fica à vista até ser revisado.

## Comportamento
- "Revisar" na aula (player, ao lado de Concluir; botão direito da aula na lista do curso): prazo amanhã,
  em 1 semana ou em 1 mês; trocar o prazo; tirar da revisão.
- A lista junta por `Curso › Módulo`, com as aulas embaixo e **uma caixinha por grupo** (várias aulas do
  mesmo módulo = um item). O prazo do grupo é o mais curto.
- Passou do prazo: "Não revisadas", com ícone vermelho que não se fecha (só revisando), e um aviso vermelho no
  topo do menu principal.
- Revisado: some da lista e fica no histórico ("Revisadas nos últimos 30 dias"), com a data; desmarcar desfaz.
- Obsidian: só quando pedido, pelo botão "Mandar ao Obsidian" do item; o mandado sincroniza nos dois sentidos.
- As marcações das listas antigas não migram (não tinham prazo).

## Abordagens
- **Reaproveitar `revisoes`** (escolhida): `periodo` vira `prazo:AAAA-MM-DD` ou `fora`; sem tabela nem coluna
  nova na nuvem (só a função `mesclar_revisao` passa a proteger o `periodo`).
- Tabela nova (`revisar`) com prazo/revisada_em: mais clara, mas exigiria rodar o `schema.sql` antes de sincronizar.
