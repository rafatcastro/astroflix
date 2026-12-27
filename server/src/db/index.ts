import { createRequire } from 'node:module';
import type { DatabaseSync as TipoDoBanco } from 'node:sqlite';
import { SCHEMA_V1 } from './schema';
import { compararCaminhos, compararNomes } from '../scan/natural-sort';
import { deriveCourse } from '../scan/derive';
import { parciaisAntes, type Parciais } from '../armazenamento';

// node:sqlite entra por require(), e não por import estático, para o aviso de
// "feature experimental" poder ser silenciado (ver quiet.ts).
//
// O motivo é sutil: em ESM, os módulos embutidos são instanciados na fase de
// LIGAÇÃO, antes de qualquer corpo de módulo rodar — inclusive o do quiet.ts.
// Um require() é chamada de execução, então acontece depois do filtro estar de
// pé. O `import type` acima não conta: tipos somem na compilação e não criam
// dependência nenhuma em tempo de execução.
//
// O ternário cobre os dois formatos em que este código roda: empacotado em
// CommonJS (onde require é nativo) e direto do fonte em ESM pelo tsx (onde não
// é, e o createRequire resolve).
declare const require: NodeJS.Require | undefined;
const requerer: NodeJS.Require = typeof require === 'function' ? require : createRequire(import.meta.url);

const { DatabaseSync } = requerer('node:sqlite') as {
  DatabaseSync: new (caminho: string) => TipoDoBanco;
};

/**
 * O banco do Astroflix usa o SQLite que já vem dentro do Node (`node:sqlite`),
 * e não um módulo nativo.
 *
 * O motivo é a embalagem: um `.node` compilado não entra num executável único,
 * então enquanto o SQLite fosse um módulo nativo o app jamais viraria "baixe um
 * arquivo e rode". Sem ele, o servidor inteiro é JavaScript puro.
 *
 * Em troca, faltam dois açúcares que o better-sqlite3 dava de graça — `pragma()`
 * e `transaction()`. Estão aqui embaixo, e são a única coisa que o resto do
 * código precisa saber sobre a diferença.
 */
export type Db = TipoDoBanco;

/**
 * Lê ou escreve um PRAGMA.
 *
 * `pragma(db, 'user_version')` lê; `pragma(db, 'user_version = 2')` escreve.
 * Leitura devolve o primeiro (e único) valor da linha, como o better-sqlite3
 * fazia com `{ simple: true }`.
 */
export function pragma(db: Db, expr: string): unknown {
  if (expr.includes('=')) {
    db.exec(`PRAGMA ${expr}`);
    return undefined;
  }
  const row = db.prepare(`PRAGMA ${expr}`).get() as Record<string, unknown> | undefined;
  return row ? Object.values(row)[0] : undefined;
}

// Profundidade POR BANCO, não global: a suíte de testes mantém vários bancos
// abertos ao mesmo tempo, e um contador único faria um confundir o estado do
// outro. WeakMap para o banco poder ser coletado normalmente.
const profundidade = new WeakMap<Db, number>();

/**
 * Roda `fn` dentro de uma transação, desfazendo tudo se algo falhar.
 *
 * Aninhamento usa SAVEPOINT porque o SQLite recusa BEGIN dentro de BEGIN — e
 * aninhar acontece de verdade: o import chama createCourseFromPath, que já abre
 * a própria transação.
 */
export function transaction(db: Db, fn: () => void): void {
  const nivel = profundidade.get(db) ?? 0;
  const ponto = `learnflix_sp_${nivel}`;

  db.exec(nivel === 0 ? 'BEGIN' : `SAVEPOINT ${ponto}`);
  profundidade.set(db, nivel + 1);

  try {
    fn();
    db.exec(nivel === 0 ? 'COMMIT' : `RELEASE ${ponto}`);
  } catch (err) {
    // ROLLBACK TO não encerra o savepoint — sem o RELEASE em seguida, ele
    // continuaria aberto e o próximo nível reusaria o mesmo nome.
    if (nivel === 0) db.exec('ROLLBACK');
    else {
      db.exec(`ROLLBACK TO ${ponto}`);
      db.exec(`RELEASE ${ponto}`);
    }
    throw err;
  } finally {
    profundidade.set(db, nivel);
  }
}

// Runner de migrações guardado por PRAGMA user_version. Para evoluir o schema,
// acrescente um bloco `if (version < N)` novo — nunca edite o SCHEMA_V1 no lugar,
// senão os bancos já existentes ficam para trás.
const ULTIMA_VERSAO = 20;

// `ate` existe para os testes montarem um banco parado numa versão antiga de
// verdade; o app sempre migra até a última.
export function migrate(db: Db, ate: number = ULTIMA_VERSAO): void {
  const version = pragma(db, 'user_version') as number;
  if (version < 1 && ate >= 1) {
    db.exec(SCHEMA_V1);
    pragma(db, 'user_version = 1');
  }
  if (version < 2 && ate >= 2) {
    // Cursos do Google Drive. `source` com DEFAULT 'local' deixa todo curso
    // existente como estava; o progresso segue preso ao rel_path, e o remote_id
    // é só o endereço da aula no Drive, nunca a identidade dela.
    transaction(db, () => {
      db.exec(`
        ALTER TABLE courses   ADD COLUMN source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local','drive'));
        ALTER TABLE courses   ADD COLUMN drive_folder_id TEXT;
        ALTER TABLE courses   ADD COLUMN drive_resource_key TEXT;
        ALTER TABLE lessons   ADD COLUMN remote_id TEXT;
        ALTER TABLE materials ADD COLUMN remote_id TEXT;
      `);
      pragma(db, 'user_version = 2');
    });
  }
  if (version < 3 && ate >= 3) {
    // Cursos do Telegram. O CHECK de `source` não se altera no SQLite, então a
    // tabela é reconstruída pelo procedimento oficial (sqlite.org/lang_altertable):
    // FKs desligadas FORA da transação (dentro, o PRAGMA é ignorado), cópia,
    // troca de nome e foreign_key_check antes de confirmar. Sem desligar, o
    // DROP TABLE apagaria em cascata todas as aulas e todo o progresso.
    // telegram_peer guarda onde o grupo mora (ver PeerTelegram).
    const fkAntes = pragma(db, 'foreign_keys') as number;
    pragma(db, 'foreign_keys = OFF');
    try {
      transaction(db, () => {
        db.exec(`
          CREATE TABLE courses_v3 (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            root_path TEXT NOT NULL,
            structure TEXT NOT NULL CHECK (structure IN ('modules','flat')),
            archived INTEGER NOT NULL DEFAULT 0,
            sort_index INTEGER,
            poster_lesson_id TEXT,
            cover_path TEXT,
            collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_scanned_at TEXT,
            source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local','drive','telegram')),
            drive_folder_id TEXT,
            drive_resource_key TEXT,
            telegram_peer TEXT
          );
          INSERT INTO courses_v3 (id, title, root_path, structure, archived, sort_index, poster_lesson_id, cover_path,
                                  collection_id, created_at, updated_at, last_scanned_at, source, drive_folder_id, drive_resource_key)
            SELECT id, title, root_path, structure, archived, sort_index, poster_lesson_id, cover_path,
                   collection_id, created_at, updated_at, last_scanned_at, source, drive_folder_id, drive_resource_key
            FROM courses;
          DROP TABLE courses;
          ALTER TABLE courses_v3 RENAME TO courses;
        `);
        const quebradas = db.prepare('PRAGMA foreign_key_check').all();
        if (quebradas.length) throw new Error(`migração v3: ${quebradas.length} chaves estrangeiras quebradas`);
        pragma(db, 'user_version = 3');
      });
    } finally {
      if (fkAntes) pragma(db, 'foreign_keys = ON');
    }
  }
  if (version < 4 && ate >= 4) {
    // Flashcards (anki/). Curso e aula nulos = card geral; aula nula com curso =
    // card do curso todo. Apagar a aula (re-scan) não pode levar o card que a
    // pessoa escreveu: ele fica no curso. Apagar o curso leva os cards daqui,
    // e no Anki eles continuam. `pendente` é o que ainda falta mandar ao Anki.
    transaction(db, () => {
      db.exec(`
        CREATE TABLE flashcards (
          id TEXT PRIMARY KEY,
          course_id TEXT REFERENCES courses(id) ON DELETE CASCADE,
          lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
          minuto_sec REAL,
          frente TEXT NOT NULL,
          verso TEXT NOT NULL,
          anki_note_id INTEGER,
          pendente TEXT CHECK (pendente IN ('criar','editar','apagar')),
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE INDEX idx_flashcards_course ON flashcards(course_id);
        CREATE INDEX idx_flashcards_lesson ON flashcards(lesson_id);
      `);
      pragma(db, 'user_version = 4');
    });
  }
  if (version < 5 && ate >= 5) {
    // Conta e nuvem (nuvem/). Gatilhos anotam em nuvem_fila o que mudou nas tabelas
    // que sobem; o enviador lê a fila e manda ao Supabase. Assim nenhuma rota
    // precisou saber da nuvem. Uma linha por (tabela, chave): mudar a mesma aula
    // dez vezes é um envio só. Reanotar dá um seq novo, e o enviador só apaga os
    // seqs que leu: uma mudança que chega durante o envio não se perde.
    // Quando quem escreve é a própria sincronização (descida), nuvem_estado tem
    // 'aplicando' e os gatilhos não disparam: senão tudo que desce subiria de volta.
    // Só as colunas que vão para a nuvem disparam: o re-scan regrava mtime e capa
    // de toda aula, e isso não é mudança da conta.
    const CHAVE_AULA = "json_object('curso', X.course_id, 'rel', X.rel_path)";
    const quieto = "NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')";
    const gatilhos: Array<[string, string, string, string]> = [
      // [tabela, colunas do UPDATE, nome na fila, chave]
      ['collections', 'name, sort_index', 'colecao', 'X.id'],
      [
        'courses',
        'title, root_path, structure, archived, sort_index, collection_id, poster_lesson_id, drive_folder_id, drive_resource_key, telegram_peer',
        'curso',
        'X.id',
      ],
      ['lessons', 'title, module, order_index, module_order, duration_sec, remote_id, rel_path', 'aula', CHAVE_AULA],
      ['progress', 'position_sec, furthest_sec, duration_sec, completed, completed_at, auto_completed', 'progresso', 'X.lesson_id'],
      ['flashcards', 'frente, verso, lesson_id, course_id, minuto_sec, anki_note_id, pendente', 'flashcard', 'X.id'],
    ];
    const sql = [
      `CREATE TABLE nuvem_fila (
         seq INTEGER PRIMARY KEY AUTOINCREMENT,
         tabela TEXT NOT NULL,
         chave TEXT NOT NULL,
         UNIQUE (tabela, chave)
       );`,
      `CREATE TABLE nuvem_estado (chave TEXT PRIMARY KEY, valor TEXT);`,
    ];
    for (const [t, cols, nome, chave] of gatilhos) {
      // DELETE + INSERT e não OR REPLACE: dentro de um gatilho disparado por ação de
      // chave estrangeira (curso apagado → SET NULL), o OR REPLACE do gatilho não vale
      // e o UNIQUE derrubava a operação de quem só queria apagar uma biblioteca.
      const ins = (X: string) => {
        const k = chave.replaceAll('X.', X + '.');
        return `DELETE FROM nuvem_fila WHERE tabela = '${nome}' AND chave = ${k}; INSERT INTO nuvem_fila (tabela, chave) VALUES ('${nome}', ${k});`;
      };
      sql.push(
        `CREATE TRIGGER nuvem_${t}_ins AFTER INSERT ON ${t} WHEN ${quieto} BEGIN ${ins('NEW')} END;`,
        `CREATE TRIGGER nuvem_${t}_upd AFTER UPDATE OF ${cols} ON ${t} WHEN ${quieto} BEGIN ${ins('NEW')} ${ins('OLD')} END;`,
        `CREATE TRIGGER nuvem_${t}_del AFTER DELETE ON ${t} WHEN ${quieto} BEGIN ${ins('OLD')} END;`,
      );
    }
    transaction(db, () => {
      db.exec(sql.join('\n'));
      pragma(db, 'user_version = 5');
    });
  }
  if (version < 6 && ate >= 6) {
    // PDFs (livros, questões, apostilas): routes/documentos.ts. Um arquivo do disco
    // por linha, nunca copiado nem alterado. A categoria é texto livre: as que
    // existem são as que algum PDF usa, sem tabela à parte para ficar órfã.
    // `leitura_em` é quando a pessoa mexeu na leitura (página ou lido): decide
    // quem vence entre duas máquinas, como o alterado_em do progresso.
    transaction(db, () => {
      db.exec(`
        CREATE TABLE documentos (
          id TEXT PRIMARY KEY,
          titulo TEXT NOT NULL,
          categoria TEXT,
          caminho TEXT NOT NULL,
          tamanho INTEGER NOT NULL DEFAULT 0,
          paginas INTEGER,
          pagina INTEGER NOT NULL DEFAULT 1,
          lido INTEGER NOT NULL DEFAULT 0,
          lido_em TEXT,
          leitura_em TEXT,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE INDEX idx_documentos_caminho ON documentos(caminho);
        CREATE TRIGGER nuvem_documentos_ins AFTER INSERT ON documentos
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'documento' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('documento', NEW.id); END;
        CREATE TRIGGER nuvem_documentos_upd AFTER UPDATE OF titulo, categoria, caminho, paginas, pagina, lido ON documentos
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'documento' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('documento', NEW.id); END;
        CREATE TRIGGER nuvem_documentos_del AFTER DELETE ON documentos
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'documento' AND chave = OLD.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('documento', OLD.id); END;
      `);
      pragma(db, 'user_version = 6');
    });
  }
  if (version < 7 && ate >= 7) {
    // Categorias: as bibliotecas (collections) viram o nível de cima de tudo, com
    // cursos, PDFs e questões dentro. `acessado_em` ordena o menu principal (a
    // última aberta primeiro) e é desta máquina, por isso fica fora dos gatilhos.
    // A "categoria" que o PDF tinha (Livros, Questões…) passa a se chamar tipo.
    // Flashcards ganham a origem PDF (documento + página) e a questão geral de uma
    // categoria (collection_id). `baralho` é onde o card está no Anki agora: quando
    // difere do que o curso/PDF/categoria pede (renomeou, mudou de categoria), o
    // card é movido lá.
    transaction(db, () => {
      db.exec(`
        ALTER TABLE collections ADD COLUMN acessado_em TEXT;
        ALTER TABLE documentos RENAME COLUMN categoria TO tipo;
        ALTER TABLE documentos ADD COLUMN collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL;
        ALTER TABLE flashcards ADD COLUMN documento_id TEXT REFERENCES documentos(id) ON DELETE CASCADE;
        ALTER TABLE flashcards ADD COLUMN pagina INTEGER;
        ALTER TABLE flashcards ADD COLUMN collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL;
        ALTER TABLE flashcards ADD COLUMN baralho TEXT;
        CREATE INDEX idx_flashcards_documento ON flashcards(documento_id);
        DROP TRIGGER nuvem_documentos_upd;
        CREATE TRIGGER nuvem_documentos_upd AFTER UPDATE OF titulo, tipo, collection_id, caminho, paginas, pagina, lido ON documentos
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'documento' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('documento', NEW.id); END;
        DROP TRIGGER nuvem_flashcards_upd;
        CREATE TRIGGER nuvem_flashcards_upd AFTER UPDATE OF frente, verso, lesson_id, course_id, minuto_sec, anki_note_id, pendente,
            documento_id, pagina, collection_id ON flashcards
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'flashcard' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('flashcard', NEW.id);
                DELETE FROM nuvem_fila WHERE tabela = 'flashcard' AND chave = OLD.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('flashcard', OLD.id); END;
      `);
      pragma(db, 'user_version = 7');
    });
  }
  if (version < 8 && ate >= 8) {
    // PDFs do Google Drive: lidos direto de lá (Range), sem cópia no disco. O
    // caminho fica vazio; `drive_resource_keys` é o cabeçalho que o Drive pede
    // para arquivos compartilhados por link antigo.
    transaction(db, () => {
      db.exec(`
        ALTER TABLE documentos ADD COLUMN origem TEXT NOT NULL DEFAULT 'local';
        ALTER TABLE documentos ADD COLUMN drive_id TEXT;
        ALTER TABLE documentos ADD COLUMN drive_resource_keys TEXT;
        CREATE INDEX idx_documentos_drive ON documentos(drive_id);
      `);
      pragma(db, 'user_version = 8');
    });
  }
  if (version < 9 && ate >= 9) {
    // Emoji da categoria (o que a representa no menu principal). Vai para a conta,
    // então entra no gatilho de UPDATE das coleções.
    transaction(db, () => {
      db.exec(`
        ALTER TABLE collections ADD COLUMN emoji TEXT;
        DROP TRIGGER nuvem_collections_upd;
        CREATE TRIGGER nuvem_collections_upd AFTER UPDATE OF name, sort_index, emoji ON collections
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'colecao' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('colecao', NEW.id);
                DELETE FROM nuvem_fila WHERE tabela = 'colecao' AND chave = OLD.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('colecao', OLD.id); END;
      `);
      pragma(db, 'user_version = 9');
    });
  }
  if (version < 10 && ate >= 10) {
    // Estudo: pomodoros concluídos e tempo de aula assistido, para o painel da tela
    // principal (hoje, semana, mês, total). `dia` é a data local de quem estudou:
    // "hoje" é o dia do relógio da pessoa, não o do UTC. `tempo_aula` tem uma linha
    // por máquina, dia e curso (o id junta os três), então duas máquinas nunca
    // disputam o mesmo número: a nuvem só guarda cada uma e o painel soma.
    transaction(db, () => {
      db.exec(`
        CREATE TABLE pomodoros (
          id TEXT PRIMARY KEY,
          collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
          inicio TEXT NOT NULL,
          fim TEXT NOT NULL,
          minutos INTEGER NOT NULL,
          dia TEXT NOT NULL
        );
        CREATE INDEX idx_pomodoros_dia ON pomodoros(dia);
        CREATE TABLE tempo_aula (
          id TEXT PRIMARY KEY,
          dia TEXT NOT NULL,
          course_id TEXT,
          collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
          segundos INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX idx_tempo_aula_dia ON tempo_aula(dia);
        CREATE TRIGGER nuvem_pomodoros_ins AFTER INSERT ON pomodoros
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN INSERT OR IGNORE INTO nuvem_fila (tabela, chave) VALUES ('pomodoro', NEW.id); END;
        CREATE TRIGGER nuvem_pomodoros_upd AFTER UPDATE ON pomodoros
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'pomodoro' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('pomodoro', NEW.id); END;
        CREATE TRIGGER nuvem_tempo_aula_ins AFTER INSERT ON tempo_aula
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN INSERT OR IGNORE INTO nuvem_fila (tabela, chave) VALUES ('tempo_aula', NEW.id); END;
        CREATE TRIGGER nuvem_tempo_aula_upd AFTER UPDATE ON tempo_aula
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'tempo_aula' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('tempo_aula', NEW.id); END;
      `);
      pragma(db, 'user_version = 10');
    });
  }
  if (version < 11 && ate >= 11) {
    // Onde cada aula e material do Drive ou do Telegram foi baixado, com o nome
    // real, na pasta de armazenamento (armazenamento.ts). Só desta máquina: não
    // tem gatilho da nuvem, porque o caminho não vale em outro computador. O
    // `item_id` não tem chave estrangeira (aponta para aula ou material, conforme
    // o tipo); a do curso leva tudo junto quando ele é excluído.
    // `pastas_baixadas` guarda a pasta de cada curso dentro da raiz: o nome sai
    // do título no primeiro download e não muda se o curso for renomeado.
    transaction(db, () => {
      db.exec(`
        CREATE TABLE baixados (
          tipo TEXT NOT NULL CHECK (tipo IN ('aula','material')),
          item_id TEXT NOT NULL,
          course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
          arquivo TEXT NOT NULL,
          convertido INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (tipo, item_id)
        );
        CREATE INDEX idx_baixados_curso ON baixados(course_id);
        CREATE TABLE pastas_baixadas (
          course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
          raiz TEXT NOT NULL,
          pasta TEXT NOT NULL
        );
      `);
      pragma(db, 'user_version = 11');
    });
  }

  // v12: "Conectar a uma pasta". A pasta do curso pode ser uma pasta da pessoa
  // (conectada=1): o app adota o que já está lá e só acrescenta arquivos; nunca
  // apaga, renomeia nem converte no lugar (ver armazenamento.ts).
  if (version < 12 && ate >= 12) {
    transaction(db, () => {
      db.exec('ALTER TABLE pastas_baixadas ADD COLUMN conectada INTEGER NOT NULL DEFAULT 0');
      pragma(db, 'user_version = 12');
    });
  }

  // v13: as aulas passam a seguir o número de cada pasta, nível por nível
  // (compararCaminhos). Só um novo escaneio refazia a ordem, então os cursos já
  // importados ficariam na antiga. O Telegram fica de fora: a ordem dele é a de
  // postagem e a dos tópicos, que o escaneio dele monta. As faltantes mantêm o
  // lugar no fim (order_index ≥ 100000, ver reconcile.ts).
  if (version < 13 && ate >= 13) {
    transaction(db, () => {
      const cursos = db.prepare("SELECT id FROM courses WHERE source != 'telegram'").all() as { id: string }[];
      const aulasDo = db.prepare('SELECT id, rel_path, module FROM lessons WHERE course_id=? AND missing=0');
      const ordenar = db.prepare('UPDATE lessons SET order_index=?, module_order=? WHERE id=?');
      for (const { id } of cursos) {
        const aulas = aulasDo.all(id) as { id: string; rel_path: string; module: string | null }[];
        const modulos = [...new Set(aulas.map((a) => a.module))].sort((a, b) =>
          a === null ? -1 : b === null ? 1 : compararNomes(a, b),
        );
        aulas.sort((a, b) => modulos.indexOf(a.module) - modulos.indexOf(b.module) || compararCaminhos(a.rel_path, b.rel_path));
        aulas.forEach((a, i) => ordenar.run(i, modulos.indexOf(a.module), a.id));
      }
      pragma(db, 'user_version = 13');
    });
  }

  // v14: o cache automático das aulas remotas e o estado das capas. As duas são
  // só desta máquina, sem gatilho da nuvem: o arquivo do cache e a capa moram
  // neste disco, e outra máquina monta os seus.
  // - cache_aulas: a aula aberta que precisa de conversão para tocar (hoje; antes, também as próximas).
  //   Diferente de `baixados` (o "Baixar", que é da pessoa e nunca sai sozinho),
  //   o cache tem limite e o app apaga o mais antigo (cache-aulas.ts).
  // - capas_estado: a capa que falhou e quando tentar de novo. Sem isso, cada tela
  //   pedia de novo ao Drive ou ao Telegram a capa que não existe (fila-capas.ts).
  if (version < 14 && ate >= 14) {
    transaction(db, () => {
      db.exec(`
        CREATE TABLE cache_aulas (
          lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
          arquivo TEXT NOT NULL,
          bytes INTEGER NOT NULL,
          convertido INTEGER NOT NULL DEFAULT 0,
          usado_em INTEGER NOT NULL
        );
        CREATE TABLE capas_estado (
          lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
          tentativas INTEGER NOT NULL,
          proxima_em INTEGER NOT NULL,
          motivo TEXT NOT NULL
        );
      `);
      pragma(db, 'user_version = 14');
    });
  }
  // v15: o título que a pessoa deu à aula ("Renomear"). O `title` vem do nome do
  // arquivo (ou da legenda do Telegram) e todo re-escaneio o refaz; renomear o
  // arquivo mudaria o rel_path, que é a identidade da aula na nuvem e no progresso.
  // O re-escaneio mantém este quando ele existe (reconcile.ts).
  if (version < 15 && ate >= 15) {
    transaction(db, () => {
      db.exec('ALTER TABLE lessons ADD COLUMN titulo_editado TEXT');
      pragma(db, 'user_version = 15');
    });
  }
  if (version < 16 && ate >= 16) {
    // O mapeamento do curso (MapearCurso.tsx): a pessoa monta os módulos, arrasta as
    // aulas, renomeia e liga um arquivo como descrição. `mapeada` = módulo, ordem e
    // título são dela: o re-escaneio deixa de recalcular os três a partir das pastas
    // (que nunca mudam no disco). `descricao_rel` é o rel_path do arquivo que é a
    // descrição da aula ('' = nenhuma, nem a adivinhada pelo nome). `mapa_pendente`
    // abre o mapeamento na primeira visita ao curso recém-importado.
    // O gatilho da nuvem passa a ver as duas colunas novas da aula.
    transaction(db, () => {
      db.exec(`
        ALTER TABLE lessons ADD COLUMN mapeada INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE lessons ADD COLUMN descricao_rel TEXT;
        ALTER TABLE courses ADD COLUMN mapa_pendente INTEGER NOT NULL DEFAULT 0;
        DROP TRIGGER IF EXISTS nuvem_lessons_upd;
        CREATE TRIGGER nuvem_lessons_upd
          AFTER UPDATE OF title, module, order_index, module_order, duration_sec, remote_id, rel_path, mapeada, descricao_rel ON lessons
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN
            DELETE FROM nuvem_fila WHERE tabela = 'aula' AND chave = json_object('curso', NEW.course_id, 'rel', NEW.rel_path);
            INSERT INTO nuvem_fila (tabela, chave) VALUES ('aula', json_object('curso', NEW.course_id, 'rel', NEW.rel_path));
            DELETE FROM nuvem_fila WHERE tabela = 'aula' AND chave = json_object('curso', OLD.course_id, 'rel', OLD.rel_path);
            INSERT INTO nuvem_fila (tabela, chave) VALUES ('aula', json_object('curso', OLD.course_id, 'rel', OLD.rel_path));
          END;
      `);
      pragma(db, 'user_version = 16');
    });
  }
  if (version < 17 && ate >= 17) {
    // O mapeamento passou a ser só do Telegram: num curso local ou do Drive as pastas
    // já são a organização, e o mapeamento feito neles deixava a página sem a árvore
    // das pastas (e os títulos com as pastas coladas, "Módulo — Aula"). Devolve esses
    // cursos ao que o deriveCourse tira dos rel_path. As aulas que chegaram depois do
    // mapeamento (ordem 50000+) também voltam à ordem natural, porque o derive roda
    // sobre todas as aulas do curso. `titulo_editado` e `descricao_rel` são escolhas
    // da pessoa e ficam. Os gatilhos da nuvem ficam ligados: a mudança tem de subir,
    // senão a descida devolveria o mapeamento antigo às outras máquinas.
    transaction(db, () => {
      type Aula = { rel_path: string; size_bytes: number; mtime: number };
      const cursos = db.prepare("SELECT id, source FROM courses WHERE source IN ('local','drive')").all() as Array<{ id: string; source: string }>;
      const aulasDo = db.prepare('SELECT rel_path, size_bytes, mtime FROM lessons WHERE course_id=?');
      const temMapeada = db.prepare('SELECT 1 FROM lessons WHERE course_id=? AND mapeada=1 LIMIT 1');
      const gravarAula = db.prepare('UPDATE lessons SET module=?, module_order=?, order_index=?, mapeada=0 WHERE course_id=? AND rel_path=?');
      const gravarEstrutura = db.prepare('UPDATE courses SET structure=? WHERE id=?');
      const semTitulo = db.prepare('SELECT rel_path, title FROM lessons WHERE course_id=? AND titulo_editado IS NULL');
      const gravarTitulo = db.prepare('UPDATE lessons SET title=? WHERE course_id=? AND rel_path=?');
      const reorganizar: string[] = [];
      const parciais: Record<string, Parciais> = {};
      for (const curso of cursos) {
        if (temMapeada.get(curso.id)) {
          // Onde os downloads interrompidos estão agora (no caminho do mapeamento),
          // antes de o mapeamento sair: sem isso o `.part` não seria mais achado e o
          // download recomeçaria do zero.
          if (curso.source === 'drive') parciais[curso.id] = parciaisAntes(db, curso.id);
          const aulas = aulasDo.all(curso.id) as Aula[];
          const derivado = deriveCourse(aulas.map((a) => ({ relPath: a.rel_path, sizeBytes: a.size_bytes, mtime: a.mtime })));
          for (const l of derivado.lessons) gravarAula.run(l.module, l.moduleOrder, l.orderIndex, curso.id, l.relPath);
          gravarEstrutura.run(derivado.structure, curso.id);
          // No Drive o "Baixar" segue o mapeamento (NN - Módulo/NN - Título.ext): os
          // arquivos voltam às pastas no index.ts, que tem a config e roda antes de os
          // downloads retomarem.
          if (curso.source === 'drive') reorganizar.push(curso.id);
        }
        // Em todos, não só nos mapeados: o derive antigo colava as pastas no título
        // ("Sub / Pasta — Aula"). Só esse prefixo sai e o resto fica como está, sem
        // recalcular pelo nome do arquivo: `titulo_editado` não vai para a nuvem, então
        // um título renomeado em outra máquina (ou no mapeamento) chega aqui só em
        // `title` e seria apagado. A aula sem o prefixo não é tocada (nem sobe à nuvem).
        for (const a of semTitulo.all(curso.id) as Array<{ rel_path: string; title: string }>) {
          const segs = a.rel_path.split('/').filter(Boolean);
          if (segs.length <= 2) continue;
          const prefixo = `${segs.slice(1, -1).join(' / ')} — `;
          if (!a.title.startsWith(prefixo)) continue;
          const titulo = a.title.slice(prefixo.length);
          if (titulo) gravarTitulo.run(titulo, curso.id, a.rel_path);
        }
      }
      db.exec("UPDATE courses SET mapa_pendente=0 WHERE source IN ('local','drive')");
      if (reorganizar.length > 0) {
        db.prepare("INSERT INTO settings (key, value) VALUES ('mapa.reorganizar', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(reorganizar));
        db.prepare("INSERT INTO settings (key, value) VALUES ('mapa.parciais', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(parciais));
      }
      pragma(db, 'user_version = 17');
    });
  }
  if (version < 18 && ate >= 18) {
    // A lista de revisão (routes/revisao.ts): as listas são montadas a cada pedido a
    // partir das aulas concluídas; aqui fica só o que a pessoa marcou como revisado.
    // A aula entra por curso + rel_path, não pelo id: o id da aula é de cada máquina,
    // e a marcação tem de valer nas outras. Desmarcar grava `revisada = 0` em vez de
    // apagar, para a sincronização levar o "desfeito" (vale o `alterado_em` mais novo).
    transaction(db, () => {
      db.exec(`
        CREATE TABLE revisoes (
          id TEXT PRIMARY KEY,
          periodo TEXT NOT NULL,
          course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
          rel_path TEXT NOT NULL,
          revisada INTEGER NOT NULL DEFAULT 1,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX idx_revisoes_periodo ON revisoes(periodo);
        CREATE TRIGGER nuvem_revisoes_ins AFTER INSERT ON revisoes
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN INSERT OR IGNORE INTO nuvem_fila (tabela, chave) VALUES ('revisao', NEW.id); END;
        CREATE TRIGGER nuvem_revisoes_upd AFTER UPDATE ON revisoes
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN DELETE FROM nuvem_fila WHERE tabela = 'revisao' AND chave = NEW.id;
                INSERT INTO nuvem_fila (tabela, chave) VALUES ('revisao', NEW.id); END;
      `);
      pragma(db, 'user_version = 18');
    });
  }
  if (version < 19 && ate >= 19) {
    // Acabou o "Sem categoria": tudo mora numa categoria, e apagar a categoria apaga
    // o que está nela. O que estava sem vai para "Geral" (criada só se houver o que
    // mover). Daqui em diante, o que chegar sem categoria por qualquer caminho (scan,
    // Drive, Telegram, link, extensão, a descida da conta de uma versão antiga) cai
    // na última categoria aberta, pelos gatilhos: uma regra no banco em vez de uma
    // em cada rota, para nenhum caminho escapar. Sem categoria nenhuma, nasce "Geral".
    const agora = new Date().toISOString();
    // "Geral" tem id fixo: duas máquinas da mesma conta que a criam cada uma chegam à
    // mesma linha na nuvem, em vez de duas categorias "Geral".
    const criarGeral = `INSERT OR IGNORE INTO collections (id, name, created_at) SELECT 'geral', 'Geral', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM collections);`;
    const padrao = `(SELECT id FROM collections ORDER BY acessado_em IS NULL, acessado_em DESC, created_at DESC LIMIT 1)`;
    transaction(db, () => {
      const orfaos = db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM courses WHERE collection_id IS NULL)
                + (SELECT COUNT(*) FROM documentos WHERE collection_id IS NULL)
                + (SELECT COUNT(*) FROM flashcards WHERE collection_id IS NULL AND course_id IS NULL AND documento_id IS NULL) AS n`,
        )
        .get() as { n: number };
      if (orfaos.n > 0) {
        const id = 'geral';
        db.prepare('INSERT OR IGNORE INTO collections (id, name, created_at) VALUES (?, ?, ?)').run(id, 'Geral', agora);
        db.prepare('UPDATE courses SET collection_id=? WHERE collection_id IS NULL').run(id);
        db.prepare('UPDATE documentos SET collection_id=? WHERE collection_id IS NULL').run(id);
        db.prepare('UPDATE flashcards SET collection_id=? WHERE collection_id IS NULL AND course_id IS NULL AND documento_id IS NULL').run(id);
        // O painel de estudo também: senão a fatia "Sem categoria" ficaria para sempre.
        db.prepare('UPDATE pomodoros SET collection_id=? WHERE collection_id IS NULL').run(id);
        db.prepare('UPDATE tempo_aula SET collection_id=? WHERE collection_id IS NULL').run(id);
      }
      const gatilho = (nome: string, quando: string, tabela: string, condicao: string, chave: string) => `
        CREATE TRIGGER ${nome} AFTER ${quando} ON ${tabela} WHEN ${condicao}
        BEGIN
          ${criarGeral}
          UPDATE ${tabela} SET collection_id = ${padrao} WHERE ${chave} = NEW.${chave};
        END;`;
      const geralFlashcard = 'NEW.collection_id IS NULL AND NEW.course_id IS NULL AND NEW.documento_id IS NULL';
      db.exec(
        [
          gatilho('categoria_courses_ins', 'INSERT', 'courses', 'NEW.collection_id IS NULL', 'id'),
          gatilho('categoria_courses_upd', 'UPDATE OF collection_id', 'courses', 'NEW.collection_id IS NULL', 'id'),
          gatilho('categoria_documentos_ins', 'INSERT', 'documentos', 'NEW.collection_id IS NULL', 'id'),
          gatilho('categoria_documentos_upd', 'UPDATE OF collection_id', 'documentos', 'NEW.collection_id IS NULL', 'id'),
          gatilho('categoria_flashcards_ins', 'INSERT', 'flashcards', geralFlashcard, 'id'),
          gatilho('categoria_flashcards_upd', 'UPDATE OF collection_id, course_id, documento_id', 'flashcards', geralFlashcard, 'id'),
        ].join('\n'),
      );
      pragma(db, 'user_version = 19');
    });
  }
  if (version < 20 && ate >= 20) {
    // A descrição escrita à mão ("Descrição…" da aula), para a aula que não veio com
    // um arquivo de texto. A apontada para um arquivo continua em `descricao_rel`.
    // O gatilho da nuvem passa a ver a coluna nova.
    transaction(db, () => {
      db.exec(`
        ALTER TABLE lessons ADD COLUMN descricao_texto TEXT;
        DROP TRIGGER IF EXISTS nuvem_lessons_upd;
        CREATE TRIGGER nuvem_lessons_upd
          AFTER UPDATE OF title, module, order_index, module_order, duration_sec, remote_id, rel_path, mapeada, descricao_rel, descricao_texto ON lessons
          WHEN NOT EXISTS (SELECT 1 FROM nuvem_estado WHERE chave = 'aplicando')
          BEGIN
            DELETE FROM nuvem_fila WHERE tabela = 'aula' AND chave = json_object('curso', NEW.course_id, 'rel', NEW.rel_path);
            INSERT INTO nuvem_fila (tabela, chave) VALUES ('aula', json_object('curso', NEW.course_id, 'rel', NEW.rel_path));
            DELETE FROM nuvem_fila WHERE tabela = 'aula' AND chave = json_object('curso', OLD.course_id, 'rel', OLD.rel_path);
            INSERT INTO nuvem_fila (tabela, chave) VALUES ('aula', json_object('curso', OLD.course_id, 'rel', OLD.rel_path));
          END;
      `);
      pragma(db, 'user_version = 20');
    });
  }
}

export function openDb(dbPath: string): Db {
  const db = new DatabaseSync(dbPath);
  pragma(db, 'journal_mode = WAL');
  pragma(db, 'foreign_keys = ON');
  migrate(db);
  return db;
}
