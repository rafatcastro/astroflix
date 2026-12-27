import { useEffect } from 'react';
import { Routes, Route, Navigate, useNavigate, useParams } from 'react-router-dom';
import Library from './pages/Library';
import Course from './pages/Course';
import Lesson from './pages/Lesson';
import Settings from './pages/Settings';
import Flashcards from './pages/Flashcards';
import Pdfs from './pages/Pdfs';
import LeitorPdf from './pages/LeitorPdf';
import Categorias from './pages/Categorias';
import Questoes from './pages/Questoes';
import { caminhoDaCategoria, ultimaCategoria } from './components/CabecalhoCategoria';
import HelpDrawer from './components/HelpDrawer';
import AtualizacaoInicial from './components/AtualizacaoInicial';
import PortaoConta from './components/PortaoConta';
import { PomodoroProvider } from './lib/pomodoro';
import { TocandoProvider } from './lib/tocando';
import BarraTocando from './components/BarraTocando';

function NaCategoria({ pagina }: { pagina: (cat: string) => JSX.Element }) {
  const { cat = '' } = useParams();
  // Não há mais "Sem categoria": um link velho para /c/sem volta ao menu.
  if (!cat || cat === 'sem') return <Navigate to="/" replace />;
  return pagina(cat);
}

// A barra de menus do macOS ("Abrir os downloads no Astroflix") pede uma tela sem
// recarregar a interface: a casca dispara este evento (desktop/src-tauri/src/lib.rs).
function AberturaPelaCasca() {
  const navigate = useNavigate();
  useEffect(() => {
    const abrir = (e: Event) => {
      const destino = (e as CustomEvent<string>).detail;
      if (typeof destino === 'string' && destino.startsWith('/')) navigate(destino);
    };
    window.addEventListener('astroflix:abrir', abrir);
    return () => window.removeEventListener('astroflix:abrir', abrir);
  }, [navigate]);
  return null;
}

export default function App() {
  return (
    <AtualizacaoInicial>
      <AberturaPelaCasca />
      <PortaoConta>
      {/* O pomodoro vive acima das rotas: trocar de tela não para o timer. */}
      <PomodoroProvider>
      {/* A aula tocando também vive acima das rotas: a barra de baixo aparece em toda tela. */}
      <TocandoProvider>
      <Routes>
        <Route path="/" element={<Categorias />} />
        {/* Dentro de uma categoria: a key remonta a página ao trocar de categoria. */}
        <Route path="/c/:cat" element={<NaCategoria pagina={(cat) => <Library key={cat} categoria={cat} />} />} />
        <Route path="/c/:cat/pdfs" element={<NaCategoria pagina={(cat) => <Pdfs key={cat} categoria={cat} />} />} />
        <Route path="/c/:cat/questoes" element={<NaCategoria pagina={(cat) => <Questoes key={cat} categoria={cat} />} />} />
        <Route path="/course/:id" element={<Course />} />
        <Route path="/lesson/:id" element={<Lesson />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/flashcards" element={<Flashcards />} />
        <Route path="/pdfs" element={<Navigate to={caminhoDaCategoria(ultimaCategoria(), 'pdfs')} replace />} />
        <Route path="/pdf/:id" element={<LeitorPdf />} />
      </Routes>
      <BarraTocando />
      </TocandoProvider>
      </PomodoroProvider>
      </PortaoConta>
      {/* Fora das rotas: a ajuda abre por cima de qualquer tela sem desmontar a
          página de trás — quem pede ajuda não perde o lugar onde estava. */}
      <HelpDrawer />
    </AtualizacaoInicial>
  );
}
