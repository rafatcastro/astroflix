import { useEffect, useState } from 'react';

export function getPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

export function setPref<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* localStorage indisponível — ignora */
  }
}

// Preferência que mais de uma tela mostra ao mesmo tempo (o modo foco nas
// Configurações e no menu principal): quem grava avisa, e todas releem.
const EVENTO = 'astroflix:pref';

export function salvarPrefAvisando<T>(key: string, value: T): void {
  setPref(key, value);
  window.dispatchEvent(new CustomEvent(EVENTO, { detail: key }));
}

export function usePrefViva<T>(key: string, fallback: T): T {
  const [valor, setValor] = useState<T>(() => getPref(key, fallback));
  useEffect(() => {
    const reler = (e: Event) => {
      if (e instanceof CustomEvent && e.detail !== key) return;
      setValor(getPref(key, fallback));
    };
    window.addEventListener(EVENTO, reler);
    window.addEventListener('storage', reler);
    return () => {
      window.removeEventListener(EVENTO, reler);
      window.removeEventListener('storage', reler);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return valor;
}
