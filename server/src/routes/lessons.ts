import type { FastifyInstance } from 'fastify';
import type { Db } from '../db';
import type { ServicosDrive } from '../drive/servicos';
import type { AppConfig } from '../config';
import fs from 'node:fs';
import path from 'node:path';
import { isWithinRoots } from './fs';
import { allowedRootsFor } from './settings';
import { resourceKeyDoCurso } from '../drive/status';
import { apagarBaixado } from '../armazenamento';
import { limiteDoCache } from '../cache-aulas';
import { cleanTitle } from '../scan/derive';
import { hasFfmpeg } from '../media/ffmpeg';
import { arquivoDoAoVivo, listaDoAoVivo, pararAoVivo } from '../media/ao-vivo';

export async function lessonsRoutes(app: FastifyInstance, opts: { db: Db; config: AppConfig; drive?: ServicosDrive }): Promise<void> {
  const { db, config, drive } = opts;

  app.get('/api/lessons/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const r = db.prepare(`
      SELECT l.*, c.title AS course_title, c.source AS course_source,
        p.position_sec, p.furthest_sec, p.completed, p.duration_sec AS p_dur
      FROM lessons l JOIN courses c ON c.id = l.course_id
      LEFT JOIN progress p ON p.lesson_id = l.id
      WHERE l.id = ?
    `).get(id) as any;
    if (!r) { reply.code(404); return { error: 'not_found' }; }
    // Abrir a aula adianta as próximas para o cache e, se ela não toca na janela, baixa
    // a própria antes de tudo (ver baixar.ts). Com o player que toca o ao vivo
    // (?aoVivo=1), a aberta toca enquanto é lida e baixá-la junto só disputaria a rede,
    // então só ela fica de fora. Até 12/2026 o ao vivo pulava o pedido inteiro, e no
    // Mac (o WebKit sempre pede o ao vivo) nenhuma aula seguinte ia para o cache.
    const aoVivo = (req.query as { aoVivo?: string }).aoVivo === '1' && hasFfmpeg();
    if (r.course_source === 'drive' || r.course_source === 'telegram') drive?.baixador.pedirAula(id, { semAberta: aoVivo });

    const prev = db.prepare('SELECT id FROM lessons WHERE course_id=? AND order_index<? ORDER BY order_index DESC LIMIT 1').get(r.course_id, r.order_index) as any;
    const next = db.prepare('SELECT id FROM lessons WHERE course_id=? AND order_index>? ORDER BY order_index ASC LIMIT 1').get(r.course_id, r.order_index) as any;

    return {
      id: r.id, title: r.title, module: r.module, relPath: r.rel_path,
      orderIndex: r.order_index, durationSec: r.duration_sec ?? r.p_dur ?? null,
      container: r.container, playable: !!r.playable, missing: !!r.missing,
      position: r.position_sec ?? 0, furthest: r.furthest_sec ?? 0, completed: !!r.completed,
      courseId: r.course_id, courseTitle: r.course_title,
      // O player precisa saber a origem: erro de vídeo do Drive/Telegram se explica por autorização/cota, não por formato.
      courseSource: r.course_source === 'drive' || r.course_source === 'telegram' ? r.course_source : 'local',
      prevLessonId: prev?.id ?? null, nextLessonId: next?.id ?? null,
    };
  });

  // A aula que não toca direto, convertida enquanto é lida (media/ao-vivo.ts). O
  // ffmpeg lê o stream deste mesmo servidor, que escolhe a melhor origem.
  app.get('/api/lessons/:id/ao-vivo/:arquivo', async (req, reply) => {
    const { id, arquivo } = req.params as { id: string; arquivo: string };
    if (!/^[\w-]+$/.test(id) || !db.prepare('SELECT 1 FROM lessons WHERE id=?').get(id)) return reply.code(404).send({ error: 'not_found' });
    if (arquivo === 'index.m3u8') {
      if (!hasFfmpeg()) return reply.code(424).send({ error: 'sem-ffmpeg' });
      const entrada = `http://127.0.0.1:${req.socket.localPort}/api/lessons/${id}/stream`;
      const r = await listaDoAoVivo(config.dataDir, id, entrada);
      if ('erro' in r) return reply.code(502).send({ error: 'ao-vivo', detalhe: r.erro });
      return reply.header('Cache-Control', 'no-store').type('application/vnd.apple.mpegurl').send(r.lista);
    }
    const f = arquivoDoAoVivo(config.dataDir, id, arquivo);
    if (!f) return reply.code(404).send({ error: 'not_found' });
    return reply.type(arquivo.endsWith('.mp4') ? 'video/mp4' : 'video/iso.segment').send(fs.createReadStream(f));
  });
  app.addHook('onClose', async () => pararAoVivo());

  // "Renomear" (botão direito da aula): muda só o título, nunca o arquivo (ver a
  // v15). Vazio volta ao nome que vem do arquivo.
  app.patch('/api/lessons/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const titulo = (req.body as { titulo?: unknown } | undefined)?.titulo;
    if (typeof titulo !== 'string') return reply.code(400).send({ error: 'sem-titulo' });
    const l = db.prepare('SELECT rel_path FROM lessons WHERE id=?').get(id) as { rel_path: string } | undefined;
    if (!l) return reply.code(404).send({ error: 'not_found' });
    const novo = titulo.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (novo) db.prepare('UPDATE lessons SET title=?, titulo_editado=? WHERE id=?').run(novo, novo, id);
    else db.prepare('UPDATE lessons SET title=?, titulo_editado=NULL WHERE id=?').run(cleanTitle(path.posix.basename(l.rel_path)), id);
    return { id, title: novo || cleanTitle(path.posix.basename(l.rel_path)) };
  });

  // "Descrição…" da aula: escrita à mão (`descricao_texto`) ou um arquivo do curso
  // (`descricao_rel`). Apontado um arquivo, ele é arrumado ao lado do vídeo com o nome
  // dele, "<vídeo> - Descrição.<ext>", que a ligação pelo nome (web/src/lib/arvore.ts)
  // acha sozinha: importar o curso de novo, aqui ou em outra máquina, já o traz ligado.
  // Na pasta local o arquivo é movido (a pessoa pediu: o app arruma a pasta dela); no
  // Drive o original não pode ser mexido (o escopo é drive.file), então ganha um atalho
  // com esse nome na pasta do vídeo. Falhar ao arrumar não desfaz a ligação.
  app.put('/api/lessons/:id/descricao', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const corpo = (req.body ?? {}) as { modo?: unknown; texto?: unknown; arquivo?: unknown };
    const l = db
      .prepare(
        `SELECT l.id, l.course_id, l.rel_path, l.module, l.remote_id, c.source, c.root_path, c.drive_folder_id, c.drive_resource_key
         FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id=?`,
      )
      .get(id) as
      | { id: string; course_id: string; rel_path: string; module: string | null; remote_id: string | null; source: string; root_path: string; drive_folder_id: string | null; drive_resource_key: string | null }
      | undefined;
    if (!l) return reply.code(404).send({ error: 'not_found' });
    const gravar = db.prepare('UPDATE lessons SET descricao_texto=?, descricao_rel=? WHERE id=?');

    if (corpo.modo === 'automatica') {
      gravar.run(null, null, id);
      return { ok: true };
    }
    if (corpo.modo === 'nenhuma') {
      gravar.run(null, '', id);
      return { ok: true };
    }
    if (corpo.modo === 'texto') {
      const texto = typeof corpo.texto === 'string' ? corpo.texto.replace(/\r\n/g, '\n').trim().slice(0, 20_000) : '';
      // Escrever no lugar do arquivo: o arquivo que era a descrição vira anexo.
      gravar.run(texto || null, texto ? '' : null, id);
      return { ok: true };
    }
    if (corpo.modo !== 'arquivo' || typeof corpo.arquivo !== 'string') return reply.code(400).send({ error: 'pedido-invalido' });

    const m = db.prepare('SELECT id, rel_path, remote_id FROM materials WHERE course_id=? AND rel_path=?').get(l.course_id, corpo.arquivo) as
      | { id: string; rel_path: string; remote_id: string | null }
      | undefined;
    if (!m) return reply.code(404).send({ error: 'arquivo-nao-encontrado' });

    const pastaDoVideo = path.posix.dirname(l.rel_path) === '.' ? '' : path.posix.dirname(l.rel_path);
    const nomeDoVideo = path.posix.basename(l.rel_path).replace(/\.[^.]+$/, '');
    const ext = path.posix.extname(m.rel_path);
    const nomeArrumado = `${nomeDoVideo} - Descrição${ext}`;
    const relArrumado = pastaDoVideo ? `${pastaDoVideo}/${nomeArrumado}` : nomeArrumado;
    let rel = m.rel_path;
    let arrumado: 'movido' | 'atalho' | 'ja-estava' | null = null;

    if (m.rel_path === relArrumado) arrumado = 'ja-estava';
    else if (l.source === 'local') {
      const de = path.join(l.root_path, ...m.rel_path.split('/'));
      const para = path.join(l.root_path, ...relArrumado.split('/'));
      const raizes = allowedRootsFor(config, db);
      try {
        if (isWithinRoots(de, raizes) && isWithinRoots(para, raizes) && fs.existsSync(de) && !fs.existsSync(para)) {
          try {
            fs.renameSync(de, para);
          } catch (e) {
            // Outro volume (EXDEV): copia e só então apaga o original.
            if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
            fs.copyFileSync(de, para, fs.constants.COPYFILE_EXCL);
            fs.unlinkSync(de);
          }
          db.prepare('UPDATE materials SET rel_path=?, module=? WHERE id=?').run(relArrumado, l.module, m.id);
          // Outra aula que apontava para o caminho antigo segue o arquivo.
          db.prepare('UPDATE lessons SET descricao_rel=? WHERE course_id=? AND descricao_rel=?').run(relArrumado, l.course_id, m.rel_path);
          rel = relArrumado;
          arrumado = 'movido';
        }
      } catch {
        // sem permissão, arquivo aberto em outro programa: fica onde está, só ligado
      }
    } else if (l.source === 'drive' && drive && l.remote_id && m.remote_id) {
      try {
        const cliente = drive.cliente(resourceKeyDoCurso(l.drive_folder_id, l.drive_resource_key));
        const [pai] = await cliente.paisDe(l.remote_id);
        if (pai) {
          const ja = await cliente.listarComMarcas(
            `'${pai}' in parents and trashed=false and name='${nomeArrumado.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`,
          );
          if (!ja.length) await cliente.criarAtalho(nomeArrumado, m.remote_id, pai, { astroflixDescricao: m.remote_id });
          arrumado = 'atalho';
        }
      } catch {
        // pasta de outra pessoa (só leitura) ou login sem drive.file: fica só ligado
      }
    }

    gravar.run(null, rel, id);
    return { ok: true, arquivo: rel, arrumado };
  });

    // O botão direito da aula na página do curso (Drive e Telegram).
  const aulaRemota = (id: string) =>
    db
      .prepare("SELECT l.id, l.course_id, l.rel_path FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id=? AND c.source IN ('drive','telegram')")
      .get(id) as { id: string; course_id: string; rel_path: string } | undefined;

  app.post('/api/lessons/:id/baixar', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!aulaRemota(id)) return reply.code(404).send({ error: 'not_found' });
    if (!drive) return reply.code(503).send({ error: 'sem-conexao' });
    drive.baixador.baixarAula(id);
    return reply.code(202).send();
  });

  // O <video> falhou numa aula que o flag (pela extensão) dizia tocável: um .mp4
  // em HEVC, ou MPEG-TS renomeado. Da origem ela nunca vai tocar, então vai para o
  // cache e é convertida; a interface espera e começa a tocar quando chegar.
  app.post('/api/lessons/:id/preparar', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!aulaRemota(id)) return reply.code(404).send({ error: 'not_found' });
    if (!drive) return reply.code(503).send({ error: 'sem-conexao' });
    // Não cabe no cache (ou não há onde gravar): marcada "não toca", ficaria
    // esperando para sempre, e nem reabrir a deixaria tentar a origem de novo.
    const tamanho = Number((db.prepare('SELECT size_bytes FROM lessons WHERE id=?').get(id) as { size_bytes: number }).size_bytes ?? 0);
    if (!config.downloadsDir || tamanho > limiteDoCache(db)) return reply.code(409).send({ error: 'nao-cabe' });
    db.prepare('UPDATE lessons SET playable=0 WHERE id=?').run(id);
    drive.baixador.pedirAula(id);
    return reply.code(204).send();
  });

  app.delete('/api/lessons/:id/baixado', async (req, reply) => {
    const a = aulaRemota((req.params as { id: string }).id);
    if (!a) return reply.code(404).send({ error: 'not_found' });
    await drive?.baixador.esquecerAula(a.id);
    apagarBaixado(db, config, { tipo: 'aula', id: a.id, courseId: a.course_id, relPath: a.rel_path });
    return reply.code(204).send();
  });

  app.patch('/api/lessons/:id/progress', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = req.body as { position_sec: number; furthest_sec: number; duration_sec: number | null };
    if (!db.prepare('SELECT 1 FROM lessons WHERE id=?').get(id)) { reply.code(404); return { error: 'not_found' }; }
    db.prepare(`
      INSERT INTO progress (lesson_id, position_sec, furthest_sec, duration_sec, updated_at)
      VALUES (@id, @pos, @furthest, @dur, @now)
      ON CONFLICT(lesson_id) DO UPDATE SET
        position_sec = excluded.position_sec,
        furthest_sec = MAX(furthest_sec, excluded.furthest_sec),
        duration_sec = COALESCE(excluded.duration_sec, duration_sec),
        updated_at   = excluded.updated_at
    `).run({ id, pos: b.position_sec, furthest: b.furthest_sec, dur: b.duration_sec ?? null, now: new Date().toISOString() });
    reply.code(204);
  });

  app.post('/api/lessons/:id/complete', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = req.body as { completed: boolean };
    const aula = db
      .prepare('SELECT l.course_id, c.source FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id=?')
      .get(id) as { course_id: string; source: string } | undefined;
    if (!aula) { reply.code(404); return { error: 'not_found' }; }
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO progress (lesson_id, position_sec, furthest_sec, completed, completed_at, auto_completed, updated_at)
      VALUES (@id, 0, 0, @completed, @completedAt, 0, @now)
      ON CONFLICT(lesson_id) DO UPDATE SET
        completed = excluded.completed,
        completed_at = excluded.completed_at,
        auto_completed = 0,
        updated_at = excluded.updated_at
    `).run({ id, completed: b.completed ? 1 : 0, completedAt: b.completed ? now : null, now });
    // Vista: a cópia convertida no cache não serve mais (a aberta sai quando outra abrir).
    if (b.completed && (aula.source === 'drive' || aula.source === 'telegram')) drive?.baixador.aulaConcluida(id);
    reply.code(204);
  });
}
