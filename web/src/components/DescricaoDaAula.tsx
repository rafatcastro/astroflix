import { useState } from 'react';
import { useCourse } from '../api/hooks';
import { descricoesDasAulas } from '../lib/arvore';
import EditarDescricao from './EditarDescricao';
import { Pencil, Plus } from './icons';
import { ConteudoArquivo } from './VisualizadorArquivo';

// Embaixo dos botões do player, como a descrição de um vídeo: o texto escrito na aula
// ("Descrição…") ou o arquivo ligado a ela, apontado ou com o mesmo nome do vídeo
// ("Aula 3.mp4" e "Aula 3.txt"). O arquivo sai da lista de arquivos do curso (ver
// descricoesDasAulas). Sem nenhum, fica o botão para adicionar.
export default function DescricaoDaAula({ courseId, lessonId }: { courseId: string; lessonId: string }) {
  const { data } = useCourse(courseId);
  const [editando, setEditando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  if (!data) return null;
  const aulas = data.modules.flatMap((mod) => mod.lessons);
  const aula = aulas.find((l) => l.id === lessonId);
  if (!aula) return null;
  const m = aula.descricaoTexto ? undefined : descricoesDasAulas(aulas, data.materials).get(lessonId);
  const tem = !!aula.descricaoTexto || !!m;

  const botao = (
    <button
      type="button"
      onClick={() => setEditando(true)}
      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-sm text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
    >
      {tem ? <Pencil size={14} /> : <Plus size={16} />}
      {tem ? 'Editar descrição' : 'Adicionar descrição'}
    </button>
  );

  return (
    <>
      {tem ? (
        <section aria-label="Descrição da aula" className="mt-4 rounded-lg bg-neutral-900/60 p-4">
          <div className="-mt-1 mb-2 flex justify-end">{botao}</div>
          {aula.descricaoTexto ? (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-neutral-200">{aula.descricaoTexto}</p>
          ) : (
            m && <ConteudoArquivo key={m.id} id={m.id} nome={m.name} />
          )}
        </section>
      ) : (
        <div className="mt-3">{botao}</div>
      )}
      {aviso && (
        <p role="status" className="mt-2 text-sm text-neutral-400">
          {aviso}
        </p>
      )}
      {editando && <EditarDescricao courseId={courseId} aula={aula} onClose={() => setEditando(false)} onFeito={setAviso} />}
    </>
  );
}
