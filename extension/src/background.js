// Fica de olho nos vídeos que cada aba pede (o .m3u8 que o player carrega, que
// nunca aparece no HTML) e guarda, por aba, o endereço e os cabeçalhos com que o
// navegador o pediu: o Astroflix baixa com eles, como se fosse este navegador,
// já logado no site.

import { baixarComYtDlp, baixarConferido, baixarDireto, conferir, nomeLimpo, PASTA, prepararAcesso, temYtDlpNoHost, vigiarDownloads } from './popup/baixar';

// Com a barra no fim também ("…_preview.mp4/?verify=…": há site que serve assim).
const MIDIA = /\.(m3u8|mpd|mp4|m4v|webm|mov)\/?(\?|#|$)/i;
// Pedaços de um vídeo (segmentos do HLS, faixas do DASH): não são o vídeo.
const PEDACO = /\.(ts|m4s|aac|vtt)(\?|$)|[/_-](seg|segment|chunk|frag)[-_]?\d+/i;
// Só estes cabeçalhos interessam para baixar de novo; o resto é do navegador.
const UTEIS = new Set(['authorization', 'cookie', 'referer', 'origin', 'user-agent']);
// Página com muitos vídeos (uma grade de prévias) pede dezenas: o "baixar tudo" precisa de todos.
const MAX_POR_ABA = 400;

const chave = (tabId) => `aba:${tabId}`;

async function guardar(tabId, item) {
  const k = chave(tabId);
  const atual = (await chrome.storage.session.get(k))[k] ?? [];
  // Pedido de novo (voltou a uma aula já vista): vai para o fim com a hora nova,
  // que é o que o "Importar a página toda" usa para saber qual vídeo a aula abriu.
  const lista = [...atual.filter((x) => x.url !== item.url), item].slice(-MAX_POR_ABA);
  await chrome.storage.session.set({ [k]: lista });
  const n = new Set(lista.filter((x) => x.pagina === item.pagina).map((x) => x.url)).size;
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' });
}

// Páginas da própria extensão (no Chrome chrome-extension://, no Firefox moz-extension://).
const DA_EXTENSAO = /^(chrome|moz)-extension:/;

function aoPedirMidia(d) {
  {
    if (d.tabId < 0 || !/^https?:/.test(d.url)) return;
    // A aba do "Baixar direto" pedindo o .m3u8 não é aula nova (senão baixaria em laço).
    // (no Firefox quem pediu vem em originUrl, não em initiator)
    if (DA_EXTENSAO.test(d.initiator ?? d.originUrl ?? '')) return;
    // 'media' é o src de um <video>/<audio> pedido direto, mesmo sem extensão no endereço.
    if ((!MIDIA.test(d.url) && d.type !== 'media') || PEDACO.test(d.url)) return;
    // O próprio Astroflix tocando uma aula não é vídeo novo.
    if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(d.url)) return;
    const cabecalhos = (d.requestHeaders ?? [])
      .filter((h) => UTEIS.has(h.name.toLowerCase()) && h.value)
      .map((h) => ({ nome: h.name, valor: h.value }));
    // Com Promise, não callback: o browser.* do Firefox não aceita callback.
    void chrome.tabs
      .get(d.tabId)
      .then((tab) => {
        if (!tab || DA_EXTENSAO.test(tab.url ?? '')) return;
        const item = { url: d.url, pagina: tab.url ?? null, cabecalhos, quando: Date.now() };
        void guardar(d.tabId, item);
      })
      .catch(() => {});
  }
}

// O 'extraHeaders' (que traz Cookie e Referer no Chrome) não existe no Firefox,
// que já manda todos os cabeçalhos: lá a opção desconhecida derrubaria o listener.
try {
  chrome.webRequest.onSendHeaders.addListener(aoPedirMidia, { urls: ['<all_urls>'] }, ['requestHeaders', 'extraHeaders']);
} catch {
  chrome.webRequest.onSendHeaders.addListener(aoPedirMidia, { urls: ['<all_urls>'] }, ['requestHeaders']);
}

// Aba fechada: esquece. Página nova (inclusive troca de aula num site em
// JavaScript): o contador passa a contar só os vídeos dela.
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove(chave(tabId)));
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url) return;
  const k = chave(tabId);
  const lista = (await chrome.storage.session.get(k))[k] ?? [];
  const n = new Set(lista.filter((x) => x.pagina === info.url).map((x) => x.url)).size;
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' });
});

// ---------- Importar a página toda ----------

// A página lista as aulas (no Ferretto, cada uma num <p class="text-sm
// font-family-body text-body font-semibold">). Para cada uma: clica, espera o
// player pedir o vídeo novo e manda para a playlist com o texto como título. Roda
// aqui, e não no popup, porque o popup fecha quando perde o foco; o progresso
// fica em storage.session e o popup o mostra ao reabrir.

const LOTE = 'lote';
// Quanto esperar o vídeo de uma aula: a que não tem vídeo custa esse tempo inteiro.
const ESPERA_MS = 20_000;
let parar = false;

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const estado = async (patch) => {
  const atual = (await chrome.storage.session.get(LOTE))[LOTE] ?? {};
  await chrome.storage.session.set({ [LOTE]: { ...atual, ...patch } });
};

async function apiDoApp(caminho, corpo) {
  const { porta, chave: c } = await chrome.storage.local.get(['porta', 'chave']);
  const res = await fetch(`http://127.0.0.1:${porta}${caminho}`, {
    method: 'POST',
    headers: { 'X-Astroflix-Chave': c, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error ?? `HTTP ${res.status}`);
  return r;
}

// O vídeo que apareceu depois de `desde` (a lista do HLS/DASH antes de um .mp4).
async function videoNovo(tabId, desde, usados) {
  const k = chave(tabId);
  const fim = Date.now() + ESPERA_MS;
  while (Date.now() < fim && !parar) {
    const lista = ((await chrome.storage.session.get(k))[k] ?? []).filter((x) => x.quando >= desde && !usados.has(x.url));
    if (lista.length) {
      // Um instante para a lista principal chegar antes das de cada qualidade.
      await dormir(1200);
      const depois = ((await chrome.storage.session.get(k))[k] ?? []).filter((x) => x.quando >= desde && !usados.has(x.url));
      return depois.find((x) => /\.(m3u8|mpd)(\?|$)/i.test(x.url)) ?? depois[0];
    }
    await dormir(400);
  }
  return null;
}

async function importarPagina({ tabId, seletor, playlist, modulo }) {
  parar = false;
  const [{ result: titulos }] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [seletor],
    func: (sel) => [...document.querySelectorAll(sel)].map((e) => e.innerText.replace(/\s+/g, ' ').trim()),
  });
  await estado({ ativo: true, total: titulos.length, feitos: 0, falhas: [], atual: null, playlist, terminou: null });
  const usados = new Set();
  // O vídeo que já está tocando quando começa: é o da aula aberta, que pode ser a primeira.
  const k = chave(tabId);
  const jaTocando = ((await chrome.storage.session.get(k))[k] ?? []).slice(-1)[0] ?? null;
  const falhas = [];
  for (let i = 0; i < titulos.length && !parar; i++) {
    const titulo = titulos[i] || `Aula ${i + 1}`;
    await estado({ atual: `${i + 1}. ${titulo}` });
    const desde = Date.now();
    // Clica no que é clicável em volta do parágrafo (o item da lista), ou nele.
    await chrome.scripting
      .executeScript({
        target: { tabId },
        args: [seletor, i],
        func: (sel, n) => {
          const el = document.querySelectorAll(sel)[n];
          if (!el) return false;
          el.scrollIntoView({ block: 'center' });
          const alvo = el.closest('a, button, [role=button], [onclick], li') ?? el;
          alvo.click();
          return true;
        },
      })
      .catch(() => null);
    let v = await videoNovo(tabId, desde, usados);
    // A primeira aula já estava aberta e não pediu o vídeo de novo ao ser clicada.
    // Só a primeira: em outra posição, seria o vídeo de outra aula com este título.
    if (!v && i === 0 && jaTocando && !usados.has(jaTocando.url)) v = jaTocando;
    if (!v) {
      falhas.push(`${titulo}: nenhum vídeo novo em ${ESPERA_MS / 1000} s`);
      await estado({ falhas });
      continue;
    }
    usados.add(v.url);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    try {
      await apiDoApp(`/api/extensao/playlists/${playlist}/itens`, {
        url: v.url,
        titulo,
        pagina: tab?.url ?? v.pagina,
        cabecalhos: v.cabecalhos ?? [],
        modulo,
      });
      const atual = (await chrome.storage.session.get(LOTE))[LOTE];
      await estado({ feitos: (atual?.feitos ?? 0) + 1 });
    } catch (e) {
      falhas.push(`${titulo}: ${e.message}`);
      await estado({ falhas });
    }
  }
  await estado({ ativo: false, atual: null, terminou: parar ? 'parado' : 'ok' });
}

// ---------- Seguir o botão "Próxima" ----------

// Plataformas como a do Ferretto não abrem outra aula pelo clique na lista (o
// laço acima fica parado depois da primeira), mas têm o botão "Próxima". Aqui:
// manda a aula aberta (título da página + o vídeo que o player pediu), clica em
// Próxima, espera o vídeo novo e repete, até não haver Próxima ou a aula não trocar.

const SELETORES_DE_TITULO = ['span.font-family-headlines', 'h1', 'h2'];
const MAX_AULAS = 500;

async function tituloDaAba(tabId) {
  const [r] = await chrome.scripting
    .executeScript({
      target: { tabId },
      args: [SELETORES_DE_TITULO],
      func: (seletores) => {
        for (const s of seletores) {
          const t = [...document.querySelectorAll(s)].map((e) => e.innerText.replace(/\s+/g, ' ').trim()).find((x) => x && x.length < 150);
          if (t) return t;
        }
        return document.title;
      },
    })
    .catch(() => [null]);
  return r?.result ?? '';
}

// Clica no botão (ou link) visível e habilitado cujo texto começa com `texto`
// ("Próxima", "Próxima aula"), sem ligar para acento e maiúscula. A página tem
// mais de um "Próxima" (o de dentro da aula, que troca a questão, e o que vai
// para a próxima aula). No Ferretto, a aula de vídeo tem o título num
// <span class="font-family-headlines text-headings text-xl sm:text-2xl font-semibold leading-8">:
// - com esse título: o "Próxima" logo abaixo do <video> (o mais perto, de
//   preferência na mesma coluna); sem <video> visível (player num iframe), o
//   logo abaixo do título;
// - sem ele (Gabarito de questões, texto): o botão com as classes
//   `text-sm font-family-body` (havendo dois, o segundo: o primeiro troca a questão).
// Depois vêm os outros, na ordem da página. `tentativa`: qual da lista clicar
// (0 = o preferido; a aula que não trocou tenta o seguinte). Devolve quantos há.
const CLASSES_DO_TITULO = ['font-family-headlines', 'text-headings', 'text-xl', 'sm:text-2xl', 'font-semibold', 'leading-8'];
const CLASSES_DO_BOTAO = ['text-sm', 'font-family-body'];

async function clicarNoBotao(tabId, texto, tentativa = 0) {
  const [r] = await chrome.scripting
    .executeScript({
      target: { tabId },
      args: [texto, tentativa, CLASSES_DO_TITULO, CLASSES_DO_BOTAO],
      func: (txt, ind, classesTitulo, classesBotao) => {
        const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
        const alvo = norm(txt);
        const visivel = (e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
        };
        const temClasses = (e, cs) => cs.every((c) => e.classList.contains(c));
        const todos = [...document.querySelectorAll('button, a, [role=button]')].filter(
          (e) => visivel(e) && !e.disabled && e.getAttribute('aria-disabled') !== 'true' && norm(e.innerText || e.getAttribute('aria-label') || '').startsWith(alvo),
        );
        const titulo = [...document.querySelectorAll('span')].find((e) => temClasses(e, classesTitulo) && visivel(e));
        // O gabarito de questões (span "Gabarito" com font-normal font-family-body
        // text-headings text-lg sm:text-md) pode ter também o título de aula de vídeo
        // na tela: aí "abaixo do vídeo" acertava o Próxima errado e a aula não trocava.
        const gabarito = [...document.querySelectorAll('span')].some(
          (e) => temClasses(e, ['font-normal', 'font-family-body', 'text-headings', 'text-lg', 'sm:text-md']) && visivel(e) && /gabarito/i.test(e.textContent ?? ''),
        );
        let preferidos = [];
        let regra;
        if (titulo && !gabarito) {
          // O vídeo da aula: o maior visível (um preview pequeno não conta).
          const video = [...document.querySelectorAll('video')]
            .filter(visivel)
            .sort((a, b) => {
              const ra = a.getBoundingClientRect();
              const rb = b.getBoundingClientRect();
              return rb.width * rb.height - ra.width * ra.height;
            })[0];
          const ancora = (video ?? titulo).getBoundingClientRect();
          regra = video ? 'abaixo do vídeo' : 'abaixo do título';
          // Os dois retângulos são da mesma tela: a distância vale mesmo com o botão fora dela.
          const abaixo = todos
            .map((e) => {
              const r = e.getBoundingClientRect();
              return { e, d: r.top - ancora.bottom, mesmaColuna: r.right > ancora.left && r.left < ancora.right };
            })
            .filter((x) => x.d >= -8);
          abaixo.sort((a, b) => (a.mesmaColuna === b.mesmaColuna ? a.d - b.d : a.mesmaColuna ? -1 : 1));
          preferidos = abaixo.map((x) => x.e);
        } else {
          regra = gabarito ? 'Gabarito: classe text-sm font-family-body' : 'classe text-sm font-family-body';
          // A classe no próprio botão, no texto dentro dele ou num elemento clicável
          // que não é <button>/<a> (um div com onClick): esse entra pelo texto.
          const comClasse = todos.filter((e) => temClasses(e, classesBotao) || [...e.querySelectorAll('*')].some((d) => temClasses(d, classesBotao)));
          for (const el of document.querySelectorAll('*')) {
            if (!temClasses(el, classesBotao) || !visivel(el) || !norm(el.innerText || '').startsWith(alvo)) continue;
            const alvoDoClique = el.closest('button, a, [role=button]') ?? el;
            if (alvoDoClique.disabled || comClasse.some((c) => c === alvoDoClique || c.contains(alvoDoClique) || alvoDoClique.contains(c))) continue;
            comClasse.push(alvoDoClique);
          }
          // Na ordem da página (o "segundo" é o segundo de cima para baixo).
          comClasse.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
          preferidos = comClasse.length >= 2 ? [comClasse[1], comClasse[0], ...comClasse.slice(2)] : comClasse;
        }
        const ordem = [...preferidos, ...todos.filter((e) => !preferidos.includes(e))];
        const b = ordem[ind];
        if (!b) return { clicou: false, total: ordem.length, regra };
        b.scrollIntoView({ block: 'center' });
        b.click();
        return { clicou: true, total: ordem.length, regra };
      },
    })
    .catch(() => [null]);
  return r?.result ?? { clicou: false, total: 0 };
}

// Aula sem vídeo que dê para baixar (texto, exercício, player protegido): é
// pulada, fica na lista "Puladas" e a extensão segue para a próxima. Para só sem
// "Próxima", se a aula não trocar depois do clique ou depois de muitas puladas
// seguidas (a página provavelmente parou de responder).
const MAX_PULADAS_SEGUIDAS = 15;

// No Ferretto, o fim do bloco de aulas abre um popup do Simulado (um
// <span class="text-headings font-family-headlines text-lg font-semibold"> com
// "Simulado"): dali em diante não há mais aula para a playlist, então a importação para.
async function abriuSimulado(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () =>
        [...document.querySelectorAll('span.text-headings.font-family-headlines.text-lg.font-semibold')].some((el) => {
          const caixa = el.getBoundingClientRect();
          return caixa.width > 0 && caixa.height > 0 && /simulado/i.test(el.textContent ?? '');
        }),
    });
    return r?.result === true;
  } catch {
    return false;
  }
}

async function importarSeguindo({ tabId, playlist, modulo, textoBotao }) {
  parar = false;
  await estado({ ativo: true, total: null, feitos: 0, falhas: [], atual: null, playlist, terminou: null });
  const k = chave(tabId);
  const usados = new Set();
  const falhas = [];
  let desde = 0;
  // A aula trocou se o título ou o endereço da aba mudou: duas questões seguidas
  // do gabarito podem ter o mesmo título, mas não o mesmo endereço.
  let ultimaMarca = null;
  const marca = async (titulo) => `${titulo}|${(await chrome.tabs.get(tabId).catch(() => null))?.url ?? ''}`;
  let regra = '';
  let puladasSeguidas = 0;
  let fim = 'ok';
  // O botão clicado na última volta (a posição na ordem de clicarNoBotao): se a
  // aula não trocar, tenta o seguinte.
  let indiceUsado = 0;
  let botoes = 0;
  let n = 0;
  while (n < MAX_AULAS && !parar) {
    let v;
    if (n === 0) {
      // A aula aberta: o último vídeo que ela pediu; sem nenhum, espera um pouco.
      const lista = (await chrome.storage.session.get(k))[k] ?? [];
      v = lista.filter((x) => /\.(m3u8|mpd)(\?|$)/i.test(x.url)).slice(-1)[0] ?? lista.slice(-1)[0];
      v ??= await videoNovo(tabId, Date.now(), usados);
    } else v = await videoNovo(tabId, desde, usados);
    if (parar) break;
    if (await abriuSimulado(tabId)) {
      fim = 'abriu o Simulado';
      break;
    }

    // O título troca junto com o vídeo, às vezes um instante depois.
    await dormir(800);
    let titulo = await tituloDaAba(tabId);
    let m = await marca(titulo);
    if (n > 0 && m === ultimaMarca) {
      await dormir(2000);
      titulo = await tituloDaAba(tabId);
      m = await marca(titulo);
    }
    // Clicou e nada mudou (nem vídeo, nem título, nem endereço): era um "Próxima"
    // de dentro da aula. Tenta o botão seguinte; sem mais nenhum, a página travou ou acabou.
    if (!v && n > 0 && m === ultimaMarca) {
      if (indiceUsado + 1 < botoes) {
        indiceUsado++;
        desde = Date.now();
        const r = await clicarNoBotao(tabId, textoBotao, indiceUsado);
        botoes = r.total;
        if (r.clicou) continue;
      }
      fim = `a aula "${titulo}" não trocou depois de "${textoBotao}" (botão escolhido pela regra: ${regra || '?'})`;
      break;
    }
    titulo ||= `Aula ${n + 1}`;
    await estado({ atual: `${n + 1}. ${titulo}` });

    if (!v) {
      falhas.push(`${titulo} (sem vídeo)`);
      puladasSeguidas++;
      await estado({ falhas });
      if (puladasSeguidas >= MAX_PULADAS_SEGUIDAS) {
        fim = `${MAX_PULADAS_SEGUIDAS} aulas seguidas sem vídeo`;
        break;
      }
    } else {
      puladasSeguidas = 0;
      usados.add(v.url);
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      try {
        await apiDoApp(`/api/extensao/playlists/${playlist}/itens`, {
          url: v.url,
          titulo,
          pagina: tab?.url ?? v.pagina,
          cabecalhos: v.cabecalhos ?? [],
          modulo,
        });
        const atual = (await chrome.storage.session.get(LOTE))[LOTE];
        await estado({ feitos: (atual?.feitos ?? 0) + 1 });
      } catch (e) {
        falhas.push(`${titulo} (${e.message})`);
        await estado({ falhas });
      }
    }
    n++;
    ultimaMarca = m;
    desde = Date.now();
    indiceUsado = 0;
    const r = await clicarNoBotao(tabId, textoBotao, 0);
    botoes = r.total;
    regra = r.regra ?? '';
    if (!r.clicou) break; // sem "Próxima": era a última aula
    // O popup do Simulado abre logo depois do clique: sem esperar os 20 s do vídeo novo.
    await dormir(1500);
    if (await abriuSimulado(tabId)) {
      fim = 'abriu o Simulado';
      break;
    }
  }
  await estado({ ativo: false, atual: null, terminou: parar ? 'parado' : fim });
}

chrome.runtime.onMessage.addListener((m, _remetente, responder) => {
  if (m?.tipo === 'importar-seguindo') {
    void importarSeguindo(m).catch((e) => estado({ ativo: false, terminou: `erro: ${e.message}` }));
    responder({ ok: true });
  } else if (m?.tipo === 'importar-pagina') {
    void importarPagina(m).catch((e) => estado({ ativo: false, terminou: `erro: ${e.message}` }));
    responder({ ok: true });
  } else if (m?.tipo === 'baixar-um' && _remetente.tab?.id != null) {
    // O botão que aparece sobre o vídeo/imagem (hover.js): responde quando terminar.
    baixarUm(_remetente.tab.id, m)
      .then(responder)
      .catch((e) => responder({ ok: false, erro: e.message }));
    return true;
  } else if (m?.tipo === 'baixar-tudo') {
    void baixarTudo(m.tabId).catch((e) => estadoTudo(m.tabId, { ativo: false, erro: e.message }));
    responder({ ok: true });
  } else if (m?.tipo === 'parar-lote') {
    parar = true;
    responder({ ok: true });
  }
});

// ---------- Udemy: o app pede, a extensão busca ----------

// O endereço do vídeo de cada aula da Udemy é assinado e vence em horas, então o
// app não o guarda: a cada 30 s a extensão pergunta quais aulas vêm a seguir no
// download (GET /api/extensao/udemy/pedidos), pede à Udemy aqui, com a sessão
// deste Chrome (onde a pessoa já assiste, sem o anti-robô que barra o Chrome
// invisível do app), e devolve. Sem pedidos, é só um GET no localhost.

const CAMPOS_ASSET = 'asset_type,length,media_sources,stream_urls,media_license_token,course_is_drmed';
const AULA_UDEMY = /^(https:\/\/[^/]+)\/course\/[^/]+\/learn\/lecture\/(\d+)#curso=(\d+)$/;

chrome.alarms.get('udemy', (a) => {
  if (!a) chrome.alarms.create('udemy', { periodInMinutes: 0.5 });
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'udemy') void atenderUdemy();
});

// A chave do arquivo que o app grava na pasta da extensão vence a guardada.
async function chaveAtual() {
  try {
    const r = await fetch(chrome.runtime.getURL('astroflix.json'), { cache: 'no-store' });
    if (r.ok) {
      const c = await r.json();
      if (typeof c.chave === 'string' && c.chave) return c.chave;
    }
  } catch {
    /* carregada de outra pasta */
  }
  return (await chrome.storage.local.get('chave')).chave ?? null;
}

let atendendo = false;
async function atenderUdemy() {
  if (atendendo) return;
  atendendo = true;
  try {
    const { porta } = await chrome.storage.local.get('porta');
    const c = await chaveAtual();
    if (!porta || !c) return;
    const base = `http://127.0.0.1:${porta}`;
    const r = await fetch(`${base}/api/extensao/udemy/pedidos`, { headers: { 'X-Astroflix-Chave': c }, signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (!r?.ok) return;
    const { aulas = [] } = await r.json();
    if (!aulas.length) return;
    const respostas = [];
    for (const url of aulas) respostas.push(await aulaDaUdemy(url).catch((e) => ({ url, status: null, erro: String(e?.message ?? e) })));
    await fetch(`${base}/api/extensao/udemy/enderecos`, {
      method: 'POST',
      headers: { 'X-Astroflix-Chave': c, 'Content-Type': 'application/json' },
      body: JSON.stringify({ aulas: respostas }),
    }).catch(() => null);
  } finally {
    atendendo = false;
  }
}

async function aulaDaUdemy(url) {
  const m = AULA_UDEMY.exec(url);
  if (!m) return { url, status: null };
  const [, origem, aula, curso] = m;
  const caminho = `/api-2.0/users/me/subscribed-courses/${curso}/lectures/${aula}/?fields[lecture]=asset&fields[asset]=${CAMPOS_ASSET}`;
  const tok = (await chrome.cookies.get({ url: origem, name: 'access_token' }).catch(() => null))?.value;
  const headers = { Accept: 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest' };
  if (tok) Object.assign(headers, { Authorization: `Bearer ${tok}`, 'X-Udemy-Authorization': `Bearer ${tok}` });
  let status = null;
  let asset = null;
  try {
    const r = await fetch(origem + caminho, { headers, credentials: 'include' });
    status = r.status;
    if (r.ok) asset = (await r.json()).asset ?? null;
  } catch {
    /* tenta pela aba */
  }
  // Recusado aqui (o Cloudflare às vezes quer a página): pede de dentro de uma aba da Udemy aberta.
  if (!asset) {
    const [aba] = await chrome.tabs.query({ url: `${origem}/*` });
    if (aba?.id) {
      const [res] = await chrome.scripting
        .executeScript({
          target: { tabId: aba.id },
          args: [caminho],
          func: async (c) => {
            const t = (document.cookie.match(/(?:^|; )access_token=([^;]+)/) || [])[1];
            const h = { Accept: 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest' };
            if (t) Object.assign(h, { Authorization: `Bearer ${t}`, 'X-Udemy-Authorization': `Bearer ${t}` });
            const r = await fetch(c, { headers: h, credentials: 'include' });
            return { status: r.status, asset: r.ok ? ((await r.json()).asset ?? null) : null };
          },
        })
        .catch(() => [null]);
      if (res?.result) ({ status, asset } = res.result);
    }
  }
  // Para o download: os cookies da Udemy (a chave do HLS sai do domínio dela) e o User-Agent deste Chrome.
  const cookies = await chrome.cookies.getAll({ domain: new URL(origem).hostname.replace(/^www\./, '') }).catch(() => []);
  const cabecalhos = [{ nome: 'User-Agent', valor: navigator.userAgent }];
  if (cookies.length) cabecalhos.push({ nome: 'Cookie', valor: cookies.map((k) => `${k.name}=${k.value}`).join('; ') });
  return { url, status, asset, cabecalhos };
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.tipo === 'udemy-agora') void atenderUdemy();
});

// ---------- Downloads só com clique ----------

// Nada é baixado sem a pessoa pedir: só o clique na extensão (baixar tudo) e o
// botão sobre a mídia. Houve um "baixar sozinho" cada vídeo que tocava com o app
// fechado; saiu porque baixava sem ninguém clicar.

vigiarDownloads();

// O que já foi baixado nesta sessão (por endereço e por caminho sem assinatura).
const JA_BAIXADOS = 'baixadosSozinho';

// ---------- Baixar todas as mídias da página ----------

// O clique na extensão pega tudo o que a página mostra (imagens, vídeos, áudios),
// sempre na maior versão que ela oferece, e baixa para Downloads/Astroflix/<página>.
// Roda aqui porque o popup fecha ao perder o foco. Cada arquivo é conferido pelos
// bytes antes (só mídia chega ao disco) e a extensão do nome é a do conteúdo.

const SIMULTANEOS_TUDO = 4;
const MAX_TUDO = 400;
// A mesma lista do botão sobre a mídia: o que já foi salvo por ele não vai de novo.
const JA_TUDO = JA_BAIXADOS;
const caminhoDe = (url) => {
  try {
    const u = new URL(url);
    return u.host + u.pathname.replace(/\/+$/, ''); // sem a assinatura (muda a cada pedido) e sem a barra do fim
  } catch {
    return url;
  }
};

const estadoTudo = async (tabId, patch) => {
  const k = `tudo:${tabId}`;
  const atual = (await chrome.storage.session.get(k))[k] ?? {};
  await chrome.storage.session.set({ [k]: { ...atual, ...patch } });
};

// Roda dentro da página (e de cada iframe): só pode usar o que está aqui dentro.
function coletarMidias() {
  const abs = (u) => {
    if (!u) return null;
    try {
      const x = new URL(u, location.href);
      return /^https?:$/.test(x.protocol) ? x.href.replace(/#.*$/, '') : null;
    } catch {
      return null;
    }
  };
  // O maior candidato do srcset: pelo "w" (largura) ou, sem ele, pelo "x" (densidade).
  const maiorDoSrcset = (ss) => {
    let melhor = null;
    let nota = -1;
    for (const parte of (ss || '').split(/,\s+(?=\S)/)) {
      const [u, d = '1x'] = parte.trim().split(/\s+/);
      const n = d.endsWith('w') ? parseFloat(d) : d.endsWith('x') ? parseFloat(d) * 1000 : 0;
      if (u && n > nota) {
        nota = n;
        melhor = u;
      }
    }
    return melhor;
  };
  const IMG = /\.(jpe?g|png|gif|webp|avif|heic)(\?|$)/i;
  const VID = /\.(mp4|m4v|webm|mov)(\?|$)/i;
  const AUD = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)(\?|$)/i;
  const itens = [];
  const add = (url, grupo, nome) => {
    const a = abs(url);
    if (a && !/\.svg(\?|$)/i.test(a)) itens.push({ url: a, grupo, nome: (nome || '').replace(/\s+/g, ' ').trim().slice(0, 100) });
  };
  const pequena = (el) => {
    const w = el.naturalWidth || el.width || 0;
    const h = el.naturalHeight || el.height || 0;
    return w > 0 && h > 0 && w < 100 && h < 100; // ícones, avatares, pixels de rastreio
  };
  for (const img of document.querySelectorAll('img')) {
    if (pequena(img)) continue;
    const nome = img.alt || img.title;
    // A miniatura que abre a imagem grande: vale a grande.
    const link = img.closest('a[href]');
    if (link && IMG.test(link.href)) {
      add(link.href, 'imagem', nome);
      continue;
    }
    const pic = img.parentElement?.tagName === 'PICTURE' ? [...img.parentElement.querySelectorAll('source[srcset]')].map((s) => maiorDoSrcset(s.srcset)).filter(Boolean) : [];
    const ds = img.dataset || {};
    add(
      maiorDoSrcset(img.srcset) || maiorDoSrcset(ds.srcset) || pic[0] || ds.src || ds.original || ds.lazySrc || img.currentSrc || img.src,
      'imagem',
      nome,
    );
  }
  for (const m of document.querySelectorAll('video, audio')) {
    const grupo = m.tagName === 'VIDEO' ? 'video' : 'audio';
    const fontes = [m.currentSrc, m.src, ...[...m.querySelectorAll('source[src]')].map((s) => s.src)].filter((u) => u && !u.startsWith('blob:'));
    // Várias <source> são o mesmo vídeo em formatos ou tamanhos diferentes: o
    // primeiro que o navegador escolheu (currentSrc) basta; o resto vai como reserva.
    if (fontes[0]) add(fontes[0], grupo, m.title || m.getAttribute('aria-label') || '');
  }
  for (const a of document.querySelectorAll('a[href]')) {
    if (VID.test(a.href)) add(a.href, 'video', a.innerText || a.title);
    else if (AUD.test(a.href)) add(a.href, 'audio', a.innerText || a.title);
    else if (IMG.test(a.href) && !a.querySelector('img')) add(a.href, 'imagem', a.innerText || a.title);
  }
  for (const meta of document.querySelectorAll('meta[property="og:image"], meta[property="og:video"], meta[property="og:video:url"], meta[property="og:audio"]')) {
    const p = meta.getAttribute('property');
    add(meta.content, p.includes('video') ? 'video' : p.includes('audio') ? 'audio' : 'imagem', '');
  }
  // Fundos em CSS (capas, banners), só os grandes.
  let n = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (++n > 5000) break;
    const bg = getComputedStyle(el).backgroundImage;
    if (!bg || bg === 'none' || !bg.includes('url(')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 150 || r.height < 150) continue;
    for (const m of bg.matchAll(/url\(["']?([^"')]+)["']?\)/g)) add(m[1], 'imagem', el.getAttribute('aria-label') || '');
  }
  return itens;
}

/** O nome da mídia: o texto que a página deu (alt, título) ou o nome do arquivo no endereço. */
function nomeDaMidia(item) {
  if (item.nome) return item.nome;
  try {
    const base = decodeURIComponent(new URL(item.url).pathname.split('/').filter(Boolean).pop() || '');
    return base.replace(/\.[a-z0-9]{2,5}$/i, '');
  } catch {
    return '';
  }
}

/** Dos .m3u8 que o player pediu, só as listas mestras (cada uma traz todas as qualidades). */
async function listasMestras(vistos) {
  const hls = vistos.filter((v) => /\.m3u8(\?|$)/i.test(v.url));
  const mestras = [];
  for (const v of hls) {
    const auth = v.cabecalhos.find((h) => h.nome.toLowerCase() === 'authorization')?.valor;
    const texto = await fetch(v.url, { credentials: 'include', headers: auth ? { Authorization: auth } : {}, signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => '');
    if (texto.includes('#EXT-X-STREAM-INF')) mestras.push(v);
  }
  // Sem nenhuma mestra (o site só usa uma qualidade): a última lista pedida.
  return mestras.length ? mestras : hls.slice(-1);
}

async function baixarTudo(idPedido) {
  // O progresso fica na chave da aba que o popup conhece, mesmo que a aba de verdade seja outra.
  const aba = await abaValida(idPedido);
  const tabId = aba.id;
  const pagina = nomeLimpo(aba.title || new URL(aba.url).hostname, 80) || 'Página';
  let pasta = `${PASTA}/${pagina}`;
  await chrome.storage.session.set({ [`tudo:${idPedido}`]: { ativo: true, pasta, total: 0, feitos: 0, recusados: 0, repetidos: 0, pagina: aba.url } });

  const quadros = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: coletarMidias }).catch(() => []);
  const daPagina = quadros.flatMap((q) => q.result ?? []);

  // Os vídeos que o player pediu pela rede (o HLS nunca aparece no HTML): os desta página.
  const k = `aba:${tabId}`;
  const vistos = ((await chrome.storage.session.get(k))[k] ?? []).filter((v) => v.pagina === aba.url);
  const mestras = await listasMestras(vistos);
  const mp4Vistos = vistos.filter((v) => !/\.(m3u8|mpd)\/?(\?|$)/i.test(v.url));

  // Um endereço só uma vez; o vídeo da rede leva os cabeçalhos (Authorization) junto.
  // O mesmo arquivo pedido com e sem a assinatura ("x.mp4/" e "x.mp4?verify=…") é um
  // só: vale o pedido mais recente, cuja assinatura ainda está valendo.
  const porUrl = new Map();
  for (const it of daPagina) if (!porUrl.has(caminhoDe(it.url))) porUrl.set(caminhoDe(it.url), { ...it, auth: null });
  for (const v of [...mp4Vistos].sort((a, b) => a.quando - b.quando)) {
    const c = caminhoDe(v.url);
    porUrl.set(c, { url: v.url, grupo: 'video', nome: porUrl.get(c)?.nome ?? '', cabecalhos: v.cabecalhos, auth: v.cabecalhos.find((h) => h.nome.toLowerCase() === 'authorization')?.valor ?? null });
  }
  const arquivos = [...porUrl.values()].slice(0, MAX_TUDO);

  const feitos = new Set((await chrome.storage.session.get(JA_TUDO))[JA_TUDO] ?? []);
  const ja = (url) => feitos.has(url) || feitos.has(caminhoDe(url));
  const novos = arquivos.filter((a) => !ja(a.url));
  const hlsNovos = mestras.filter((v) => !ja(v.url));
  const repetidos = arquivos.length - novos.length + (mestras.length - hlsNovos.length);
  const total = novos.length + hlsNovos.length;
  let feitosAgora = 0;
  let recusados = 0;
  const lembrar = async (url) => {
    feitos.add(url).add(caminhoDe(url));
    await chrome.storage.session.set({ [JA_TUDO]: [...feitos].slice(-3000) });
  };
  // Um arquivo só não ganha pasta nem número: vai direto para Downloads/Astroflix.
  const unico = total === 1;
  if (unico) pasta = PASTA;
  await estadoTudo(idPedido, { total, repetidos, pasta });

  let ordem = 0;
  const numero = () => (unico ? '' : `${String(++ordem).padStart(3, '0')} - `);

  // Com o host do app e o yt-dlp, os vídeos e áudios vão por ele (Referer, cookies e
  // User-Agent da página, o melhor vídeo com o melhor áudio), 2 por vez. As imagens
  // seguem pelo navegador.
  const comYtDlp = await temYtDlpNoHost();
  const pastaRel = pasta === PASTA ? '' : pasta.slice(PASTA.length + 1);
  const pelaFerramenta = [];
  if (comYtDlp) {
    const titulo = (await tituloDaAba(tabId)) || 'Vídeo';
    for (const v of hlsNovos.splice(0)) pelaFerramenta.push({ v, nome: `${numero()}${titulo}`, lembrar: v.url });
    for (const a of novos.filter((x) => x.grupo !== 'imagem')) {
      novos.splice(novos.indexOf(a), 1);
      pelaFerramenta.push({ v: { url: a.url, pagina: aba.url, cabecalhos: a.cabecalhos ?? [] }, nome: `${numero()}${nomeDaMidia(a) || 'Vídeo'}`, lembrar: a.url });
    }
  }
  const ferramenta = async () => {
    for (let t = pelaFerramenta.shift(); t; t = pelaFerramenta.shift()) {
      const r = await baixarComYtDlp(t.v, t.nome, pastaRel);
      if (r.ok) {
        feitosAgora++;
        await lembrar(t.lembrar);
      } else {
        recusados++;
        console.warn('[Astroflix] yt-dlp:', r.erro, t.v.url);
      }
      await estadoTudo(idPedido, { feitos: feitosAgora, recusados });
    }
  };
  const pelaFerramentaFeito = Promise.all([ferramenta(), ferramenta()]);

  // Sem o yt-dlp: os vídeos HLS, cada um numa aba da extensão, que escolhe a maior qualidade.
  for (const v of hlsNovos) {
    const titulo = `${numero()}${(await tituloDaAba(tabId)) || 'Vídeo'}`;
    try {
      await baixarDireto(v, titulo, pasta);
      await lembrar(v.url);
      feitosAgora++;
    } catch {
      recusados++;
    }
    await estadoTudo(idPedido, { feitos: feitosAgora, recusados });
  }

  // O resto: conferido pelos bytes, 4 por vez, na ordem da página.
  const fila = novos.map((a) => ({ ...a, n: numero() }));
  const trabalhador = async () => {
    for (let a = fila.shift(); a; a = fila.shift()) {
      // Cookie e Referer da página para a conferência e o download (site que só serve logado ou só para a própria página).
      await prepararAcesso(a.url, aba.url, a.cabecalhos ?? []);
      const tipo = await conferir(a.url, a.auth);
      if (!tipo) recusados++;
      else if (await baixarConferido(a.url, `${a.n}${nomeDaMidia(a) || tipo.grupo}`, tipo.ext, pasta, a.auth)) {
        feitosAgora++;
        await lembrar(a.url);
      } else recusados++;
      await estadoTudo(idPedido, { feitos: feitosAgora, recusados });
    }
  };
  await Promise.all(Array.from({ length: SIMULTANEOS_TUDO }, trabalhador));
  await pelaFerramentaFeito;
  await estadoTudo(idPedido, { ativo: false, feitos: feitosAgora, recusados, fim: Date.now() });
  chrome.action.setBadgeText({ tabId, text: feitosAgora ? String(feitosAgora) : '' });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#16a34a' });
}

// ---------- Salvar um só (o botão sobre o vídeo ou a imagem) ----------

/**
 * Salva a mídia em que a pessoa clicou. Um <video> com src blob: é tocado pelo
 * player em pedaços (HLS/DASH): aí o vídeo é o .m3u8 que a aba pediu, na maior
 * qualidade. O resto é conferido pelos bytes antes, como no baixar tudo.
 */
async function baixarUm(tabId, m) {
  const aba = await abaValida(tabId);
  // Um arquivo só: direto em Downloads/Astroflix, sem pasta da página.
  const pasta = PASTA;
  const k = `aba:${tabId}`;
  const vistos = ((await chrome.storage.session.get(k))[k] ?? []).filter((v) => v.pagina === aba.url);
  const authDe = (v) => v?.cabecalhos.find((h) => h.nome.toLowerCase() === 'authorization')?.valor ?? null;
  let url = m.url;
  let auth = null;

  // Vídeo, com o host do app e o yt-dlp: ele baixa com o Referer e os cookies da
  // página. Responde já (o botão mostra que começou); o fim aparece no ícone.
  if (m.grupo === 'video' && (await temYtDlpNoHost())) {
    const [hls] = (await listasMestras(vistos)).slice(-1);
    const direto = /^https?:/.test(url ?? '') ? vistos.filter((v) => caminhoDe(v.url) === caminhoDe(url)).pop() ?? { url, pagina: aba.url, cabecalhos: [] } : null;
    const alvo = direto ?? hls ?? vistos.filter((v) => !/\.(m3u8|mpd)\/?(\?|$)/i.test(v.url)).pop();
    if (!alvo) return { ok: false, erro: 'O player ainda não pediu o vídeo: dê play e tente de novo.' };
    const nome = m.nome || (await tituloDaAba(tabId)) || 'Vídeo';
    void baixarComYtDlp({ ...alvo, pagina: aba.url }, nome, '').then(async (r) => {
      chrome.action.setBadgeText({ tabId, text: r.ok ? '✓' : '!' });
      chrome.action.setBadgeBackgroundColor({ tabId, color: r.ok ? '#16a34a' : '#b45309' });
      if (!r.ok) console.warn('[Astroflix] yt-dlp:', r.erro, alvo.url);
    });
    return { ok: true, hls: true, ytdlp: true };
  }

  if (m.grupo === 'video' && (!url || !/^https?:/.test(url))) {
    const [hls] = (await listasMestras(vistos)).slice(-1);
    if (hls) {
      await baixarDireto(hls, m.nome || (await tituloDaAba(tabId)) || 'Vídeo', pasta);
      return { ok: true, hls: true };
    }
    const direto = vistos.filter((v) => !/\.(m3u8|mpd)\/?(\?|$)/i.test(v.url)).pop();
    if (!direto) return { ok: false, erro: 'O player ainda não pediu o vídeo: dê play e tente de novo.' };
    url = direto.url;
    auth = authDe(direto);
  } else {
    // O mesmo arquivo visto na rede traz a assinatura e o Authorization mais novos.
    const c = caminhoDe(url);
    const visto = vistos.filter((v) => caminhoDe(v.url) === c).pop();
    if (visto) {
      url = visto.url;
      auth = authDe(visto);
    }
  }
  if (!/^https?:/.test(url)) return { ok: false, erro: 'Esta mídia não tem endereço para baixar.' };
  const visto = vistos.filter((v) => caminhoDe(v.url) === caminhoDe(url)).pop();
  await prepararAcesso(url, aba.url, visto?.cabecalhos ?? []);
  const tipo = await conferir(url, auth);
  if (!tipo) return { ok: false, erro: 'Não salvei por segurança: o endereço não devolveu uma mídia.' };
  const ok = await baixarConferido(url, nomeDaMidia({ url, nome: m.nome }) || tipo.grupo, tipo.ext, pasta, auth);
  if (!ok) return { ok: false, erro: 'O Chrome não aceitou o download.' };
  const feitos = (await chrome.storage.session.get(JA_BAIXADOS))[JA_BAIXADOS] ?? [];
  await chrome.storage.session.set({ [JA_BAIXADOS]: [...feitos, url, caminhoDe(url)].slice(-3000) });
  return { ok: true };
}

/**
 * A aba pelo id ou, se ela não existe mais (o popup aberto com o DevTools em foco
 * pega a aba da janela do DevTools; o Chrome troca o id da aba ao ativar uma página
 * pré-carregada), a aba ativa da última janela normal.
 */
async function abaValida(tabId) {
  const aba = await chrome.tabs.get(tabId).catch(() => null);
  if (aba?.url) return aba;
  const janela = await chrome.windows.getLastFocused({ populate: true, windowTypes: ['normal'] }).catch(() => null);
  const ativa = janela?.tabs?.find((t) => t.active);
  if (!ativa) throw new Error('não achei a aba da página; clique nela e abra a extensão de novo');
  return ativa;
}

// Página pré-carregada ativada: o Chrome troca o id da aba. Os vídeos vistos vão junto.
chrome.tabs.onReplaced.addListener(async (novo, antigo) => {
  const k = `aba:${antigo}`;
  const lista = (await chrome.storage.session.get(k))[k];
  if (lista) await chrome.storage.session.set({ [`aba:${novo}`]: lista });
  await chrome.storage.session.remove(k);
});
