import type { FastifyInstance } from 'fastify';
import type { Db } from '../db';
import type { CliObsidian } from '../obsidian/cli';
import { gravarConfig, lerConfig, NOTA_PADRAO, type ServicoObsidian } from '../obsidian/sincronizar';

// Configurações → Obsidian: liga a lista de revisão no Tasks, escolhe o cofre e a nota.

// A nota fica dentro do cofre: caminho relativo, sem subir de pasta, terminando em .md.
function notaValida(n: string): boolean {
  return n.length <= 200 && n.endsWith('.md') && !n.startsWith('/') && !/^[a-z]:/i.test(n) && !n.split(/[\\/]/).includes('..');
}

export async function obsidianRoutes(app: FastifyInstance, opts: { db: Db; cli: CliObsidian | null; servico: ServicoObsidian }): Promise<void> {
  const { db, cli, servico } = opts;

  app.get('/api/obsidian', async () => {
    let cofres: Array<{ nome: string; caminho: string }> = [];
    if (cli?.aberto()) cofres = await cli.cofres().catch(() => []);
    return { ...servico.estado(), cofres };
  });

  app.put('/api/obsidian', async (req, reply) => {
    const b = (req.body ?? {}) as { ativo?: unknown; cofre?: unknown; nota?: unknown };
    const atual = lerConfig(db);
    const nota = typeof b.nota === 'string' ? b.nota.trim() || NOTA_PADRAO : atual.nota;
    if (!notaValida(nota)) return reply.code(400).send({ error: 'nota-invalida' });
    const cofre = b.cofre === null ? null : typeof b.cofre === 'string' && b.cofre.trim() ? b.cofre.trim() : atual.cofre;
    gravarConfig(db, { ativo: typeof b.ativo === 'boolean' ? b.ativo : atual.ativo, cofre, nota });
    await servico.sincronizar();
    return servico.estado();
  });

  app.post('/api/obsidian/sincronizar', async () => {
    await servico.sincronizar();
    return servico.estado();
  });
}
