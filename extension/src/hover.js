// O botão de salvar que aparece no canto de um vídeo ou de uma imagem quando o
// mouse passa por cima. O clique manda ao background.js, que confere o arquivo
// pelos bytes e abre o "Salvar como" (a pessoa escolhe onde). Fica num shadow DOM
// fechado: o CSS da página não o desfigura e a página não lê nem clica nele.

(() => {
  if (window.__astroflixHover) return;
  window.__astroflixHover = true;

  const MINIMO = 100; // menor que isso é ícone, avatar ou pixel de rastreio
  const IMG = /\.(jpe?g|png|gif|webp|avif|heic)(\?|$)/i;

  const host = document.createElement('astroflix-salvar');
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0; display: none;';
  const raiz = host.attachShadow({ mode: 'closed' });
  raiz.innerHTML = `
    <style>
      button { all: unset; box-sizing: border-box; width: 34px; height: 34px; border-radius: 8px; display: grid; place-items: center;
        background: rgba(10,10,10,.82); color: #fafafa; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.5); }
      button:hover { background: #2563eb; }
      button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
      button[data-estado="ok"] { background: #16a34a; }
      button[data-estado="erro"] { background: #b45309; }
      svg { width: 18px; height: 18px; }
      @media (prefers-reduced-motion: no-preference) { button { transition: background .12s; } }
    </style>
    <button type="button" aria-label="Salvar como…" title="Salvar como…"></button>`;
  const botao = raiz.querySelector('button');
  const ICONES = {
    baixar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>',
    indo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="8" stroke-dasharray="30 20"/></svg>',
    ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>',
    erro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 7v6"/><path d="M12 17h.01"/></svg>',
  };
  const mostrarEstado = (e, titulo) => {
    botao.innerHTML = ICONES[e];
    botao.dataset.estado = e;
    botao.title = titulo ?? 'Salvar como…';
  };
  mostrarEstado('baixar');

  let alvo = null;
  let ocupado = false;
  let quadro = 0;

  const montar = () => {
    if (!host.isConnected) (document.body ?? document.documentElement).appendChild(host);
  };

  const grande = (el) => {
    const r = el.getBoundingClientRect();
    return r.width >= MINIMO && r.height >= MINIMO;
  };

  // O vídeo ou a imagem sob o ponteiro, mesmo coberto pelos controles do player.
  function midiaEm(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === host) return alvo;
      if ((el.tagName === 'VIDEO' || el.tagName === 'IMG') && grande(el)) return el;
    }
    return null;
  }

  function posicionar() {
    if (!alvo || !alvo.isConnected) return esconder();
    const r = alvo.getBoundingClientRect();
    const topo = Math.max(r.top, 0) + 8;
    const esq = Math.min(r.right, window.innerWidth) - 34 - 8;
    if (r.bottom < 0 || r.top > window.innerHeight) return esconder();
    host.style.transform = `translate(${Math.round(esq)}px, ${Math.round(topo)}px)`;
    host.style.display = 'block';
  }

  function esconder() {
    if (ocupado) return;
    alvo = null;
    host.style.display = 'none';
  }

  document.addEventListener(
    'mousemove',
    (e) => {
      if (quadro) return;
      quadro = requestAnimationFrame(() => {
        quadro = 0;
        const m = midiaEm(e.clientX, e.clientY);
        if (m === alvo && alvo) return;
        if (ocupado) return;
        if (!m) return esconder();
        alvo = m;
        montar();
        mostrarEstado('baixar');
        posicionar();
      });
    },
    { passive: true, capture: true },
  );
  window.addEventListener('scroll', () => alvo && posicionar(), { passive: true, capture: true });
  window.addEventListener('resize', () => alvo && posicionar(), { passive: true });

  // O maior candidato do srcset: pelo "w" (largura) ou, sem ele, pelo "x".
  function maiorDoSrcset(ss) {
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
  }

  const absoluto = (u) => {
    try {
      return u ? new URL(u, location.href).href : null;
    } catch {
      return null;
    }
  };

  // A maior versão que a página oferece desta mídia.
  function pedidoDe(el) {
    const nome = (el.alt || el.title || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (el.tagName === 'VIDEO') {
      const fontes = [el.currentSrc, el.src, ...[...el.querySelectorAll('source[src]')].map((s) => s.src)].filter(Boolean);
      const http = fontes.find((u) => /^https?:/.test(u));
      return { grupo: 'video', url: http ? absoluto(http) : null, nome };
    }
    const link = el.closest('a[href]');
    if (link && IMG.test(link.href)) return { grupo: 'imagem', url: link.href, nome };
    const pic = el.parentElement?.tagName === 'PICTURE' ? [...el.parentElement.querySelectorAll('source[srcset]')].map((s) => maiorDoSrcset(s.srcset)).filter(Boolean) : [];
    const ds = el.dataset || {};
    const u = maiorDoSrcset(el.srcset) || maiorDoSrcset(ds.srcset) || pic[0] || ds.src || ds.original || el.currentSrc || el.src;
    return { grupo: 'imagem', url: absoluto(u), nome };
  }

  botao.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!alvo || ocupado) return;
    ocupado = true;
    mostrarEstado('indo', 'Conferindo… depois escolha onde salvar');
    let r;
    try {
      r = await chrome.runtime.sendMessage({ tipo: 'baixar-um', ...pedidoDe(alvo) });
    } catch {
      r = { ok: false, erro: 'A extensão foi atualizada: recarregue a página.' };
    }
    ocupado = false;
    if (r?.ok) {
      mostrarEstado('ok', r.hls ? 'Baixando numa aba ao lado: no fim ela pergunta onde salvar' : 'Salvando onde você escolheu');
    }
    else mostrarEstado('erro', r?.erro ?? 'Não deu para salvar.');
    setTimeout(() => {
      if (!ocupado && botao.dataset.estado !== 'indo') mostrarEstado('baixar');
    }, 2500);
  });
  // O clique no botão não chega à página (que abriria o vídeo ou o link por baixo).
  for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) botao.addEventListener(ev, (e) => e.stopPropagation());

  // Sem webRequest (Safari que o recusa ao background não persistente): os vídeos
  // que a página carrega são avisados daqui, pela lista de recursos dela e pelo src
  // de cada <video> que começa a carregar. O background só ouve se lhe falta o webRequest.
  const MIDIA = /\.(m3u8|mpd|mp4|m4v|webm|mov)\/?(\?|#|$)/i;
  const avisados = new Set();
  const avisar = (url, midia = false) => {
    if (!/^https?:/.test(url) || avisados.has(url) || (!midia && !MIDIA.test(url))) return;
    avisados.add(url);
    chrome.runtime.sendMessage({ tipo: 'midia-vista', url, midia }).catch(() => {});
  };
  chrome.storage.local
    .get('semWebRequest')
    .then(({ semWebRequest }) => {
      if (!semWebRequest) return;
      for (const e of performance.getEntriesByType('resource')) avisar(e.name);
      new PerformanceObserver((l) => l.getEntries().forEach((e) => avisar(e.name))).observe({ type: 'resource' });
      document.addEventListener('loadstart', (e) => e.target instanceof HTMLMediaElement && avisar(e.target.currentSrc, true), true);
    })
    .catch(() => {});
})();
