import { ArrowDownToLine } from 'lucide-react';

// A aula que a pessoa baixou ("Baixar") e toca sem internet. A que só está no
// cache automático não ganha marca: o app pode apagá-la sozinho.
export function IconeOffline({ className = '' }: { className?: string }) {
  return (
    <span role="img" aria-label="Baixada: toca sem internet" title="Baixada: toca sem internet" className={`inline-grid shrink-0 text-blue-400 ${className}`}>
      <ArrowDownToLine size={14} aria-hidden />
    </span>
  );
}
