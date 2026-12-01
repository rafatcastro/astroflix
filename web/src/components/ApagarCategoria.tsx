import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Collection } from '../api/client';
import ConfirmDialog from './ConfirmDialog';

const n = (q: number, um: string, varios: string) => `${q} ${q === 1 ? um : varios}`;

/**
 * Apagar a categoria apaga o que está nela (não há mais "Sem categoria" para
 * onde ir). Antes era inofensivo; agora a confirmação diz os números, e só libera
 * depois de digitar "confirmar".
 */
export default function ApagarCategoria({ categoria, onFeito, onCancelar }: { categoria: Collection; onFeito: (aviso: string) => void; onCancelar: () => void }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['conteudoCategoria', categoria.id], queryFn: () => api.conteudoDaCategoria(categoria.id) });
  const saem = data
    ? [n(data.cursos, 'curso', 'cursos'), n(data.pdfs, 'PDF', 'PDFs'), n(data.flashcards, 'flashcard', 'flashcards')].join(', ').replace(/, ([^,]*)$/, ' e $1')
    : null;
  const apagar = async () => {
    try {
      await api.deleteCollection(categoria.id);
      void qc.invalidateQueries();
      onFeito(`Categoria "${categoria.name}" apagada.`);
    } catch {
      onFeito('Não deu para apagar a categoria. Tente de novo.');
    }
  };
  return (
    <ConfirmDialog
      title={`Apagar "${categoria.name}"?`}
      message={
        <>
          {saem ? `Saem ${saem}, com o progresso.` : 'Contando o que está nela…'} Os arquivos no seu computador e os downloads ficam. Não dá para
          desfazer.
        </>
      }
      confirmLabel="Apagar"
      danger
      digitar="confirmar"
      onConfirm={() => void apagar()}
      onCancel={onCancelar}
    />
  );
}
