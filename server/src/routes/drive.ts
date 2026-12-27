import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from '../db';
import type { ServicosDrive } from '../drive/servicos';
import { FalhaDrive } from '../drive/tipos';
import { parseLinkDrive } from '../drive/link';
import { statusDaFalha } from '../drive/status';
import { credenciaisGoogle } from '../drive/credenciais';
import { createCourseFromDrive } from '../scan/scan-drive';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { VIDEO_EXTS } from '../scan/derive';
import { aplicarEspelho, lerArvore, type NoPrevia, type PastaOrigem } from '../drive/espelho';

const PASTA = 'application/vnd.google-apps.folder';
const PDF = 'application/pdf';
const ATALHO = 'application/vnd.google-apps.shortcut';

// O redirect usa o host da requisição (porta incluída): o app anda para a
// próxima porta quando a 7777 está ocupada, então um valor fixo quebraria o login.
const redirectDe = (req: FastifyRequest) => `http://${req.headers.host}/api/drive/auth/callback`;

// Página que o Google abre ao voltar, no navegador do sistema (fora do app). Ela
// só informa: a janela do app descobre o resultado perguntando por
// /api/drive/auth/resultado. Nada vindo da query entra no HTML.
function paginaCallback(ok: boolean): string {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Astroflix</title></head>
<body style="font-family:sans-serif;background:#0a0a0a;color:#eee;padding:2rem">
<p>${ok ? 'Conta conectada. Pode fechar esta aba e voltar ao Astroflix.' : 'Não foi possível conectar a conta. Volte ao Astroflix e tente de novo.'}</p>
</body></html>`;
}

export async function driveRoutes(app: FastifyInstance, opts: { db: Db; drive: ServicosDrive }): Promise<void> {
  const { db, drive } = opts;
  // Curso importado por link é baixado inteiro para a pasta de downloads, assim que
  // a pasta termina de ser lida (12/2026, a pedido do dono: o curso fica no disco).
  const ingestaoQueBaixa = (resourceKeys: string | null) => ({
    ...drive.ingestao(resourceKeys),
    depoisDeLer: (id: string) => drive.baixador.baixarCurso(id),
  });

  app.post('/api/drive/courses', async (req, reply) => {
    const texto = (req.body as { link?: unknown } | undefined)?.link;
    const link = typeof texto === 'string' ? parseLinkDrive(texto) : null;
    if (!link) return reply.code(400).send({ error: 'link-invalido' });

    try {
      const { id, existente } = await createCourseFromDrive(
        db,
        ingestaoQueBaixa(link.resourceKey ? `${link.folderId}/${link.resourceKey}` : null),
        link,
        (texto as string).trim(),
      );
      return reply.code(existente ? 200 : 201).send({ id, existente });
    } catch (e) {
      if (!(e instanceof FalhaDrive)) throw e;
      // Sem conta conectada, "sem acesso" quase sempre quer dizer "pasta privada":
      // o caminho é pedir o login. Com conta, a pasta é mesmo inacessível a ela.
      if ((e.tipo === 'sem-acesso' || e.tipo === 'nao-autorizado') && !drive.auth.status().conectado) {
        try {
          return reply.code(401).send({ precisaAutorizar: true, url: drive.auth.iniciar(redirectDe(req)) });
        } catch (e2) {
          if (e2 instanceof FalhaDrive) return reply.code(503).send({ error: 'sem-credenciais' });
          throw e2;
        }
      }
      return reply.code(statusDaFalha(e.tipo)).send({ error: e.tipo });
    }
  });

  // "Nova categoria → Do Google Drive": a pasta vira a categoria (com o nome dela) e
  // cada subpasta direta vira um curso, pelas pastas, sem tela de organizar (ler a
  // árvore inteira antes levava minutos numa pasta grande). Só uma listagem aqui; cada
  // curso volta assim que a raiz dele responde e as aulas entram em segundo plano.
  // Pasta com vídeos soltos é ela mesma um curso.
  app.post('/api/drive/categoria', async (req, reply) => {
    const texto = (req.body as { link?: unknown } | undefined)?.link;
    const link = typeof texto === 'string' ? parseLinkDrive(texto) : null;
    if (!link) return reply.code(400).send({ error: 'link-invalido' });
    try {
      const cliente = drive.cliente(link.resourceKey ? `${link.folderId}/${link.resourceKey}` : null);
      const raiz = await cliente.getArquivo(link.folderId);
      if (raiz.mimeType !== 'application/vnd.google-apps.folder') throw new FalhaDrive('nao-e-pasta');
      const filhos = await cliente.listarFilhos(link.folderId);
      const PASTA = 'application/vnd.google-apps.folder';
      const pastas = filhos
        .map((f) =>
          f.mimeType === PASTA
            ? { id: f.id, resourceKey: f.resourceKey ?? null }
            : f.shortcutDetails?.targetMimeType === PASTA
              ? { id: f.shortcutDetails.targetId, resourceKey: null }
              : null,
        )
        .filter((x): x is { id: string; resourceKey: string | null } => !!x);
      const temVideoSolto = filhos.some((f) => VIDEO_EXTS.has(path.extname(f.name).toLowerCase()));
      const alvos = temVideoSolto || !pastas.length ? [{ id: link.folderId, resourceKey: link.resourceKey }] : pastas;

      const normalizar = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
      const nome = raiz.name.trim() || 'Google Drive';
      const existente = (db.prepare('SELECT id, name FROM collections').all() as Array<{ id: string; name: string }>).find(
        (c) => normalizar(c.name) === normalizar(nome),
      );
      const categoriaId = existente?.id ?? randomUUID();
      if (!existente) db.prepare('INSERT INTO collections (id, name, created_at) VALUES (?, ?, ?)').run(categoriaId, nome, new Date().toISOString());

      let cursos = 0;
      const falhas: string[] = [];
      let proximo = 0;
      const trabalhador = async () => {
        while (proximo < alvos.length) {
          const a = alvos[proximo++];
          const linkOriginal = `https://drive.google.com/drive/folders/${a.id}${a.resourceKey ? `?resourcekey=${encodeURIComponent(a.resourceKey)}` : ''}`;
          try {
            const { id } = await createCourseFromDrive(
              db,
              ingestaoQueBaixa(a.resourceKey ? `${a.id}/${a.resourceKey}` : link.resourceKey ? `${link.folderId}/${link.resourceKey}` : null),
              { folderId: a.id, resourceKey: a.resourceKey },
              linkOriginal,
            );
            db.prepare('UPDATE courses SET collection_id=? WHERE id=?').run(categoriaId, id);
            cursos++;
          } catch (e) {
            falhas.push(e instanceof FalhaDrive ? e.tipo : 'erro');
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, alvos.length) }, trabalhador));
      return reply.code(201).send({ categoriaId, nome, cursos, falhas: falhas.length });
    } catch (e) {
      if (!(e instanceof FalhaDrive)) throw e;
      if ((e.tipo === 'sem-acesso' || e.tipo === 'nao-autorizado') && !drive.auth.status().conectado) {
        try {
          return reply.code(401).send({ precisaAutorizar: true, url: drive.auth.iniciar(redirectDe(req)) });
        } catch (e2) {
          if (e2 instanceof FalhaDrive) return reply.code(503).send({ error: 'sem-credenciais' });
          throw e2;
        }
      }
      return reply.code(statusDaFalha(e.tipo)).send({ error: e.tipo });
    }
  });

    // Pré-visualização de uma pasta do Drive antes de importar: a árvore é lida em
  // segundo plano (pasta grande leva minutos) e a janela pergunta o estado, como na
  // descoberta de links. Ao aplicar, monta a pasta espelho e cria um curso por pasta
  // marcada como curso. Só em memória: fechar o app no meio deixa o espelho pela
  // metade, e aplicar de novo completa sem duplicar.
  interface Previa {
    link: { folderId: string; resourceKey: string | null };
    fase: 'lendo' | 'pronta' | 'aplicando' | 'concluida' | 'erro';
    pastasLidas: number;
    arvore: NoPrevia | null;
    pastas: Map<string, PastaOrigem>;
    erro: string | null;
    feitos: number;
    total: number;
    cursos: Array<{ id: string; titulo: string }>;
    criadaEm: number;
  }
  const previas = new Map<string, Previa>();
  const VIDA_PREVIA_MS = 6 * 60 * 60_000;

  const pedirLogin = (req: FastifyRequest, reply: import('fastify').FastifyReply) => {
    try {
      return reply.code(401).send({ precisaAutorizar: true, url: drive.auth.iniciar(redirectDe(req)) });
    } catch (e) {
      if (e instanceof FalhaDrive) return reply.code(503).send({ error: 'sem-credenciais' });
      throw e;
    }
  };

  app.post('/api/drive/previa', async (req, reply) => {
    const texto = (req.body as { link?: unknown } | undefined)?.link;
    const link = typeof texto === 'string' ? parseLinkDrive(texto) : null;
    if (!link) return reply.code(400).send({ error: 'link-invalido' });
    // O espelho é criado no Drive da pessoa: sem a conta Google conectada não há onde.
    if (!drive.auth.status().conectado) return pedirLogin(req, reply);

    const cliente = drive.cliente(link.resourceKey ? `${link.folderId}/${link.resourceKey}` : null);
    // A raiz responde antes de voltar: "sem acesso" e "não é pasta" aparecem na hora.
    try {
      const raiz = await cliente.getArquivo(link.folderId);
      if (raiz.mimeType !== PASTA) return reply.code(400).send({ error: 'nao-e-pasta' });
    } catch (e) {
      if (!(e instanceof FalhaDrive)) throw e;
      return reply.code(statusDaFalha(e.tipo)).send({ error: e.tipo });
    }

    for (const [k, v] of previas) if (Date.now() - v.criadaEm > VIDA_PREVIA_MS) previas.delete(k);
    const id = randomUUID();
    const p: Previa = {
      link,
      fase: 'lendo',
      pastasLidas: 0,
      arvore: null,
      pastas: new Map(),
      erro: null,
      feitos: 0,
      total: 0,
      cursos: [],
      criadaEm: Date.now(),
    };
    previas.set(id, p);
    lerArvore(cliente, link.folderId, (n) => {
      p.pastasLidas = n;
    }).then(
      (r) => {
        p.arvore = r.arvore;
        p.pastas = r.pastas;
        p.fase = 'pronta';
      },
      (e) => {
        p.erro = e instanceof FalhaDrive ? e.tipo : 'sem-conexao';
        p.fase = 'erro';
      },
    );
    return reply.code(201).send({ id });
  });

  app.get('/api/drive/previa/:id', async (req, reply) => {
    const p = previas.get((req.params as { id: string }).id);
    if (!p) return reply.code(404).send({ error: 'nao-encontrada' });
    return {
      fase: p.fase,
      pastasLidas: p.pastasLidas,
      arvore: p.arvore,
      erro: p.erro,
      feitos: p.feitos,
      total: p.total,
      cursos: p.cursos,
    };
  });

  app.delete('/api/drive/previa/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = previas.get(id);
    if (p && p.fase !== 'aplicando') previas.delete(id);
    return reply.code(204).send();
  });

  app.post('/api/drive/previa/:id/aplicar', async (req, reply) => {
    const p = previas.get((req.params as { id: string }).id);
    if (!p) return reply.code(404).send({ error: 'nao-encontrada' });
    if (p.fase === 'lendo' || p.fase === 'aplicando') return reply.code(409).send({ error: 'carregando' });
    if (!p.arvore) return reply.code(409).send({ error: p.erro ?? 'google' });

    const b = (req.body ?? {}) as { cursos?: unknown; nomes?: unknown; excluidos?: unknown };
    const pai = new Map<string, string>();
    for (const [id, pasta] of p.pastas) for (const s of pasta.pastas) pai.set(s, id);
    const ehDescendente = (id: string, de: string) => {
      for (let a = pai.get(id); a; a = pai.get(a)) if (a === de) return true;
      return false;
    };

    if (!Array.isArray(b.cursos) || b.cursos.length === 0) return reply.code(400).send({ error: 'sem-cursos' });
    const cursos: Array<{ origemId: string; nome: string; categoria: { id: string; nome: string } }> = [];
    for (const c of b.cursos as Array<Record<string, unknown>>) {
      const origemId = typeof c?.id === 'string' ? c.id : '';
      const nome = typeof c?.nome === 'string' ? c.nome.trim() : '';
      const cat = typeof c?.categoriaId === 'string'
        ? (db.prepare('SELECT id, name FROM collections WHERE id=?').get(c.categoriaId) as { id: string; name: string } | undefined)
        : undefined;
      if (!p.pastas.has(origemId) || !nome || !cat) return reply.code(400).send({ error: 'curso-invalido' });
      cursos.push({ origemId, nome, categoria: { id: cat.id, nome: cat.name } });
    }
    // Curso dentro de curso duplicaria as aulas (o de dentro já é módulo do de fora).
    for (const a of cursos) for (const c of cursos) {
      if (a !== c && (a.origemId === c.origemId || ehDescendente(a.origemId, c.origemId))) {
        return reply.code(400).send({ error: 'curso-dentro-de-curso' });
      }
    }
    const nomes = new Map<string, string>();
    if (b.nomes && typeof b.nomes === 'object') {
      for (const [k, v] of Object.entries(b.nomes as Record<string, unknown>)) {
        if (p.pastas.has(k) && typeof v === 'string' && v.trim()) nomes.set(k, v.trim());
      }
    }
    const excluidos = new Set(Array.isArray(b.excluidos) ? (b.excluidos as unknown[]).filter((x): x is string => typeof x === 'string') : []);

    p.fase = 'aplicando';
    p.erro = null;
    p.feitos = 0;
    p.total = 0;
    p.cursos = [];
    const cliente = drive.cliente(p.link.resourceKey ? `${p.link.folderId}/${p.link.resourceKey}` : null);
    void (async () => {
      try {
        const feitos = await aplicarEspelho(cliente, p.pastas, { cursos, nomes, excluidos }, (f, t) => {
          p.feitos = f;
          p.total = t;
        });
        for (const f of feitos) {
          const { id } = await createCourseFromDrive(
            db,
            drive.ingestao(null),
            { folderId: f.espelhoId, resourceKey: null },
            `https://drive.google.com/drive/folders/${f.espelhoId}`,
          );
          db.prepare('UPDATE courses SET collection_id=? WHERE id=?').run(f.categoriaId, id);
          const t = db.prepare('SELECT title FROM courses WHERE id=?').get(id) as { title: string } | undefined;
          p.cursos.push({ id, titulo: t?.title ?? '' });
        }
        p.fase = 'concluida';
      } catch (e) {
        p.erro = e instanceof FalhaDrive ? e.tipo : 'sem-conexao';
        p.fase = 'erro';
      }
    })();
    return reply.code(202).send({ ok: true });
  });

  // O seletor de PDFs do Drive: pastas e PDFs de "Meu Drive", de "Compartilhados
  // comigo" ou de uma pasta. Precisa da conta Google conectada (sem ela não há
  // "Meu Drive"); sem conta, devolve a url do login, como o link de um curso.
  app.get('/api/drive/navegar', async (req, reply) => {
    const pasta = (req.query as { pasta?: string }).pasta || 'root';
    if (pasta !== 'root' && pasta !== 'compartilhados' && !/^[\w-]{5,}$/.test(pasta)) return reply.code(400).send({ error: 'pasta-invalida' });
    if (!drive.auth.status().conectado) {
      try {
        return reply.code(401).send({ precisaAutorizar: true, url: drive.auth.iniciar(redirectDe(req)) });
      } catch (e) {
        if (e instanceof FalhaDrive) return reply.code(503).send({ error: 'sem-credenciais' });
        throw e;
      }
    }
    const tipos = `(mimeType='${PASTA}' or mimeType='${PDF}' or mimeType='${ATALHO}')`;
    const q =
      pasta === 'compartilhados' ? `sharedWithMe and trashed=false and ${tipos}` : `'${pasta}' in parents and trashed=false and ${tipos}`;
    try {
      const itens = (await drive.cliente().listar(q))
        .map((a) => {
          const alvo = a.mimeType === ATALHO && a.shortcutDetails ? { id: a.shortcutDetails.targetId, mime: a.shortcutDetails.targetMimeType } : { id: a.id, mime: a.mimeType };
          const tipo = alvo.mime === PASTA ? ('pasta' as const) : alvo.mime === PDF ? ('pdf' as const) : null;
          return tipo && { id: alvo.id, nome: a.name, tipo, resourceKey: alvo.id === a.id ? (a.resourceKey ?? null) : null, tamanho: Number(a.size ?? 0) };
        })
        .filter((x): x is NonNullable<typeof x> => !!x)
        .sort((a, b) => (a.tipo === b.tipo ? a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }) : a.tipo === 'pasta' ? -1 : 1));
      return { itens };
    } catch (e) {
      if (!(e instanceof FalhaDrive)) throw e;
      return reply.code(statusDaFalha(e.tipo)).send({ error: e.tipo });
    }
  });

  // Reautorizar com a pasta já adicionada (token revogado): não há curso novo
  // para disparar o 401, então o player pede a url diretamente.
  app.post('/api/drive/auth/iniciar', async (req, reply) => {
    try {
      return { url: drive.auth.iniciar(redirectDe(req)) };
    } catch (e) {
      if (e instanceof FalhaDrive) return reply.code(503).send({ error: 'sem-credenciais' });
      throw e;
    }
  });

  // GET e sem Origin: a defesa aqui é o state de uso único + PKCE dentro do auth,
  // não a guarda de origem. Por isso nenhum valor da query é refletido.
  app.get('/api/drive/auth/callback', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const r = await drive.auth.concluir({ code: str(q.code), state: str(q.state), error: str(q.error) });
    return reply
      .code(200)
      .header('content-type', 'text/html; charset=utf-8')
      .header(
        'content-security-policy',
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
      )
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .send(paginaCallback(r.ok));
  });

  app.get('/api/drive/auth/resultado', async (req, reply) => {
    const state = (req.query as Record<string, unknown> | undefined)?.state;
    if (typeof state !== 'string' || !state) return reply.code(400).send({ error: 'sem-state' });
    const r = drive.auth.resultado(state);
    return r ? { pronto: true, ...r } : { pronto: false };
  });

  app.get('/api/drive/status', async () => {
    const c = credenciaisGoogle(db);
    return {
      ...drive.auth.status(),
      credenciais: { clientId: !!c.clientId, clientSecret: !!c.clientSecret, apiKey: !!c.apiKey },
    };
  });

  app.delete('/api/drive/auth', async (_req, reply) => {
    await drive.auth.desconectar();
    return reply.code(204).send();
  });
}
