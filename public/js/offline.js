const DB_NAME = 'motiruta_offline_db';
const STORE_NAME = 'cola_pasos';
const LS_FALLBACK_KEY = 'motiruta_cola_pasos_v1';

let modoSimuladoSinSenal = false;

export function estaSinSenal() {
  return modoSimuladoSinSenal || (typeof navigator !== 'undefined' && navigator.onLine === false);
}

export function setSimulacionSinSenal(activo) {
  modoSimuladoSinSenal = Boolean(activo);
}

export function getSimulacionSinSenal() {
  return modoSimuladoSinSenal;
}

export function generarUuid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function abrirIDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('No IDB'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'opUuid' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listarColaOffline() {
  try {
    const db = await abrirIDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      return JSON.parse(localStorage.getItem(LS_FALLBACK_KEY) || '[]');
    } catch {
      return [];
    }
  }
}

export async function encolarPasoOffline(item) {
  try {
    const db = await abrirIDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const actual = await listarColaOffline();
    actual.push(item);
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(actual));
  }
}

export async function eliminarDeColaOffline(opUuids) {
  const setIds = new Set(opUuids);
  try {
    const db = await abrirIDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of setIds) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const actual = await listarColaOffline();
    const filtrados = actual.filter((i) => !setIds.has(i.opUuid));
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(filtrados));
  }
}
