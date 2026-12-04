# Cache adiantado e checkbox do módulo (04/12/2026)

- **Cache volta a adiantar:** abrir uma aula do Drive/Telegram baixa as 2 seguintes não concluídas para o
  cache automático (~10 GB, o limite padrão), para abrirem do disco. A aberta só vai para o cache se precisa
  de conversão (`playable=0`); a que toca já vem da origem e baixá-la junto dividiria a banda com o player.
  O que já está no disco (baixado, curso local) não vai.
- Sai o prazo de 24 h sem uso (apagaria as adiantadas antes de a pessoa voltar) e o
  `descartarNaoConvertidos` da abertura. Ficam: a concluída sai, e o limite de tamanho.
- **Checkbox do módulo** (página do curso e lista lateral do player): virou botão, fora do botão de
  recolher; marca todas as aulas de dentro (qualquer nível) como concluídas, ou desmarca se já estavam
  todas (`useMarcarModulo`, 8 pedidos por vez ao `/complete`).
