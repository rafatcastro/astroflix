import { salvarPrefAvisando, getPref, usePrefViva } from './prefs';

// Metas de estudo em minutos de aula assistida (o mesmo tempo do painel Estudo).
// null = sem meta naquele período.
export interface Metas {
  diariaMin: number | null;
  semanalMin: number | null;
}

const CHAVE = 'metas.config';
const PADRAO: Metas = { diariaMin: null, semanalMin: null };

export const lerMetas = (): Metas => ({ ...PADRAO, ...getPref<Partial<Metas>>(CHAVE, {}) });
export const useMetas = (): Metas => ({ ...PADRAO, ...usePrefViva<Partial<Metas>>(CHAVE, {}) });
export const mudarMetas = (m: Partial<Metas>) => salvarPrefAvisando(CHAVE, { ...lerMetas(), ...m });
