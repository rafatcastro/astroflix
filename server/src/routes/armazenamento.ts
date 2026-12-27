import fs from 'node:fs';
import { spawn } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db';
import type { AppConfig } from '../config';
import type { ServicosDrive } from '../drive/servicos';
import { apagarBaixados, pastaDeArmazenamento, usoDoArmazenamento as usoDosDownloads } from '../armazenamento';
import { definirLimiteDoCache, liberarCache, limparCache, usoDoCache } from '../cache-aulas';

// A seção Armazenamento das Configurações: quanto ocupa o que foi baixado, onde
// fica (a pasta Downloads), abrir a pasta no Finder/Explorer e limpar.

// Abre no gerenciador de arquivos do sistema. O caminho nunca vem da requisição:
// é a pasta de armazenamento ou a de um curso, as duas lidas do banco.
export function abrirNoSistema(pasta: string): void {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [pasta]] : process.platform === 'win32' ? ['explorer', [pasta]] : ['xdg-open', [pasta]];
  const p = spawn(cmd, args as string[], { detached: true, stdio: 'ignore', windowsHide: true });
  p.on('error', () => undefined);
  p.unref();
}

export async function armazenamentoRoutes(app: FastifyInstance, opts: { db: Db; config: AppConfig; drive?: ServicosDrive }): Promise<void> {
  const { db, config, drive } = opts;
  // O que foi baixado e, à parte, o cache automático (cache-aulas.ts).
  const usoDoArmazenamento = (d: Db, c: AppConfig) => ({ ...usoDosDownloads(d, c), cache: usoDoCache(d) });

  app.get('/api/armazenamento', async () => usoDoArmazenamento(db, config));

  app.post('/api/armazenamento/abrir', async (req, reply) => {
    const courseId = (req.body as { courseId?: unknown } | undefined)?.courseId;
    let pasta = pastaDeArmazenamento(db, config);
    if (typeof courseId === 'string') {
      const r = db.prepare('SELECT pasta, raiz, conectada FROM pastas_baixadas WHERE course_id=?').get(courseId) as
        | { pasta: string; raiz: string; conectada: number }
        | undefined;
      // A pasta conectada é da pessoa: abre se existir, e nunca é criada.
      if (r?.conectada) {
        if (!fs.existsSync(r.pasta)) return reply.code(404).send({ error: 'pasta-sumiu' });
        abrirNoSistema(r.pasta);
        return reply.code(204).send();
      }
      if (r && r.raiz === pasta && fs.existsSync(r.pasta)) pasta = r.pasta;
    }
    fs.mkdirSync(pasta, { recursive: true });
    abrirNoSistema(pasta);
    return reply.code(204).send();
  });

  // O limite do cache automático. Baixar o limite apaga o que passou dele na hora.
  app.put('/api/armazenamento/cache', async (req, reply) => {
    const limite = (req.body as { limite?: unknown } | undefined)?.limite;
    if (typeof limite !== 'number' || !definirLimiteDoCache(db, limite)) return reply.code(400).send({ error: 'limite-invalido' });
    liberarCache(db, drive?.baixador.janelaAtual() ?? new Set());
    return usoDoArmazenamento(db, config);
  });

  // "Limpar cache": só o cache automático; o que foi baixado fica.
  app.delete('/api/armazenamento/cache', async () => {
    await drive?.baixador.pararCache();
    limparCache(db, config);
    return usoDoArmazenamento(db, config);
  });

  // Limpar: para todos os downloads e apaga tudo o que o app baixou na pasta atual.
  // O progresso e os cursos ficam; as aulas voltam a tocar pela rede.
  app.delete('/api/armazenamento', async () => {
    await drive?.baixador.pararTudo(true);
    apagarBaixados(db, config);
    return usoDoArmazenamento(db, config);
  });
}
