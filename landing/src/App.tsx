import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, Download, ExternalLink } from 'lucide-react';
import { LICENSE_URL, ORIGEM_URL, PRIVACY_URL, RELEASES_URL, REPO_URL } from './config';
import {
  buscarUltimaRelease,
  detectarPlataforma,
  linkPrincipal,
  LINKS_PADRAO,
  rotuloPrincipal,
  type LinksDownload,
} from './lib/releases';

type TelaPreview = 'biblioteca' | 'curso';

const PREVIEWS: Record<TelaPreview, { rotulo: string; imagem: string; alt: string; legenda: string }> = {
  biblioteca: {
    rotulo: 'Biblioteca',
    imagem: '/screenshots/biblioteca.png',
    alt: 'Biblioteca do Astroflix mostrando o cartão Continuar em destaque e os cursos organizados por categoria com barras de progresso',
    legenda: 'Estante organizada por categorias, com retomada rápida e progresso real em cada curso.',
  },
  curso: {
    rotulo: 'Página do curso',
    imagem: '/screenshots/curso.png',
    alt: 'Página de um curso no Astroflix com painel Continuar, módulos, status de conclusão por aula e materiais adicionais',
    legenda: 'Aulas agrupadas em módulos, posição salva ao segundo e materiais de apoio abertos no próprio app.',
  },
};

const RECURSOS = [
  {
    titulo: 'Qualquer origem, um só lugar',
    descricao:
      'Importe pastas do seu computador (sempre em modo só-leitura), links do Google Drive, canais do Telegram ou páginas da web pela extensão do Chrome. Baixe aulas para assistir offline quando quiser.',
  },
  {
    titulo: 'Progresso em que dá para confiar',
    descricao:
      'Posição exata, conclusão automática em 90% e retomada em um clique. Mesmo movendo a pasta no disco ou trocando de computador, o histórico acompanha a sua conta.',
  },
  {
    titulo: 'Player feito para estudar',
    descricao:
      'Vídeo em primeiro plano, atalhos de teclado nativos, conversão automática de formatos que não tocam na janela e visualização interna de PDFs, Markdown, notebooks e planilhas.',
  },
  {
    titulo: 'Estante de PDFs',
    descricao:
      'Guarde livros, apostilas e cadernos de questões locais ou do Drive com leitura contínua, capa gerada da primeira página e marcação exata da página onde parou.',
  },
  {
    titulo: 'Flashcards e revisões',
    descricao:
      'Crie flashcards direto da aula integrados ao Anki pelo AnkiConnect, marque aulas para revisar com prazo e sincronize tarefas com o Obsidian se preferir.',
  },
  {
    titulo: 'Organização sem ruído',
    descricao:
      'Separe cada frente de estudo em categorias com abas de Cursos, PDFs e Questões, além de histórico de tempo assistido e Pomodoro opcional na barra de menus.',
  },
];

function MarcaAstroflix() {
  return (
    <svg width="26" height="26" viewBox="0 0 512 512" aria-hidden="true" className="shrink-0">
      <rect width="512" height="512" rx="112" fill="#171717" stroke="#262626" strokeWidth="24" />
      <path d="M204 168 L204 344 L348 256 Z" fill="#2563eb" />
    </svg>
  );
}

export default function App() {
  const [tela, setTela] = useState<TelaPreview>('biblioteca');
  const [links, setLinks] = useState<LinksDownload>(LINKS_PADRAO);
  const plataforma = detectarPlataforma();

  useEffect(() => {
    const controller = new AbortController();
    buscarUltimaRelease(controller.signal)
      .then(setLinks)
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const previewAtual = PREVIEWS[tela];
  const ctaHref = linkPrincipal(plataforma, links);
  const ctaRotulo = rotuloPrincipal(plataforma);

  return (
    <div className="min-h-screen bg-studio-black text-neutral-100">
      <header className="border-b border-charcoal">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <a
            href="#"
            className="flex items-center gap-2.5 rounded-md text-base font-semibold tracking-tight text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
          >
            <MarcaAstroflix />
            <span>Astroflix</span>
          </a>

          <nav aria-label="Principal" className="flex items-center gap-5 text-sm text-neutral-400">
            <a
              href="#recursos"
              className="hidden transition-colors hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue sm:inline"
            >
              Recursos
            </a>
            <a
              href="#baixar"
              className="hidden transition-colors hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue sm:inline"
            >
              Baixar
            </a>
            <a
              href={PRIVACY_URL}
              target="_blank"
              rel="noreferrer"
              className="hidden transition-colors hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue sm:inline"
            >
              Privacidade
            </a>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md bg-charcoal px-3 py-1.5 text-neutral-100 transition-colors hover:bg-slate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
            >
              <span>GitHub</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto max-w-5xl px-6 pb-16 pt-16 sm:pb-20 sm:pt-24">
          <div className="max-w-2xl">
            <h1 className="text-3xl font-semibold leading-tight tracking-tight text-neutral-100 sm:text-5xl sm:leading-[1.12]">
              Assista aos seus cursos sem perder onde parou.
            </h1>
            <p className="mt-5 text-base leading-relaxed text-neutral-400 sm:text-lg">
              Um aplicativo desktop para transformar pastas locais, links do Google Drive, Telegram e aulas da web em
              uma biblioteca limpa — com progresso confiável, estante de PDFs e flashcards no Anki.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <a
                href={ctaHref}
                className="inline-flex items-center gap-2 rounded-lg bg-focus-blue px-5 py-2.5 text-sm font-medium text-neutral-50 transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue focus-visible:ring-offset-2 focus-visible:ring-offset-studio-black"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{ctaRotulo}</span>
              </a>
              <a
                href="#baixar"
                className="inline-flex items-center gap-1.5 rounded-lg bg-charcoal px-4 py-2.5 text-sm font-medium text-neutral-100 transition-colors hover:bg-slate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue focus-visible:ring-offset-2 focus-visible:ring-offset-studio-black"
              >
                <span>Outras plataformas</span>
              </a>
            </div>

            <p className="mt-4 text-xs text-neutral-400">
              macOS, Windows e Linux
              {links.versao ? ` · Versão ${links.versao}` : ''} · Código aberto (MIT)
            </p>
          </div>

          <div className="mt-12 overflow-hidden rounded-xl border border-charcoal bg-graphite sm:mt-16">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-charcoal px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-charcoal" aria-hidden="true" />
                <span className="h-2.5 w-2.5 rounded-full bg-charcoal" aria-hidden="true" />
                <span className="h-2.5 w-2.5 rounded-full bg-charcoal" aria-hidden="true" />
                <span className="ml-2 text-xs text-neutral-400">Astroflix</span>
              </div>

              <div
                role="tablist"
                aria-label="Telas do aplicativo"
                className="inline-flex rounded-md border border-charcoal bg-studio-black p-0.5 text-xs"
              >
                {(['biblioteca', 'curso'] as const).map((chave) => {
                  const ativo = tela === chave;
                  return (
                    <button
                      key={chave}
                      type="button"
                      role="tab"
                      aria-selected={ativo}
                      onClick={() => setTela(chave)}
                      className={`rounded px-2.5 py-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue ${
                        ativo ? 'bg-slate text-neutral-100' : 'text-neutral-400 hover:text-neutral-200'
                      }`}
                    >
                      {PREVIEWS[chave].rotulo}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="bg-screen-black">
              <img
                src={previewAtual.imagem}
                alt={previewAtual.alt}
                width={1440}
                height={900}
                className="block aspect-[16/10] w-full object-cover"
              />
            </div>

            <div className="border-t border-charcoal px-4 py-3 text-xs text-neutral-400">{previewAtual.legenda}</div>
          </div>
        </section>

        <section id="recursos" className="border-t border-charcoal">
          <div className="mx-auto max-w-5xl px-6 py-16 sm:py-20">
            <div className="max-w-xl">
              <h2 className="text-2xl font-semibold tracking-tight text-neutral-100">
                Feito para estudar sem distrações
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-neutral-400">
                A interface recua para deixar suas aulas, anotações e materiais em primeiro plano.
              </p>
            </div>

            <div className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2">
              {RECURSOS.map((recurso) => (
                <div key={recurso.titulo} className="border-t border-charcoal pt-5">
                  <h3 className="text-base font-medium text-neutral-100">{recurso.titulo}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-neutral-400">{recurso.descricao}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="baixar" className="border-t border-charcoal">
          <div className="mx-auto max-w-5xl px-6 py-16 sm:py-20">
            <div className="rounded-xl border border-charcoal bg-graphite p-6 sm:p-8">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-neutral-100">Baixe o Astroflix</h2>
                  <p className="mt-1 text-sm text-neutral-400">
                    Instalador nativo, sem precisar de terminal nem de Node. Atualizações automáticas ao abrir.
                  </p>
                </div>
                {links.versao && (
                  <span className="rounded bg-charcoal px-2.5 py-1 text-xs font-medium text-neutral-300">
                    {links.versao}
                  </span>
                )}
              </div>

              <div className="mt-8 grid gap-4 sm:grid-cols-3">
                <div className="flex flex-col justify-between rounded-lg border border-charcoal bg-studio-black p-4">
                  <div>
                    <h3 className="text-base font-medium text-neutral-100">macOS</h3>
                    <p className="mt-1 text-xs text-neutral-400">Apple Silicon (M1–M4) e Intel</p>
                  </div>
                  <div className="mt-4 flex flex-col gap-2">
                    <a
                      href={links.macArm}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-charcoal px-3 py-2 text-sm font-medium text-neutral-100 transition-colors hover:bg-slate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Apple Silicon (.dmg)</span>
                    </a>
                    <a
                      href={links.macIntel}
                      className="inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs text-neutral-400 transition-colors hover:bg-graphite hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
                    >
                      Intel x64 (.dmg)
                    </a>
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-lg border border-charcoal bg-studio-black p-4">
                  <div>
                    <h3 className="text-base font-medium text-neutral-100">Windows</h3>
                    <p className="mt-1 text-xs text-neutral-400">Windows 10 e 11 (64-bit)</p>
                  </div>
                  <div className="mt-4 flex flex-col gap-2">
                    <a
                      href={links.windows}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-charcoal px-3 py-2 text-sm font-medium text-neutral-100 transition-colors hover:bg-slate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Instalador (.exe)</span>
                    </a>
                    <a
                      href={RELEASES_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs text-neutral-400 transition-colors hover:bg-graphite hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
                    >
                      Ver todos os pacotes
                    </a>
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-lg border border-charcoal bg-studio-black p-4">
                  <div>
                    <h3 className="text-base font-medium text-neutral-100">Linux</h3>
                    <p className="mt-1 text-xs text-neutral-400">x86_64 (AppImage e Debian/Ubuntu)</p>
                  </div>
                  <div className="mt-4 flex flex-col gap-2">
                    <a
                      href={links.linuxAppImage}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-charcoal px-3 py-2 text-sm font-medium text-neutral-100 transition-colors hover:bg-slate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>AppImage</span>
                    </a>
                    <a
                      href={links.linuxDeb}
                      className="inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs text-neutral-400 transition-colors hover:bg-graphite hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
                    >
                      Pacote .deb
                    </a>
                  </div>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-charcoal pt-5 text-xs text-neutral-400">
                <ul className="flex flex-wrap gap-x-5 gap-y-2">
                  <li className="inline-flex items-center gap-1.5">
                    <Check className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />
                    <span>Vídeos e arquivos ficam no seu disco</span>
                  </li>
                  <li className="inline-flex items-center gap-1.5">
                    <Check className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />
                    <span>Drive, Telegram e Anki são opcionais</span>
                  </li>
                </ul>
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-neutral-300 transition-colors hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-blue"
                >
                  <span>Notas de versão no GitHub</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-charcoal">
        <div className="mx-auto flex max-w-5xl flex-col gap-4 px-6 py-8 text-xs text-neutral-400 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-neutral-200">Astroflix</span>
            <span>·</span>
            <span>
              Baseado no{' '}
              <a
                href={ORIGEM_URL}
                target="_blank"
                rel="noreferrer"
                className="underline decoration-charcoal underline-offset-4 transition-colors hover:text-neutral-200"
              >
                Learnflix v2
              </a>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <a
              href={PRIVACY_URL}
              target="_blank"
              rel="noreferrer"
              className="transition-colors hover:text-neutral-200"
            >
              Privacidade
            </a>
            <a
              href={LICENSE_URL}
              target="_blank"
              rel="noreferrer"
              className="transition-colors hover:text-neutral-200"
            >
              Licença MIT
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer" className="transition-colors hover:text-neutral-200">
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
