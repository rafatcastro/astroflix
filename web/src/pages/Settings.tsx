import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { cliqueFora } from '../lib/desktop';
import { api, type Collection } from '../api/client';
import { useCollections } from '../api/hooks';
import { CONFIG_PADRAO, formatarDuracao, lerConfig, salvarConfig, usePomodoro, type ConfigPomodoro } from '../lib/pomodoro';
import { mudarFoco, useFoco } from '../lib/foco';
import { mudarMetas, useMetas } from '../lib/metas';
import { getPref, setPref } from '../lib/prefs';
import { aplicarTema, temaSalvo, type Tema } from '../lib/tema';
import { formatBytes } from '../lib/format';
import TelegramLinkModal from '../components/TelegramLinkModal';
import TextField from '../components/TextField';
import ConfirmDialog from '../components/ConfirmDialog';
import ApagarCategoria from '../components/ApagarCategoria';
import Banner from '../components/Banner';
import PainelDownloads from '../components/PainelDownloads';
import { ArrowLeft, Info } from '../components/icons';
import { Monitor, Moon, RefreshCw, Sun, X } from 'lucide-react';

const plural = (n: number) => (n === 1 ? '' : 's');



// O Anki só é tocado aqui quando a seção aparece, e só na própria máquina
// (AnkiConnect escuta em localhost). Os flashcards funcionam sem ele: o card fica
// guardado e vai quando o Anki abrir.
const ERRO_NUVEM: Record<string, string> = {
  'sem-conexao': 'Sem internet: as alterações esperam e sobem quando a conexão voltar.',
  'sessao-expirada': 'A sessão expirou. Entre de novo para continuar sincronizando.',
  recusado: 'A nuvem recusou uma alteração. Tente sincronizar de novo.',
};

// Conta e nuvem: quem está usando, quando sincronizou e o que ainda falta subir.

// Os tempos valem a partir da próxima fase: a que está correndo termina como começou.
const CAMPOS_POMODORO: { chave: 'foco' | 'pausa' | 'pausaLonga' | 'aCada'; rotulo: string; min: number; max: number }[] = [
  { chave: 'foco', rotulo: 'Foco (minutos)', min: 1, max: 240 },
  { chave: 'pausa', rotulo: 'Pausa (minutos)', min: 1, max: 60 },
  { chave: 'pausaLonga', rotulo: 'Pausa longa (minutos)', min: 1, max: 120 },
  { chave: 'aCada', rotulo: 'Pausa longa a cada (focos)', min: 1, max: 12 },
];

/** Liga/desliga com cara de switch (o checkbox puro some no fundo escuro). */
function Interruptor({ ligado, onMudar, rotulo, desabilitado }: { ligado: boolean; onMudar: (v: boolean) => void; rotulo: string; desabilitado?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={ligado}
      aria-label={rotulo}
      disabled={desabilitado}
      onClick={() => onMudar(!ligado)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40 motion-reduce:transition-none ${ligado ? 'bg-blue-600' : 'bg-neutral-700'}`}
    >
      <span
        aria-hidden
        className={`inline-block h-5 w-5 rounded-full bg-white transition-transform motion-reduce:transition-none ${ligado ? 'translate-x-[22px]' : 'translate-x-0.5'}`}
      />
    </button>
  );
}

// O pomodoro mora na lista da Conta, abaixo do Obsidian: um switch e, ligado, os tempos.
function LinhaPomodoro() {
  const p = usePomodoro();
  const [cfg, setCfg] = useState<ConfigPomodoro>(lerConfig);
  const mudar = (chave: (typeof CAMPOS_POMODORO)[number]['chave'], v: number, min: number, max: number) => {
    // Relê o salvo: o `ativo` é do switch, e uma cópia velha dele não pode voltar.
    const n = { ...lerConfig(), [chave]: Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : CONFIG_PADRAO[chave] };
    setCfg(n);
    salvarConfig(n);
  };
  return (
    <Linha
      nome="Pomodoro"
      estado={<span className="text-neutral-400">{p.ativo ? 'Na pausa, o vídeo fica parado até ela acabar ou ser pulada' : 'Desligado'}</span>}
      acoes={<Interruptor ligado={p.ativo} onMudar={p.definirAtivo} rotulo="Usar pomodoro" />}
    >
      {p.ativo && (
        <div className="grid gap-2 sm:grid-cols-2">
          {CAMPOS_POMODORO.map((c) => (
            <label key={c.chave} className="flex flex-col gap-1.5 rounded-lg bg-neutral-950/40 px-3 py-2.5 text-neutral-300">
              {c.rotulo}
              <TextField
                type="number"
                min={c.min}
                max={c.max}
                value={cfg[c.chave]}
                onChange={(e) => mudar(c.chave, Number(e.target.value), c.min, c.max)}
                className="w-full"
              />
            </label>
          ))}
        </div>
      )}
    </Linha>
  );
}

// Modo foco: o menu principal vira o curso e o PDF escolhidos (escolhe-se lá, em "Pular curso").
function LinhaFoco() {
  const foco = useFoco();
  return (
    <Linha
      nome="Modo foco"
      estado={<span className="text-neutral-400">{foco.ativo ? 'O menu principal mostra só um curso e um PDF' : 'Desligado'}</span>}
      acoes={<Interruptor ligado={foco.ativo} onMudar={(v) => mudarFoco({ ativo: v })} rotulo="Usar modo foco" />}
    />
  );
}

// Metas em minutos de aula assistida. Vazio ou 0 = sem meta.
function LinhaMetas() {
  const metas = useMetas();
  const campos = [
    { chave: 'diariaMin', rotulo: 'Por dia (minutos)' },
    { chave: 'semanalMin', rotulo: 'Por semana (minutos)' },
  ] as const;
  const ativa = !!metas.diariaMin || !!metas.semanalMin;
  return (
    <Linha
      nome="Metas"
      estado={
        <span className="text-neutral-400">
          {ativa
            ? [metas.diariaMin && `${formatarDuracao(metas.diariaMin * 60)} por dia`, metas.semanalMin && `${formatarDuracao(metas.semanalMin * 60)} por semana`]
                .filter(Boolean)
                .join(' · ')
            : 'Sem meta de tempo de aula'}
        </span>
      }
    >
      <div className="grid gap-2 sm:grid-cols-2">
        {campos.map((c) => (
          <label key={c.chave} className="flex flex-col gap-1.5 rounded-lg bg-neutral-950/40 px-3 py-2.5 text-neutral-300">
            {c.rotulo}
            <TextField
              type="number"
              min={0}
              max={c.chave === 'diariaMin' ? 1440 : 10080}
              placeholder="Sem meta"
              value={metas[c.chave] ?? ''}
              onChange={(e) => {
                const v = Math.round(Number(e.target.value));
                mudarMetas({ [c.chave]: Number.isFinite(v) && v > 0 ? Math.min(c.chave === 'diariaMin' ? 1440 : 10080, v) : null });
              }}
              className="w-full"
            />
          </label>
        ))}
      </div>
    </Linha>
  );
}

function SecaoConta({ onNotice }: { onNotice: (m: string) => void }) {
  const qc = useQueryClient();
  const { data: conta } = useQuery({ queryKey: ['conta'], queryFn: api.conta, refetchInterval: 15_000 });
  const [ocupado, setOcupado] = useState(false);
  const [confirmarSaida, setConfirmarSaida] = useState(false);
  // Sem conta (build sem Supabase), as conexões aparecem sozinhas.
  if (!conta?.configurada || !conta.entrou)
    return (
      <section className="mb-8">
        <h2 className="mb-3 text-sm font-semibold text-neutral-300">Conexões</h2>
        <Conexoes onNotice={onNotice} />
      </section>
    );
  const n = conta.nuvem;

  const sincronizar = async () => {
    setOcupado(true);
    await api.contaSincronizar().catch(() => {});
    await qc.invalidateQueries();
    setOcupado(false);
  };
  const sair = async () => {
    setOcupado(true);
    await api.contaSair().catch(() => {});
    // Nada da conta pode ficar na memória da tela para a próxima pessoa.
    qc.clear();
    await qc.invalidateQueries({ queryKey: ['conta'] });
  };
  const quando = n?.ultimaSincronizacao
    ? new Date(n.ultimaSincronizacao).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
    : null;

  return (
    <section className="mb-8">
      <h2 className="mb-3 text-sm font-semibold text-neutral-300">Conta</h2>
      <Conexoes onNotice={onNotice}>
        <div className="flex items-center gap-3 px-3 py-3 text-sm">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="truncate text-neutral-100">{conta.email ?? 'Conta Google'}</div>
            <div className="text-neutral-400">
              {n?.sincronizando ? 'Sincronizando…' : quando ? `Sincronizado em ${quando}` : 'Ainda não sincronizou nesta abertura'}
              {n && n.pendentes > 0 ? ` · ${n.pendentes} alteração${n.pendentes === 1 ? '' : 'ões'} esperando` : ''}
            </div>
            {n?.erro && <div className="text-amber-200">{ERRO_NUVEM[n.erro]}</div>}
          </div>
          <button
            type="button"
            onClick={() => setConfirmarSaida(true)}
            disabled={ocupado}
            aria-label="Sair da conta"
            title="Sair da conta"
            className="grid h-11 w-11 shrink-0 place-items-center rounded text-neutral-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40 hover:text-red-400"
          >
            <X size={18} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void sincronizar()}
            disabled={ocupado}
            aria-label="Sincronizar agora"
            title="Sincronizar agora"
            className="grid h-11 w-11 shrink-0 place-items-center rounded text-neutral-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40 hover:text-neutral-100"
          >
            <RefreshCw size={18} aria-hidden className={ocupado || n?.sincronizando ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>
        </div>
      </Conexoes>
      {confirmarSaida && (
        <ConfirmDialog
          title="Sair da conta?"
          message="Suas alterações sobem para a nuvem antes. Para voltar a usar o app, é preciso entrar de novo."
          confirmLabel="Sair"
          onConfirm={() => void sair()}
          onCancel={() => setConfirmarSaida(false)}
        />
      )}
    </section>
  );
}

const botaoLinha =
  'min-h-[44px] shrink-0 rounded px-3 text-neutral-400 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40';

/** O "como conectar" de uma conexão, num popup: fora da linha, para ela não crescer. */
function PopupInfo({ titulo, children, onFechar }: { titulo: string; children: ReactNode; onFechar: () => void }) {
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-4" onClick={onFechar}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={titulo}
        className="w-full max-w-md rounded-xl bg-neutral-900 p-5 text-sm text-neutral-300"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onFechar()}
      >
        <h2 className="font-medium text-neutral-100">{titulo}</h2>
        <div className="mt-3 space-y-2">{children}</div>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            autoFocus
            onClick={onFechar}
            className="min-h-[44px] rounded-lg bg-neutral-800 px-4 text-neutral-100 hover:bg-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Entendi
          </button>
        </div>
      </div>
    </div>
  );
}

/** Uma linha da Conta: o nome (com o ⓘ do "como conectar"), o estado e as ações, e o que mais ela tiver embaixo. */
function Linha({
  nome,
  estado,
  acoes,
  children,
  id,
  refLinha,
  info,
}: {
  nome: string;
  estado?: ReactNode;
  acoes?: ReactNode;
  children?: ReactNode;
  id?: string;
  refLinha?: Ref<HTMLDivElement>;
  info?: ReactNode;
}) {
  const [vendoInfo, setVendoInfo] = useState(false);
  return (
    <div id={id} ref={refLinha} className="scroll-mt-6 px-3 py-1.5 text-sm">
      <div className="flex min-h-[44px] flex-wrap items-center gap-x-3">
        <span className="flex w-28 shrink-0 items-center gap-1 font-medium text-neutral-200">
          {nome}
          {info && (
            <button
              type="button"
              onClick={() => setVendoInfo(true)}
              aria-label={`Sobre: ${nome}`}
              title="Como conectar"
              className="grid h-8 w-8 place-items-center rounded-full text-neutral-500 hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <Info size={16} />
            </button>
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">{estado}</span>
        {acoes && <div className="flex shrink-0 items-center gap-1">{acoes}</div>}
      </div>
      {children && <div className="pb-2 sm:pl-[7.75rem]">{children}</div>}
      {vendoInfo && info && (
        <PopupInfo titulo={nome} onFechar={() => setVendoInfo(false)}>
          {info}
        </PopupInfo>
      )}
    </div>
  );
}

function LinhaTelegram({ onNotice }: { onNotice: (m: string) => void }) {
  const qc = useQueryClient();
  const { data: status } = useQuery({ queryKey: ['telegramStatus'], queryFn: api.telegramStatus });
  const [conectando, setConectando] = useState(false);
  const desconectar = async () => {
    try {
      await api.telegramDesconectar();
      void qc.invalidateQueries({ queryKey: ['telegramStatus'] });
      onNotice('Telegram desconectado. A sessão do Astroflix foi encerrada também no Telegram.');
    } catch {
      onNotice('Falha ao desconectar. Tente novamente.');
    }
  };
  return (
    <Linha
      nome="Telegram"
      estado={
        status?.conectado ? (
          <span className="text-green-400">{status.usuario ? `Conectado como ${status.usuario}` : 'Conectado'}</span>
        ) : (
          <span className="text-neutral-400">{status ? 'Não conectado' : 'Carregando…'}</span>
        )
      }
      acoes={
        status?.conectado ? (
          <button type="button" onClick={() => void desconectar()} className={`${botaoLinha} hover:text-red-400`}>
            Desconectar
          </button>
        ) : status ? (
          <button type="button" onClick={() => setConectando(true)} className={botaoLinha}>
            Conectar
          </button>
        ) : undefined
      }
    >
      {conectando && <TelegramLinkModal soLogin onClose={() => setConectando(false)} onConectado={() => onNotice('Telegram conectado.')} />}
    </Linha>
  );
}

// O Anki funciona pelo AnkiConnect (localhost). Os flashcards funcionam sem ele:
// o card espera e vai quando o Anki abrir.
function LinhaAnki() {
  const { hash } = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  const { data, refetch, isFetching } = useQuery({ queryKey: ['ankiStatus'], queryFn: api.ankiStatus, refetchOnWindowFocus: true });
  // Vindo do aviso "Como conectar" (/settings#anki): leva direto para cá.
  useEffect(() => {
    if (hash === '#anki') ref.current?.scrollIntoView({ block: 'start' });
  }, [hash]);
  const estado = !data
    ? 'Verificando…'
    : data.estado === 'conectado'
      ? 'Conectado'
      : data.estado === 'fechado'
        ? 'Não respondeu (fechado ou sem o AnkiConnect)'
        : 'Respondeu com erro';
  return (
    <Linha
      id="anki"
      refLinha={ref}
      nome="Anki"
      info={
        <ol className="list-decimal space-y-1.5 pl-5">
        <li>
          Instale o{' '}
          <a href="https://apps.ankiweb.net" onClick={(e) => cliqueFora(e, 'https://apps.ankiweb.net')} className="underline hover:text-neutral-200">
            Anki
          </a>{' '}
          no computador e entre na sua conta do AnkiWeb (Sincronizar).
        </li>
        <li>
          No Anki, vá em <strong className="text-neutral-100">Ferramentas → Complementos → Obter complementos</strong> e cole o código{' '}
          <code className="text-neutral-100">2055492159</code> (AnkiConnect). Reinicie o Anki.
        </li>
        <li>Deixe o Anki aberto enquanto estuda. Os cards entram no baralho Astroflix e sincronizam com o AnkiWeb.</li>
        </ol>
      }
      estado={
        <span className={data?.estado === 'conectado' ? 'text-green-400' : 'text-neutral-400'}>
          {estado}
          {data && data.pendentes > 0 ? ` · ${data.pendentes} card${plural(data.pendentes)} esperando` : ''}
        </span>
      }
      acoes={
        <button type="button" onClick={() => void refetch()} disabled={isFetching} className={botaoLinha}>
          Testar de novo
        </button>
      }
    />
  );
}

// A lista de revisão vira tarefas do plugin Tasks no Obsidian, em ida e volta.
function LinhaObsidian() {
  const qc = useQueryClient();
  const { data, refetch, isFetching } = useQuery({ queryKey: ['obsidian'], queryFn: api.obsidian, refetchOnWindowFocus: true });
  const [nota, setNota] = useState<string | null>(null);
  const [falha, setFalha] = useState<string | null>(null);
  const salvar = async (b: Parameters<typeof api.configurarObsidian>[0]) => {
    setFalha(null);
    try {
      const e = await api.configurarObsidian(b);
      qc.setQueryData(['obsidian'], (d: typeof data) => ({ ...d, ...e }));
      void qc.invalidateQueries({ queryKey: ['revisao'] });
    } catch (e) {
      setFalha(e instanceof Error && e.message === 'nota-invalida' ? 'A nota precisa ser um caminho dentro do cofre terminando em .md.' : 'Não deu para salvar. Tente de novo.');
    }
  };
  const cfg = data?.config;
  const estado = !data
    ? 'Verificando…'
    : !data.temCli
      ? 'CLI do Obsidian não encontrada'
      : !cfg?.ativo
        ? 'Desligado'
        : data.erro === 'fechado' || !data.aberto
          ? 'Fechado: sincroniza quando ele abrir'
          : data.erro === 'falhou'
            ? `Falhou: ${data.mensagem ?? 'erro da CLI'}`
            : data.ultima
              ? `Sincronizado às ${new Date(data.ultima).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
              : 'Ligado';
  const ok = !!cfg?.ativo && data?.aberto && !data.erro && !!data.ultima;
  return (
    <Linha
      nome="Obsidian"
      info={
        <>
          <p>
            No item da lista de revisão, "Mandar ao Obsidian" cria a tarefa no plugin Tasks, com o prazo como data final. Daí em diante, marcar
            de um lado marca do outro.
          </p>
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>
              No Obsidian, ligue a CLI em <strong className="text-neutral-100">Configurações → Geral → Interface de linha de comando</strong>.
            </li>
            <li>
              Instale o plugin da comunidade <strong className="text-neutral-100">Tasks</strong>.
            </li>
            <li>Volte aqui e ligue o switch. Escolha o cofre e a nota (padrão Revisões.md).</li>
            <li>Na lista de revisão do menu principal, use "Mandar ao Obsidian" no item que quiser.</li>
            <li>Sincroniza a cada minuto, só com o Obsidian aberto.</li>
          </ol>
        </>
      }
      estado={<span className={ok ? 'text-green-400' : 'text-neutral-400'}>{estado}</span>}
      acoes={
        <>
          {cfg?.ativo && (
            <button type="button" disabled={isFetching} onClick={() => void api.sincronizarObsidian().then(() => refetch(), () => setFalha('Não deu para sincronizar.'))} className={botaoLinha}>
              Sincronizar agora
            </button>
          )}
          <Interruptor
            ligado={!!cfg?.ativo}
            desabilitado={!data?.temCli}
            rotulo="Mandar a revisão para o Obsidian"
            onMudar={(v) => void salvar({ ativo: v, cofre: cfg?.cofre ?? data?.cofres?.[0]?.nome ?? null })}
          />
        </>
      }
    >
      {cfg?.ativo && (
        <div className="flex flex-wrap gap-3 text-neutral-300">
          {!!data?.cofres?.length && (
            <label className="flex items-center gap-2">
              Cofre
              <select
                value={cfg.cofre ?? ''}
                onChange={(e) => void salvar({ cofre: e.target.value || null })}
                className="min-h-[36px] rounded bg-neutral-800 px-2 text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                {data.cofres.map((c) => (
                  <option key={c.nome} value={c.nome} title={c.caminho}>
                    {c.nome}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex items-center gap-2">
            Nota
            <input
              value={nota ?? cfg.nota}
              onChange={(e) => setNota(e.target.value)}
              onBlur={() => nota !== null && nota !== cfg.nota && void salvar({ nota }).then(() => setNota(null))}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              className="min-h-[36px] w-56 rounded bg-neutral-800 px-2 text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            />
          </label>
        </div>
      )}
      {falha && <p className="text-red-400">{falha}</p>}
    </Linha>
  );
}

/** As linhas da Conta num cartão só; `children` (a própria conta, com sair e sincronizar) vem primeiro. */
function Conexoes({ onNotice, children }: { onNotice: (m: string) => void; children?: ReactNode }) {
  return (
    <div className="divide-y divide-neutral-800 rounded-lg bg-neutral-900">
      {children}
      <LinhaTelegram onNotice={onNotice} />
      <LinhaAnki />
      <LinhaObsidian />
      <LinhaPomodoro />
      <LinhaMetas />
      <LinhaFoco />
      <LinhaExtensao onNotice={onNotice} />
    </div>
  );
}

// A extensão do Chrome manda a aula aberta (logado no site) para uma playlist
// do app. Aqui fica o "Instalar", que grava a extensão numa pasta (com a chave
// dentro, em astroflix.json, para ela conectar sozinha) e abre chrome://extensions
// para a pessoa carregar (fora da loja, só por lá). Não há chave para colar: a
// extensão a lê da própria pasta, e quando o app está fechado ela tenta de novo.
function LinhaExtensao({ onNotice }: { onNotice: (m: string) => void }) {
  const { data } = useQuery({ queryKey: ['extensao'], queryFn: api.linksExtensao, refetchOnWindowFocus: true });
  const [instalando, setInstalando] = useState(false);
  const [passos, setPassos] = useState(false);
  // Já conectou: não há nada a fazer aqui (o app regrava a extensão sozinho ao abrir).
  if (!data || data.conectada || !data.disponivel) return null;

  const instalar = async () => {
    setInstalando(true);
    try {
      await api.linksInstalarExtensao();
      setPassos(true);
    } catch {
      onNotice('Não foi possível gravar a extensão.');
    }
    setInstalando(false);
  };
  const comoInstalar = (
    <ol className="list-decimal space-y-1.5 pl-5">
      <li>No Chrome que abriu em chrome://extensions, ligue o <b>Modo do desenvolvedor</b> (canto superior direito).</li>
      <li>
        Clique em <b>Carregar sem compactação</b> e escolha a pasta que abriu no Finder ({data.pasta}). Se já estava carregada, clique em ↻ nela.
      </li>
      <li>Fixe o ícone do Astroflix na barra (o quebra-cabeça → alfinete). Ela acha o app e conecta sozinha.</li>
    </ol>
  );

  return (
    <Linha
      nome="Extensão"
      info={
        <>
          <p>Abra a aula no Chrome, logado no site, e mande o vídeo para uma playlist daqui com um clique. O Astroflix baixa e guarda o progresso.</p>
          <p>Clique em Conectar e depois:</p>
          {comoInstalar}
        </>
      }
      acoes={
        <button
          type="button"
          disabled={instalando}
          onClick={() => void instalar()}
          className="min-h-[40px] rounded-lg bg-blue-600 px-3 font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40"
        >
          Conectar
        </button>
      }
    >
      {passos && <div className="text-neutral-300">{comoInstalar}</div>}
    </Linha>
  );
}

// Onde ficam as aulas e os materiais baixados do Drive e do Telegram, quanto
// ocupam e o que fazer com eles. O que foi baixado o app nunca apaga sozinho: é
// aqui (ou no menu do curso) que a pessoa libera espaço. O cache automático, à
// parte, só guarda as aulas que precisam de conversão e se limpa sozinho.
function SecaoArmazenamento({ onNotice }: { onNotice: (m: string) => void }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['armazenamento'], queryFn: api.armazenamento });
  const [limpando, setLimpando] = useState(false);
  const [removendo, setRemovendo] = useState<{ courseId: string; titulo: string } | null>(null);

  const depois = () => {
    qc.invalidateQueries({ queryKey: ['armazenamento'] });
    qc.invalidateQueries({ queryKey: ['course'] });
    qc.invalidateQueries({ queryKey: ['downloads'] });
  };
  const limpar = async () => {
    setLimpando(false);
    try {
      await api.limparArmazenamento();
      depois();
      onNotice('Downloads apagados. As aulas continuam tocando pela internet.');
    } catch {
      onNotice('Não deu para limpar. Tente de novo.');
    }
  };
  // O limite é digitado (como o contador de fim) e só vale ao sair do campo ou no
  // Enter: baixar o limite apaga o cache na hora, e "1" a caminho de "15" apagaria tudo.
  const [limiteEscolhido, setLimiteEscolhido] = useState<number | null>(null);
  const trocarLimite = async (bruto: number) => {
    const atual = data ? Math.round(data.cache.limite / 1024 ** 3) : null;
    const gb = Number.isFinite(bruto) ? Math.min(100, Math.max(2, Math.round(bruto))) : atual;
    if (gb == null || gb === atual) return setLimiteEscolhido(null);
    setLimiteEscolhido(gb);
    try {
      await api.limiteDoCache(gb * 1024 ** 3);
      depois();
    } catch {
      onNotice('Não deu para trocar o limite do cache. Tente de novo.');
    }
    // Falhou: o seletor volta ao valor que o servidor tem.
    setLimiteEscolhido(null);
  };
  const limparOCache = async () => {
    try {
      await api.limparCache();
      depois();
      onNotice('Cache limpo. As aulas voltam para ele quando forem abertas.');
    } catch {
      onNotice('Não deu para limpar o cache. Tente de novo.');
    }
  };
  const remover = async () => {
    const r = removendo;
    setRemovendo(null);
    if (!r) return;
    try {
      await api.removerBaixados(r.courseId);
      depois();
      onNotice(`Download de "${r.titulo}" removido.`);
    } catch {
      onNotice('Não deu para remover. Tente de novo.');
    }
  };

  const botao =
    'min-h-[44px] shrink-0 rounded-lg bg-neutral-800 px-3 text-neutral-200 hover:bg-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40';

  return (
    <section className="mb-8">
      <h2 className="mb-3 text-sm font-semibold text-neutral-300">Armazenamento</h2>
      <div className="divide-y divide-neutral-800 rounded-lg bg-neutral-900">
      {data?.cache && (
        <div className="px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-neutral-200">Cache de aulas</div>
              <div className="text-xs tabular-nums text-neutral-500">
                {formatBytes(data.cache.bytes)} de {formatBytes(data.cache.limite)}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-neutral-400">
                <span>Limite (GB)</span>
                <div className="w-24 shrink-0">
                  <TextField
                    type="number"
                    min={2}
                    max={100}
                    value={limiteEscolhido ?? Math.round(data.cache.limite / 1024 ** 3)}
                    onChange={(e) => setLimiteEscolhido(Number(e.target.value))}
                    onBlur={(e) => void trocarLimite(Number(e.target.value))}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                    className="w-full text-right"
                  />
                </div>
              </label>
              <button type="button" className={botao} disabled={data.cache.bytes === 0} onClick={() => void limparOCache()}>
                Limpar cache
              </button>
            </div>
          </div>
        </div>
      )}

      {data && data.cursos.length > 0 && (
        <>
          {data.cursos.map((c) => (
            <div key={c.courseId} className="flex items-center justify-between gap-2 px-3 py-1 text-sm">
              <Link to={`/course/${c.courseId}`} className="min-w-0 truncate hover:underline">
                {c.titulo}
              </Link>
              <div className="flex shrink-0 items-center gap-1">
                <span className="text-xs tabular-nums text-neutral-500">
                  {c.arquivos} arquivo{plural(c.arquivos)} · {formatBytes(c.bytes)}
                </span>
                <button
                  type="button"
                  onClick={() => void api.abrirArmazenamento(c.courseId).catch(() => onNotice('Não deu para abrir a pasta.'))}
                  className="min-h-[44px] rounded px-2 text-neutral-400 hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  Abrir
                </button>
                <button
                  type="button"
                  onClick={() => setRemovendo({ courseId: c.courseId, titulo: c.titulo })}
                  aria-label={`Remover o download de ${c.titulo}`}
                  title="Remover download"
                  className="grid h-11 w-11 shrink-0 place-items-center rounded text-neutral-400 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <X size={18} aria-hidden />
                </button>
              </div>
            </div>
          ))}
          <div className="flex justify-end px-3 py-1">
            <button
              type="button"
              onClick={() => setLimpando(true)}
              className="min-h-[44px] rounded px-3 text-sm text-neutral-400 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Limpar tudo
            </button>
          </div>
        </>
      )}
      </div>

      {limpando && (
        <ConfirmDialog
          title="Apagar todos os downloads?"
          message={`Para os downloads em andamento e apaga ${data ? formatBytes(data.bytes) : 'tudo'} baixados nesta pasta. Os cursos e o progresso ficam; as aulas voltam a tocar pela internet.`}
          confirmLabel="Apagar"
          danger
          onConfirm={() => void limpar()}
          onCancel={() => setLimpando(false)}
        />
      )}
      {removendo && (
        <ConfirmDialog
          title={`Remover o download de "${removendo.titulo}"?`}
          message="Apaga as aulas e os materiais baixados deste curso. O curso e o progresso ficam."
          confirmLabel="Remover"
          danger
          onConfirm={() => void remover()}
          onCancel={() => setRemovendo(null)}
        />
      )}
    </section>
  );
}

export default function Settings() {
  const { data: info } = useQuery({ queryKey: ['info'], queryFn: api.getInfo });
  const [countdown, setCountdown] = useState<number>(() => getPref('player.countdownSeconds', 20));
  const [autoplay, setAutoplay] = useState<boolean>(() => getPref('player.autoplay', true));
  // A mesma chave que a aba Cursos lê (libView).
  const [tema, setTema] = useState<Tema>(temaSalvo);
  const [visao, setVisao] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem('libView') === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const { data: categorias } = useCollections();
  const [apagando, setApagando] = useState<Collection | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-neutral-400 hover:text-neutral-200">
        <ArrowLeft size={16} /> Categorias
      </Link>
      <h1 className="mt-3 mb-6 text-2xl font-semibold tracking-tight">Configurações</h1>

      {notice && (
        <div className="mb-6">
          <Banner tone="info">{notice}</Banner>
        </div>
      )}

      <SecaoConta onNotice={setNotice} />
      <PainelDownloads />

      <section className="mb-8">
        <h2 className="mb-3 text-sm font-semibold text-neutral-300">Aparência</h2>
        <div className="divide-y divide-neutral-800 rounded-lg bg-neutral-900">
        <div className="flex min-h-[56px] items-center justify-between gap-3 px-3 py-2 text-sm">
          Tema
          <div className="inline-flex overflow-hidden rounded-lg border border-neutral-800" role="radiogroup" aria-label="Tema">
            {([['sistema', 'Sistema', Monitor], ['claro', 'Claro', Sun], ['escuro', 'Escuro', Moon]] as const).map(([t, rotulo, Icone]) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={tema === t}
                aria-label={rotulo}
                title={rotulo}
                onClick={() => {
                  setTema(t);
                  aplicarTema(t);
                }}
                className={`grid min-h-[40px] min-w-[44px] place-items-center px-3 ${tema === t ? 'bg-neutral-700 text-neutral-50' : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800'}`}
              >
                <Icone size={18} aria-hidden />
              </button>
            ))}
          </div>
        </div>
        <div className="flex min-h-[56px] items-center justify-between gap-3 px-3 py-2 text-sm">
          Cursos em
          <div className="inline-flex overflow-hidden rounded-lg border border-neutral-800" role="radiogroup" aria-label="Cursos em">
            {(['grid', 'list'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={visao === v}
                onClick={() => {
                  setVisao(v);
                  try {
                    localStorage.setItem('libView', v);
                  } catch {
                    /* modo privado */
                  }
                }}
                className={`min-h-[40px] px-3 ${visao === v ? 'bg-neutral-700 text-neutral-50' : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800'}`}
              >
                {v === 'grid' ? 'Grade' : 'Lista'}
              </button>
            ))}
          </div>
        </div>
        </div>
      </section>

      <section className="mb-8">
        <h2 className="mb-3 text-sm font-semibold text-neutral-300">Reprodução</h2>
        <div className="divide-y divide-neutral-800 rounded-lg bg-neutral-900">
          <label className="flex min-h-[56px] items-center justify-between gap-3 px-3 py-2 text-sm">
            Segundos do contador de fim
            <div className="w-24 shrink-0">
              <TextField
                type="number"
                min={3}
                max={120}
                value={countdown}
                onChange={(e) => { const n = Number(e.target.value); setCountdown(n); setPref('player.countdownSeconds', n); }}
                className="w-full text-right"
              />
            </div>
          </label>
          <div className="flex min-h-[56px] items-center justify-between gap-3 px-3 py-2 text-sm">
            Avançar automaticamente ao fim (padrão)
            <Interruptor
              ligado={autoplay}
              rotulo="Avançar automaticamente ao fim"
              onMudar={(v) => { setAutoplay(v); setPref('player.autoplay', v); }}
            />
          </div>
        </div>
      </section>

      <SecaoArmazenamento onNotice={setNotice} />

      <section className="mb-8">
        <h2 className="mb-1 text-sm font-semibold text-red-400">Apagar categoria</h2>
        <p className="mb-3 text-sm text-neutral-500">
          Apaga a categoria e o que está nela: cursos, PDFs e flashcards. Os arquivos no seu computador e os downloads ficam.
        </p>
        {(categorias ?? []).length === 0 ? (
          <div className="text-sm text-neutral-600">Nenhuma categoria.</div>
        ) : (
          <div className="divide-y divide-neutral-800 rounded-lg bg-neutral-900">
            {(categorias ?? []).map((c) => (
              <div key={c.id} className="flex items-center justify-between px-3 py-1 text-sm">
                <span className="truncate">
                  {c.emoji && <span className="mr-2" aria-hidden>{c.emoji}</span>}
                  {c.name}
                </span>
                <button
                  type="button"
                  onClick={() => setApagando(c)}
                  aria-label={`Apagar a categoria ${c.name}`}
                  title="Apagar categoria"
                  className="grid h-11 w-11 shrink-0 place-items-center rounded text-neutral-400 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <X size={18} aria-hidden />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {apagando && (
        <ApagarCategoria
          categoria={apagando}
          onFeito={(m) => {
            setApagando(null);
            setNotice(m);
          }}
          onCancelar={() => setApagando(null)}
        />
      )}

      {/* Versão do build — para saber quando houve uma atualização de verdade. */}
      <footer className="mt-10 border-t border-neutral-900 pt-4 text-xs text-neutral-600">
        Astroflix · versão {info?.version ?? '—'}
      </footer>

    </div>
  );
}
