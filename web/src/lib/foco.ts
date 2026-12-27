import { salvarPrefAvisando, getPref, usePrefViva } from './prefs';

// Modo foco: o menu principal vira um curso e um PDF, e o resto sai da frente.
// Fica nesta máquina (localStorage), como o pomodoro: é um jeito de estudar
// aqui, não um dado da biblioteca.
export interface ConfigFoco {
  ativo: boolean;
  cursoId: string | null;
  documentoId: string | null;
}

const CHAVE = 'foco.config';
const PADRAO: ConfigFoco = { ativo: false, cursoId: null, documentoId: null };

export const lerFoco = (): ConfigFoco => ({ ...PADRAO, ...getPref<Partial<ConfigFoco>>(CHAVE, {}) });
export const useFoco = (): ConfigFoco => ({ ...PADRAO, ...usePrefViva<Partial<ConfigFoco>>(CHAVE, {}) });
export const mudarFoco = (m: Partial<ConfigFoco>) => salvarPrefAvisando(CHAVE, { ...lerFoco(), ...m });
