// Um .zip montado na memória da aba, sem dependência. Os arquivos entram sem
// compressão ("store"): foto e vídeo já vêm comprimidos, e comprimir de novo só
// gastaria tempo da aba para ganhar quase nada. Os dados ficam em Blobs (o Chrome
// os guarda em disco quando passam da memória) e o .zip final é um Blob feito
// deles, sem cópia. Uma página com vídeos passa fácil de 4 GB: aí entra o ZIP64.

const TABELA = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 incremental: comece com 0 e passe o anterior a cada pedaço. */
export function crc32(anterior: number, dados: Uint8Array): number {
  let c = ~anterior >>> 0;
  for (let i = 0; i < dados.length; i++) c = TABELA[(c ^ dados[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const MAX32 = 0xffffffff;

function dosHora(d: Date): { hora: number; data: number } {
  return {
    hora: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    data: (Math.max(d.getFullYear() - 1980, 0) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export class Zip {
  private partes: BlobPart[] = [];
  private central: Uint8Array<ArrayBuffer>[] = [];
  private posicao = 0;
  private nomes = new Set<string>();
  private quando = dosHora(new Date());

  /** Um nome que ainda não está no .zip: o repetido ganha " (2)", " (3)"… antes da extensão. */
  nomeLivre(nome: string): string {
    let n = nome;
    for (let i = 2; this.nomes.has(n.toLowerCase()); i++) n = nome.replace(/(\.[^./]+)?$/, ` (${i})$1`);
    this.nomes.add(n.toLowerCase());
    return n;
  }

  /** Acrescenta um arquivo. `crc` já calculado (enquanto baixava) ou lido aqui dos dados. */
  async acrescentar(nome: string, dados: Blob[], crc?: number): Promise<void> {
    const tamanho = dados.reduce((s, b) => s + b.size, 0);
    if (crc == null) {
      crc = 0;
      for (const b of dados) crc = crc32(crc, new Uint8Array(await b.arrayBuffer()));
    }
    const bytesDoNome = new TextEncoder().encode(nome);
    const grande = tamanho >= MAX32;
    const longe = this.posicao >= MAX32;

    // Cabeçalho local. Flag 0x0800: o nome está em UTF-8 (acento e emoji intactos).
    const extraLocal = grande ? 20 : 0;
    const local = new DataView(new ArrayBuffer(30 + bytesDoNome.length + extraLocal));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, grande ? 45 : 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, this.quando.hora, true);
    local.setUint16(12, this.quando.data, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, grande ? MAX32 : tamanho, true);
    local.setUint32(22, grande ? MAX32 : tamanho, true);
    local.setUint16(26, bytesDoNome.length, true);
    local.setUint16(28, extraLocal, true);
    new Uint8Array(local.buffer).set(bytesDoNome, 30);
    if (grande) {
      const e = 30 + bytesDoNome.length;
      local.setUint16(e, 0x0001, true);
      local.setUint16(e + 2, 16, true);
      local.setBigUint64(e + 4, BigInt(tamanho), true);
      local.setBigUint64(e + 12, BigInt(tamanho), true);
    }

    // Entrada do diretório central. No ZIP64, as três marcas ficam em 0xFFFFFFFF e
    // os valores vão no campo extra, na ordem da especificação.
    const z64 = grande || longe;
    const extraCentral = z64 ? 28 : 0;
    const c = new DataView(new ArrayBuffer(46 + bytesDoNome.length + extraCentral));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, z64 ? 45 : 20, true);
    c.setUint16(6, z64 ? 45 : 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, this.quando.hora, true);
    c.setUint16(14, this.quando.data, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, z64 ? MAX32 : tamanho, true);
    c.setUint32(24, z64 ? MAX32 : tamanho, true);
    c.setUint16(28, bytesDoNome.length, true);
    c.setUint16(30, extraCentral, true);
    c.setUint32(42, z64 ? MAX32 : this.posicao, true);
    new Uint8Array(c.buffer).set(bytesDoNome, 46);
    if (z64) {
      const e = 46 + bytesDoNome.length;
      c.setUint16(e, 0x0001, true);
      c.setUint16(e + 2, 24, true);
      c.setBigUint64(e + 4, BigInt(tamanho), true);
      c.setBigUint64(e + 12, BigInt(tamanho), true);
      c.setBigUint64(e + 20, BigInt(this.posicao), true);
    }

    this.partes.push(local.buffer, ...dados);
    this.central.push(new Uint8Array(c.buffer));
    this.posicao += local.byteLength + tamanho;
  }

  get quantos(): number {
    return this.central.length;
  }

  get tamanho(): number {
    return this.posicao;
  }

  /** O .zip pronto. */
  fechar(): Blob {
    const inicioCentral = this.posicao;
    const tamCentral = this.central.reduce((s, x) => s + x.length, 0);
    const n = this.central.length;
    const fim: ArrayBuffer[] = [];
    const z64 = inicioCentral >= MAX32 || tamCentral >= MAX32 || n >= 0xffff;
    if (z64) {
      const r = new DataView(new ArrayBuffer(56));
      r.setUint32(0, 0x06064b50, true);
      r.setBigUint64(4, 44n, true);
      r.setUint16(12, 45, true);
      r.setUint16(14, 45, true);
      r.setBigUint64(24, BigInt(n), true);
      r.setBigUint64(32, BigInt(n), true);
      r.setBigUint64(40, BigInt(tamCentral), true);
      r.setBigUint64(48, BigInt(inicioCentral), true);
      const l = new DataView(new ArrayBuffer(20));
      l.setUint32(0, 0x07064b50, true);
      l.setBigUint64(8, BigInt(inicioCentral + tamCentral), true);
      l.setUint32(16, 1, true);
      fim.push(r.buffer, l.buffer);
    }
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, z64 ? 0xffff : n, true);
    e.setUint16(10, z64 ? 0xffff : n, true);
    e.setUint32(12, z64 ? MAX32 : tamCentral, true);
    e.setUint32(16, z64 ? MAX32 : inicioCentral, true);
    fim.push(e.buffer);
    return new Blob([...this.partes, ...this.central, ...fim], { type: 'application/zip' });
  }
}
