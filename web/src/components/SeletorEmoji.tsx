import EmojiPicker, { EmojiStyle, Theme } from 'emoji-picker-react';
import pt from 'emoji-picker-react/data/emojis-pt';

// Todos os emojis, com busca em português (os nomes vêm do conjunto pt da
// biblioteca). Carregado só quando o diálogo da categoria abre (React.lazy).
export default function SeletorEmoji({ onEscolher }: { onEscolher: (emoji: string) => void }) {
  return (
    <EmojiPicker
      emojiData={pt}
      onEmojiClick={(e) => onEscolher(e.emoji)}
      emojiStyle={EmojiStyle.NATIVE}
      theme={Theme.DARK}
      width="100%"
      height={340}
      lazyLoadEmojis
      skinTonesDisabled
      previewConfig={{ showPreview: false }}
      labels={{
        searchPlaceholder: 'Buscar emoji',
        searchLabel: 'Buscar emoji',
        searchClear: 'Limpar',
        searchResultsNone: 'Nenhum emoji encontrado',
        searchResultsOne: '1 emoji',
        searchResultsMany: '%n emojis',
        categoryNavigation: 'Categorias',
        loading: 'Carregando',
      }}
    />
  );
}
