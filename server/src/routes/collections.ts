import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { transaction, type Db } from '../db';
import type { AppConfig } from '../config';
import type { ServicosDrive } from '../drive/servicos';
import { excluirCurso } from './courses';
import { renomearCategoria } from '../drive/espelho';

// Categorias (a tabela ainda se chama collections: eram as "bibliotecas" de cursos).
// Cada uma junta cursos, PDFs e questões, e o menu principal as lista pela última
// aberta. Não há mais "Sem categoria": excluir a categoria exclui o que está nela
// (os arquivos da pessoa e os downloads ficam no disco).
// Um emoji só (que pode ser vários code points: 👩🏽‍💻), ou nada. O teto barra texto
// colado por engano sem precisar de uma tabela de emojis no servidor.
function emojiDe(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t) return null;
  return [...t].length <= 10 && !/[\p{L}\p{N}]/u.test(t) ? t : undefined;
}

export async function collectionsRoutes(app: FastifyInstance, opts: { db: Db; config: AppConfig; drive?: ServicosDrive }): Promise<void> {
  const { db, config, drive } = opts;

  app.get('/api/collections', async () => {
    const rows = db
      .prepare(
        `SELECT c.id, c.name, c.emoji, c.acessado_em,
           (SELECT COUNT(*) FROM courses co WHERE co.collection_id = c.id AND co.archived = 0) AS n,
           (SELECT COUNT(*) FROM documentos d WHERE d.collection_id = c.id) AS pdfs
         FROM collections c
         ORDER BY c.acessado_em IS NULL, c.acessado_em DESC, c.name COLLATE NOCASE`,
      )
      .all() as any[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      emoji: r.emoji ?? null,
      courseCount: r.n,
      pdfCount: r.pdfs,
      acessadoEm: r.acessado_em ?? null,
    }));
  });

  app.post('/api/collections', async (req, reply) => {
    const b = req.body as { name?: unknown; emoji?: unknown; adotarSemCategoria?: unknown };
    if (typeof b?.name !== 'string' || b.name.trim() === '') {
      return reply.code(400).send({ error: 'invalid_name' });
    }
    const emoji = emojiDe(b.emoji);
    if (b.emoji !== undefined && emoji === undefined) return reply.code(400).send({ error: 'invalid_emoji' });
    const id = randomUUID();
    db.prepare('INSERT INTO collections (id, name, created_at, emoji) VALUES (?, ?, ?, ?)').run(
      id,
      b.name.trim(),
      new Date().toISOString(),
      emoji ?? null,
    );
    // "Sem categoria" ganhou nome: tudo o que estava sem vai para ela. As questões
    // gerais sem categoria também (os cards de curso e PDF seguem o curso e o PDF).
    if (b.adotarSemCategoria === true) {
      transaction(db, () => {
        db.prepare('UPDATE courses SET collection_id=? WHERE collection_id IS NULL').run(id);
        db.prepare('UPDATE documentos SET collection_id=? WHERE collection_id IS NULL').run(id);
        db.prepare('UPDATE flashcards SET collection_id=? WHERE collection_id IS NULL AND course_id IS NULL AND documento_id IS NULL').run(id);
      });
    }
    return reply.code(201).send({ id, name: b.name.trim(), emoji: emoji ?? null });
  });

  app.patch('/api/collections/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!db.prepare('SELECT 1 FROM collections WHERE id=?').get(id)) {
      return reply.code(404).send({ error: 'not_found' });
    }
    const b = (req.body ?? {}) as { name?: unknown; emoji?: unknown };
    if (b.name !== undefined && (typeof b.name !== 'string' || b.name.trim() === '')) {
      return reply.code(400).send({ error: 'invalid_name' });
    }
    const emoji = emojiDe(b.emoji);
    if (b.emoji !== undefined && emoji === undefined) return reply.code(400).send({ error: 'invalid_emoji' });
    if (typeof b.name === 'string') {
      db.prepare('UPDATE collections SET name=? WHERE id=?').run(b.name.trim(), id);
      // A pasta da categoria no espelho do Drive (se houver) acompanha o nome.
      if (drive?.auth.status().conectado) void renomearCategoria(drive.cliente(), { id, nome: b.name.trim() }).catch(() => {});
    }
    if (b.emoji !== undefined) db.prepare('UPDATE collections SET emoji=? WHERE id=?').run(emoji ?? null, id);
    return { ok: true };
  });

  // Entrou na categoria: ela sobe para o começo do menu principal.
  app.post('/api/collections/:id/acesso', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const r = db.prepare('UPDATE collections SET acessado_em=? WHERE id=?').run(new Date().toISOString(), id);
    if (!r.changes) return reply.code(404).send({ error: 'not_found' });
    return reply.code(204).send();
  });

  // O que sai junto, para a confirmação dizer os números antes.
  app.get('/api/collections/:id/conteudo', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!db.prepare('SELECT 1 FROM collections WHERE id=?').get(id)) return reply.code(404).send({ error: 'not_found' });
    const n = (sql: string) => (db.prepare(sql).get(id) as { n: number }).n;
    return {
      cursos: n('SELECT COUNT(*) AS n FROM courses WHERE collection_id=?'),
      pdfs: n('SELECT COUNT(*) AS n FROM documentos WHERE collection_id=?'),
      flashcards: n(
        `SELECT COUNT(*) AS n FROM flashcards f WHERE f.collection_id=?1
           OR f.course_id IN (SELECT id FROM courses WHERE collection_id=?1)
           OR f.documento_id IN (SELECT id FROM documentos WHERE collection_id=?1)`,
      ),
    };
  });

  // Apaga a categoria e tudo o que está nela: os cursos (como o "Excluir" do curso:
  // cache, capas e conversões saem, a pasta local e os downloads ficam), os PDFs (só
  // da estante: o arquivo fica) e os flashcards (as notas no Anki ficam: apagar lá
  // não teria volta).
  app.delete('/api/collections/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!db.prepare('SELECT 1 FROM collections WHERE id=?').get(id)) {
      return reply.code(404).send({ error: 'not_found' });
    }
    const cursos = db.prepare('SELECT id FROM courses WHERE collection_id=?').all(id) as Array<{ id: string }>;
    for (const c of cursos) await excluirCurso(db, config, drive, c.id);
    const docs = db.prepare('SELECT id FROM documentos WHERE collection_id=?').all(id) as Array<{ id: string }>;
    transaction(db, () => {
      db.prepare('DELETE FROM flashcards WHERE collection_id=? OR documento_id IN (SELECT id FROM documentos WHERE collection_id=?)').run(id, id);
      db.prepare('DELETE FROM documentos WHERE collection_id=?').run(id);
      db.prepare('DELETE FROM collections WHERE id=?').run(id);
    });
    for (const d of docs) fs.rmSync(path.join(config.thumbsDir, `documento-${d.id}.png`), { force: true });
    return reply.code(204).send();
  });
}
