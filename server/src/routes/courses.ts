import path from 'node:path';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db';
import type { AppConfig } from '../config';
import { createCourseFromPath } from '../scan/scan-course';
import { walkCourseDir } from '../scan/walk';
import { reconcileCourse } from '../scan/reconcile';
import { isWithinRoots } from './fs';
import { allowedRootsFor } from './settings';
import { importacaoDrive } from '../scan/scan-drive';
import { ehPlaylist, exportarPlaylist, importacaoLink, manifestoDoCurso, nomeDoModulo, pararImportacao } from '../links/importar';
import { adotarArquivosDaPasta, apagarBaixados, aulasBaixadas, pastaConectada } from '../armazenamento';
import { apagarCacheDoCurso } from '../cache-aulas';
import type { ServicosDrive } from '../drive/servicos';
import { moverParaCategoria, origemDoEspelho } from '../drive/espelho';
import { resourceKeyDoCurso } from '../drive/status';

// Só os três valores conhecidos saem na API; qualquer outra coisa é curso local.
const origemPublica = (s: unknown): 'local' | 'drive' | 'telegram' => (s === 'drive' || s === 'telegram' ? s : 'local');

export async function coursesRoutes(app: FastifyInstance, opts: { db: Db; config: AppConfig; drive?: ServicosDrive }): Promise<void> {
  const { db, config, drive } = opts;

  // Curso do Drive ou do Telegram: quantas aulas estão na pasta de armazenamento
  // e se a janela (a aula aberta e as próximas) está baixando.
  const downloadDe = (courseId: string, baixadas: Set<string>) => {
    const aulas = db
      .prepare('SELECT id FROM lessons WHERE course_id=? AND missing=0 AND remote_id IS NOT NULL')
      .all(courseId) as Array<{ id: string }>;
    const e = drive?.baixador.janela(courseId) ?? { ativo: false, erro: null };
    return { total: aulas.length, baixadas: aulas.filter((a) => baixadas.has(a.id)).length, ativo: e.ativo, erro: e.erro };
  };

  app.post('/api/courses', async (req, reply) => {
    const body = req.body as { path?: string };
    if (!body?.path) { reply.code(400); return { error: 'path_required' }; }
    const target = path.resolve(body.path);
    if (!isWithinRoots(target, allowedRootsFor(config, db))) { reply.code(403); return { error: 'forbidden' }; }
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) { reply.code(400); return { error: 'not_a_directory' }; }
    // Idempotente: se a pasta já é um curso, re-escaneia (pega arquivos novos e
    // marca faltantes) em vez de criar um duplicado. Desarquiva se estava
    // arquivado — re-adicionar sinaliza que o usuário quer o curso ativo.
    const existing = db.prepare('SELECT id, archived FROM courses WHERE root_path=?').get(target) as { id: string; archived: number } | undefined;
    if (existing) {
      if (existing.archived) db.prepare('UPDATE courses SET archived=0 WHERE id=?').run(existing.id);
      const r = reconcileCourse(db, config, existing.id);
      reply.code(200);
      return { id: existing.id, existing: true, rescan: 'status' in r ? null : r };
    }
    const ilegiveis: string[] = [];
    const id = createCourseFromPath(db, target, (c) => ilegiveis.push(...c));
    reply.code(201);
    return { id, existing: false, unreadable: ilegiveis.length };
  });

  // Importação em lote: escolhe uma pasta-raiz e cada SUBPASTA com vídeos vira um
  // curso. Subpastas já adicionadas (mesmo root_path) e sem vídeo são puladas —
  // rodar de novo é idempotente. Coleções são um passo manual separado, por design.
  app.post('/api/courses/batch', async (req, reply) => {
    const raw = (req.body as { path?: unknown })?.path;
    if (!raw || typeof raw !== 'string') return reply.code(400).send({ error: 'invalid_path' });
    const target = path.resolve(raw);
    if (!isWithinRoots(target, allowedRootsFor(config, db))) return reply.code(403).send({ error: 'forbidden' });
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      return reply.code(400).send({ error: 'invalid_path' });
    }
    const subdirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => path.join(target, e.name))
      .sort();
    const existing = new Set((db.prepare('SELECT root_path FROM courses').all() as any[]).map((r) => r.root_path));
    const courses: { id: string; title: string }[] = [];
    // Nomes, não só contagens: a UI precisa dizer QUAIS pastas foram puladas e
    // por quê — "0 importados" sozinho não explica nada a quem esperava cursos.
    const skippedTitles: string[] = [];
    const noVideosTitles: string[] = [];
    // Arquivos que a listagem mostrou mas o sistema de arquivos não entregou
    // (ver walkCourseDir). Antes isto derrubava a importação inteira; agora é
    // contado e devolvido, porque pular calado viraria aula sumida sem explicação.
    const ilegiveis: string[] = [];
    for (const dir of subdirs) {
      if (existing.has(dir)) { skippedTitles.push(path.basename(dir)); continue; }
      const varredura = walkCourseDir(dir);
      ilegiveis.push(...varredura.unreadable.map((r) => `${path.basename(dir)}/${r}`));
      if (varredura.videos.length === 0) { noVideosTitles.push(path.basename(dir)); continue; }
      courses.push({ id: createCourseFromPath(db, dir), title: path.basename(dir) });
    }
    // Registra/atualiza a raiz usada (só em execução bem-sucedida — nunca nos
    // retornos antecipados 403/400 acima). Upsert por path evita duplicar ao
    // rodar de novo (recheck de "Verificar novos cursos").
    db.prepare(
      `INSERT INTO course_roots (id, path, created_at, last_checked_at)
       VALUES (?, ?, datetime('now'), datetime('now'))
       ON CONFLICT(path) DO UPDATE SET last_checked_at=datetime('now')`,
    ).run(randomUUID(), target);
    return reply.code(201).send({
      created: courses.length,
      skipped: skippedTitles.length,
      noVideos: noVideosTitles.length,
      courses,
      skippedTitles,
      noVideosTitles,
      unreadable: ilegiveis.length,
      // Uma amostra basta para a pessoa reconhecer o padrão (pasta, disco de rede)
      // sem transformar o aviso numa parede de texto.
      unreadableSample: ilegiveis.slice(0, 5),
    });
  });

  app.get('/api/courses/roots', async () => {
    const rows = db.prepare('SELECT * FROM course_roots ORDER BY created_at').all() as any[];
    return rows.map((r) => ({ id: r.id, path: r.path, createdAt: r.created_at, lastCheckedAt: r.last_checked_at }));
  });

  app.delete('/api/courses/roots/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const result = db.prepare('DELETE FROM course_roots WHERE id=?').run(id);
    if (result.changes === 0) { reply.code(404); return { error: 'not_found' }; }
    return reply.code(204).send();
  });

  const ehDeLink = (rootPath: string) => ehPlaylist(rootPath);

  app.get('/api/courses', async (req) => {
    const archived = (req.query as { archived?: string }).archived === '1' ? 1 : 0;
    const courses = db.prepare(`SELECT * FROM courses WHERE archived=? ORDER BY COALESCE(sort_index, 1e9), created_at`).all(archived) as any[];
    const aggStmt = db.prepare(`
      SELECT
        COUNT(l.id) AS total,
        COALESCE(SUM(CASE WHEN p.completed=1 THEN 1 ELSE 0 END), 0) AS completed,
        COALESCE(SUM(CASE WHEN p.completed=0 AND p.position_sec>0 THEN 1 ELSE 0 END), 0) AS inprogress,
        MAX(p.updated_at) AS last_at
      FROM lessons l LEFT JOIN progress p ON p.lesson_id = l.id
      WHERE l.course_id = ?
    `);
    // Onde a pessoa parou: a aula mexida mais recentemente que ainda não foi
    // concluída (uma concluída não tem ponto de retomada).
    const ultimaStmt = db.prepare(`
      SELECT l.id, l.title, p.position_sec, COALESCE(l.duration_sec, p.duration_sec) AS dur
      FROM progress p JOIN lessons l ON l.id = p.lesson_id
      WHERE l.course_id = ? AND p.completed = 0 AND p.position_sec > 0 AND l.missing = 0 AND l.playable = 1
      ORDER BY p.updated_at DESC LIMIT 1
    `);
    // Progresso por tempo assistido, não por aulas concluídas: 3 aulas pela
    // metade somam 0% de "concluídas" mas a pessoa já avançou. Aulas sem
    // duração conhecida ficam fora da conta, para não inflar nem derrubar o %.
    const tempoStmt = db.prepare(`
      SELECT COALESCE(l.duration_sec, p.duration_sec) AS dur, p.furthest_sec, p.completed
      FROM lessons l LEFT JOIN progress p ON p.lesson_id = l.id
      WHERE l.course_id = ?
    `);
    // O que o menu ⋯ do cartão precisa para mostrar as mesmas opções da página do
    // curso. Os baixados contam pelo registro, sem conferir o disco (seria um stat
    // por aula de cada curso da lista).
    const baixadasStmt = db.prepare("SELECT COUNT(*) AS n FROM baixados WHERE course_id=? AND tipo='aula'");
    const primeiraStmt = db.prepare('SELECT id FROM lessons WHERE course_id=? AND missing=0 ORDER BY order_index LIMIT 1');
    return courses.map((c) => {
      const agg = aggStmt.get(c.id) as any;
      const remoto = c.source === 'drive' || c.source === 'telegram';
      const ultima = ultimaStmt.get(c.id) as any;
      let total = 0;
      let visto = 0;
      for (const r of tempoStmt.all(c.id) as any[]) {
        if (!r.dur || r.dur <= 0) continue;
        total += r.dur;
        visto += r.completed ? r.dur : Math.min(r.furthest_sec ?? 0, r.dur);
      }
      return {
        id: c.id, title: c.title, structure: c.structure,
        totalLessons: agg.total, completedLessons: agg.completed, inProgressLessons: agg.inprogress,
        posterLessonId: c.poster_lesson_id, lastActivityAt: agg.last_at ?? null,
        collectionId: c.collection_id ?? null,
        source: origemPublica(c.source),
        // Baixar as próximas aulas não é "carregar o curso": o card fica quieto.
        carregando: c.source === 'drive' ? importacaoDrive(c.id).carregando : !!importacaoLink(c.id)?.carregando,
        ultimaAula: ultima
          ? { id: ultima.id, titulo: ultima.title, posicaoSec: ultima.position_sec, duracaoSec: ultima.dur ?? null }
          : null,
        progressoReal: total > 0 ? Math.round((visto / total) * 100) : null,
        pastaConectada: remoto ? pastaConectada(db, c.id) : null,
        baixadas: remoto ? (baixadasStmt.get(c.id) as { n: number }).n : 0,
        primeiraAulaId: (primeiraStmt.get(c.id) as { id: string } | undefined)?.id ?? null,
        // Playlist (curso de link): o menu ⋯ do cartão tem "Baixar para downloads".
        deLink: ehDeLink(c.root_path),
      };
    });
  });

  app.get('/api/courses/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const course = db.prepare('SELECT * FROM courses WHERE id=?').get(id) as any;
    if (!course) { reply.code(404); return { error: 'not_found' }; }
    const remoto = course.source === 'drive' || course.source === 'telegram';
    // Antes de ler as aulas: conferir o disco pode corrigir o `playable` delas.
    if (remoto) adotarArquivosDaPasta(db, config, id);
    const baixadas = remoto ? aulasBaixadas(db, config, id) : new Set<string>();

    const rows = db.prepare(`
      SELECT l.*, p.position_sec, p.furthest_sec, p.completed, p.updated_at AS p_updated, p.duration_sec AS p_dur
      FROM lessons l LEFT JOIN progress p ON p.lesson_id = l.id
      WHERE l.course_id = ? ORDER BY l.order_index
    `).all(id) as any[];

    const modules: { name: string | null; lessons: any[] }[] = [];
    for (const r of rows) {
      const dto = {
        id: r.id, title: r.title, module: r.module, relPath: r.rel_path,
        orderIndex: r.order_index, durationSec: r.duration_sec ?? r.p_dur ?? null,
        container: r.container, playable: !!r.playable, missing: !!r.missing,
        position: r.position_sec ?? 0, furthest: r.furthest_sec ?? 0, completed: !!r.completed,
        progressUpdatedAt: r.p_updated ?? null,
        // Curso local: o arquivo é o da pasta. Remoto: se está na pasta de
        // armazenamento (a pessoa pode ter tirado de lá).
        // Só no curso remoto: no local a aula sempre está no disco, e não há o que marcar.
        baixada: remoto ? baixadas.has(r.id) : undefined,
        // O mapeamento da pessoa (routes/mapa.ts): módulo, ordem e título são dela.
        mapeada: !!r.mapeada,
        // O arquivo que é a descrição ('' = nenhum; null = o adivinhado pelo nome).
        descricao: r.descricao_rel ?? null,
        // A descrição escrita à mão ("Descrição…"), que vale antes de qualquer arquivo.
        descricaoTexto: r.descricao_texto ?? null,
      };
      let mod = modules.find((m) => m.name === r.module);
      if (!mod) { mod = { name: r.module, lessons: [] }; modules.push(mod); }
      mod.lessons.push(dto);
    }

    const completedLessons = rows.filter((r) => !!r.completed).length;
    // Materiais adicionais (pdf/zip/imagem/doc): já escaneados; agrupados por
    // módulo na UI. Ordenados por caminho para manter a ordem das pastas.
    const materials = (db.prepare('SELECT id, module, rel_path, kind, size_bytes FROM materials WHERE course_id=? ORDER BY rel_path').all(id) as any[]).map((m) => ({
      id: m.id,
      module: m.module,
      relPath: m.rel_path,
      name: (m.rel_path as string).split('/').pop() ?? m.rel_path,
      kind: m.kind,
      sizeBytes: m.size_bytes,
    }));

    return {
      id: course.id, title: course.title, structure: course.structure, rootPath: course.root_path,
      totalLessons: rows.length, completedLessons, materialsCount: materials.length, modules, materials,
      collectionId: course.collection_id ?? null,
      source: origemPublica(course.source),
      // Recém-importado: a página abre o mapeamento quando a leitura terminar.
      mapaPendente: !!course.mapa_pendente,
      mapeado: rows.some((r) => !!r.mapeada),
      // Pasta do Drive recém-colada: as aulas vão entrando enquanto ela é lida.
      // Curso de link: os vídeos vão sendo baixados e entrando (links/importar.ts).
      importacao: course.source === 'drive' ? importacaoDrive(course.id) : importacaoLink(course.id),
      // Curso de link (playlist da extensão): a página mostra como acrescentar aulas.
      deLink: ehDeLink(course.root_path),
      // As sub-playlists (módulos) da playlist, inclusive as que ainda não têm aula.
      subPlaylists: ehDeLink(course.root_path)
        ? (manifestoDoCurso(db, course.id)?.m.modulos ?? []).map((p) => ({ pasta: p, nome: nomeDoModulo(p) }))
        : [],
      // "Baixar para downloads" já pedido: o menu mostra "Abrir pasta baixada".
      playlistNosDownloads: ehDeLink(course.root_path) ? !!manifestoDoCurso(db, course.id)?.m.exportar : false,
      download: remoto ? downloadDe(course.id, baixadas) : null,
      pastaConectada: remoto ? pastaConectada(db, course.id) : null,
      downloadCurso: drive?.baixador.estado(course.id) ?? null,
      // O tamanho do curso inteiro, para o "Baixar" dizer quanto vai ocupar.
      tamanhoRemoto:
        remoto
          ? Number((db.prepare(
              `SELECT (SELECT COALESCE(SUM(size_bytes), 0) FROM lessons WHERE course_id=@id AND missing=0 AND remote_id IS NOT NULL)
                    + (SELECT COALESCE(SUM(size_bytes), 0) FROM materials WHERE course_id=@id AND remote_id IS NOT NULL) AS t`,
            ).get({ id: course.id }) as { t: number }).t)
          : null,
    };
  });

  // O curso inteiro para a pasta de armazenamento (drive/baixar.ts). A playlist
  // (curso de link) já está no disco, na pasta do app: vai para a de downloads.
  app.post('/api/courses/:id/baixar', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const c = db.prepare('SELECT source, root_path FROM courses WHERE id=?').get(id) as { source: string; root_path: string } | undefined;
    if (!c) return reply.code(404).send({ error: 'not_found' });
    if (ehDeLink(c.root_path)) {
      const r = await exportarPlaylist(db, config, id);
      return r ? { playlist: r } : reply.code(400).send({ error: 'curso-local' });
    }
    if (c.source !== 'drive' && c.source !== 'telegram') return reply.code(400).send({ error: 'curso-local' });
    if (!drive) return reply.code(503).send({ error: 'sem-conexao' });
    drive.baixador.baixarCurso(id);
    return reply.code(202).send(drive.baixador.estado(id));
  });

  app.delete('/api/courses/:id/baixar', async (req, reply) => {
    drive?.baixador.cancelar((req.params as { id: string }).id);
    return reply.code(204).send();
  });

  // "Conectar a uma pasta": a pasta da pessoa vira a pasta do curso. O que já
  // está lá é adotado (caminho, tamanho ou nome) e o que for baixado depois é
  // acrescentado nela; o app nunca apaga, renomeia nem converte no lugar o que
  // está nela. A pasta precisa existir: o app não a cria.
  app.put('/api/courses/:id/pasta', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const curso = db.prepare('SELECT source FROM courses WHERE id=?').get(id) as { source: string } | undefined;
    if (!curso) return reply.code(404).send({ error: 'not_found' });
    if (curso.source === 'local') return reply.code(400).send({ error: 'curso-local' });
    const pedida = (req.body as { pasta?: unknown } | undefined)?.pasta;
    if (typeof pedida !== 'string' || !path.isAbsolute(pedida)) return reply.code(400).send({ error: 'pasta-invalida' });
    const pasta = path.resolve(pedida);
    if (!isWithinRoots(pasta, allowedRootsFor(config, db))) return reply.code(403).send({ error: 'forbidden' });
    try {
      if (!fs.statSync(pasta).isDirectory()) return reply.code(400).send({ error: 'pasta-invalida' });
      fs.accessSync(pasta, fs.constants.R_OK);
    } catch {
      return reply.code(400).send({ error: 'sem-permissao' });
    }
    const outro = db.prepare('SELECT 1 FROM pastas_baixadas WHERE conectada=1 AND pasta=? AND course_id<>?').get(pasta, id);
    if (outro) return reply.code(409).send({ error: 'pasta-de-outro-curso' });
    // Downloads em andamento iriam para a pasta antiga.
    drive?.baixador.cancelar(id);
    await drive?.baixador.soltar(id);
    db.prepare(
      `INSERT INTO pastas_baixadas (course_id, raiz, pasta, conectada) VALUES (?, ?, ?, 1)
       ON CONFLICT(course_id) DO UPDATE SET raiz=excluded.raiz, pasta=excluded.pasta, conectada=1`,
    ).run(id, pasta, pasta);
    const adotados = adotarArquivosDaPasta(db, config, id, true);
    const baixadas = aulasBaixadas(db, config, id);
    return { pasta, adotados, ...downloadDe(id, baixadas) };
  });

  // Desconectar: o app esquece a pasta e o que adotou dela; nenhum arquivo é tocado.
  app.delete('/api/courses/:id/pasta', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const pasta = pastaConectada(db, id);
    if (!pasta) return reply.code(204).send();
    drive?.baixador.cancelar(id);
    await drive?.baixador.soltar(id);
    const linhas = db.prepare('SELECT tipo, item_id, arquivo FROM baixados WHERE course_id=?').all(id) as Array<{ tipo: string; item_id: string; arquivo: string }>;
    const tirar = db.prepare('DELETE FROM baixados WHERE tipo=? AND item_id=?');
    for (const l of linhas) {
      const rel = path.relative(pasta, l.arquivo);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) tirar.run(l.tipo, l.item_id);
    }
    db.prepare('DELETE FROM pastas_baixadas WHERE course_id=?').run(id);
    return reply.code(204).send();
  });

  // "Remover download": apaga o que foi baixado deste curso (o progresso fica no banco).
  app.delete('/api/courses/:id/baixados', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!db.prepare('SELECT 1 FROM courses WHERE id=?').get(id)) return reply.code(404).send({ error: 'not_found' });
    drive?.baixador.cancelar(id);
    await drive?.baixador.soltar(id);
    apagarBaixados(db, config, id);
    return reply.code(204).send();
  });

  // O "Baixar" da categoria: cada curso do Drive e do Telegram dela (os
  // arquivados ficam de fora) entra na mesma fila, como se a pessoa tivesse
  // clicado curso a curso. `sem` = os sem categoria.
  const cursosRemotosDa = (cat: string) =>
    (db
      .prepare(
        `SELECT id FROM courses WHERE archived=0 AND source IN ('drive','telegram')
           AND ${cat === 'sem' ? 'collection_id IS NULL' : 'collection_id=?'} ORDER BY title`,
      )
      .all(...(cat === 'sem' ? [] : [cat])) as Array<{ id: string }>).map((r) => r.id);

  // O painel de downloads (em toda tela da interface): todos os pedidos de uma vez.
  app.get('/api/downloads', async () => ({ itens: drive?.baixador.todos() ?? [] }));

  app.delete('/api/downloads/:id', async (req, reply) => {
    drive?.baixador.dispensar((req.params as { id: string }).id);
    return reply.code(204).send();
  });

  // Ordenar a fila: pausar fica na lista (até continuar); passar na frente interrompe
  // o que está baixando, que volta logo atrás.
  app.post('/api/downloads/:id/pausar', async (req, reply) => {
    drive?.baixador.pausar((req.params as { id: string }).id);
    return reply.code(204).send();
  });
  app.post('/api/downloads/:id/priorizar', async (req, reply) => {
    if (!drive) return reply.code(503).send({ error: 'sem-conexao' });
    drive.baixador.priorizar((req.params as { id: string }).id);
    return reply.code(204).send();
  });

  // As playlists da categoria entram no mesmo "Baixar": vão para a pasta de downloads.
  const playlistsDa = (cat: string) =>
    (db
      .prepare(
        `SELECT id, root_path FROM courses WHERE archived=0 AND source='local'
           AND ${cat === 'sem' ? 'collection_id IS NULL' : 'collection_id=?'} ORDER BY title`,
      )
      .all(...(cat === 'sem' ? [] : [cat])) as Array<{ id: string; root_path: string }>)
      .filter((r) => ehDeLink(r.root_path))
      .map((r) => r.id);

  app.post('/api/collections/:cat/baixar', async (req, reply) => {
    const cat = (req.params as { cat: string }).cat;
    const ids = drive ? cursosRemotosDa(cat) : [];
    const playlists = playlistsDa(cat);
    if (!ids.length && !playlists.length) return reply.code(drive ? 400 : 503).send({ error: drive ? 'sem-cursos-remotos' : 'sem-conexao' });
    for (const id of ids) drive!.baixador.baixarCurso(id);
    for (const id of playlists) await exportarPlaylist(db, config, id).catch(() => null);
    return reply.code(202).send({ cursos: ids.length + playlists.length });
  });

  app.delete('/api/collections/:cat/baixar', async (req, reply) => {
    for (const id of cursosRemotosDa((req.params as { cat: string }).cat)) drive?.baixador.cancelar(id);
    return reply.code(204).send();
  });

  app.patch('/api/courses/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = req.body as { title?: string; archived?: boolean; collectionId?: string | null };
    if (!db.prepare('SELECT 1 FROM courses WHERE id=?').get(id)) return reply.code(404).send({ error: 'not_found' });
    if (b.title !== undefined && (typeof b.title !== 'string' || b.title.trim() === '')) return reply.code(400).send({ error: 'invalid_title' });
    if (b.collectionId !== undefined && b.collectionId !== null) {
      if (typeof b.collectionId !== 'string' || !db.prepare('SELECT 1 FROM collections WHERE id=?').get(b.collectionId)) {
        return reply.code(400).send({ error: 'invalid_collection' });
      }
    }
    const sets: string[] = [];
    const params: any = { id, now: new Date().toISOString() };
    if (b.title !== undefined) { sets.push('title=@title'); params.title = b.title.trim(); }
    if (b.archived !== undefined) { sets.push('archived=@archived'); params.archived = b.archived ? 1 : 0; }
    if (b.collectionId !== undefined) { sets.push('collection_id=@collection_id'); params.collection_id = b.collectionId; }
    if (sets.length) db.prepare(`UPDATE courses SET ${sets.join(', ')}, updated_at=@now WHERE id=@id`).run(params);
    // Curso da pasta espelho: a pasta dele no Drive vai junto para a categoria nova.
    // Em segundo plano e sem erro para a pessoa: a categoria no app já mudou.
    if (b.collectionId && drive) {
      const c = db
        .prepare('SELECT c.source, c.drive_folder_id, c.drive_resource_key, k.id AS cat, k.name FROM courses c JOIN collections k ON k.id = c.collection_id WHERE c.id=?')
        .get(id) as { source: string; drive_folder_id: string | null; drive_resource_key: string | null; cat: string; name: string } | undefined;
      if (c?.source === 'drive' && c.drive_folder_id) {
        const cliente = drive.cliente(resourceKeyDoCurso(c.drive_folder_id, c.drive_resource_key));
        const pasta = c.drive_folder_id;
        void origemDoEspelho(cliente, pasta)
          .then((origem) => (origem ? moverParaCategoria(cliente, pasta, { id: c.cat, nome: c.name }) : undefined))
          .catch(() => {});
      }
    }
    return { ok: true };
  });

  app.delete('/api/courses/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!db.prepare('SELECT 1 FROM courses WHERE id=?').get(id)) return reply.code(404).send({ error: 'not_found' });
    await excluirCurso(db, config, drive, id);
    return reply.code(204).send();
  });
}

/**
 * Tira o curso do app: o cache, as capas e as conversões saem (são do app); a pasta
 * local e o que foi baixado ficam. Usado pelo "Excluir" do curso e ao apagar a
 * categoria inteira.
 */
export async function excluirCurso(db: Db, config: AppConfig, drive: ServicosDrive | undefined, id: string): Promise<void> {
  pararImportacao(id);
  const lessonIds = (db.prepare('SELECT id FROM lessons WHERE course_id=?').all(id) as any[]).map((r) => r.id);
  // O que foi baixado fica na pasta: a pessoa exclui um curso e o importa de
  // novo depois, e os arquivos (às vezes gigas) são adotados em vez de baixados
  // outra vez (ver adotarArquivosDaPasta). Para apagar, "Remover download" antes.
  drive?.baixador.cancelar(id);
  await drive?.baixador.soltar(id);
  // O cache é do app, ao contrário do que foi baixado: sem o curso, só ocuparia disco.
  apagarCacheDoCurso(db, id);
  db.prepare('DELETE FROM courses WHERE id=?').run(id); // cascata remove lessons/progress/materials
  // Convertidos de curso local: sem o curso, só ocupariam disco.
  for (const lid of lessonIds) fs.rmSync(path.join(config.convertedDir ?? '', `${lid}.mp4`), { force: true });
  // Limpa o cache de imagens: <lessonId>-*.jpg e course-<id>.jpg
  try {
    const prefixes = new Set(lessonIds.map((lid) => `${lid}-`));
    for (const f of fs.readdirSync(config.thumbsDir)) {
      if (f === `course-${id}.jpg` || [...prefixes].some((p) => f.startsWith(p))) {
        fs.rmSync(path.join(config.thumbsDir, f), { force: true });
      }
    }
  } catch { /* cache pode não existir ainda */ }
}
