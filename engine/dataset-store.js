/**
 * AXIOM FOOTBALL — Almacén del dataset histórico de la PWA.
 *
 * Mantiene una caché en memoria (lectura síncrona para las vistas) y persiste
 * en IndexedDB cuando está disponible, con localStorage como respaldo. La
 * primera carga migra los históricos guardados con la clave antigua.
 */

import { mergeSeasonRecords } from "./ingestion-manifest.js";

export const DATASET_STORAGE_KEY = "axiom-football-historical-dataset-v1";
export const DATASET_IDB_NAME = "axiom-football";
export const DATASET_IDB_STORE = "datasets";

function normalizeList(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.records)) return value.records;
  return [];
}

export function createMemoryDatasetAdapter(initial = []) {
  let value = normalizeList(initial);
  return {
    kind: "memory",
    async load() {
      return value;
    },
    async save(records) {
      value = [...records];
    },
    async remove() {
      value = [];
    }
  };
}

export function createLocalStorageDatasetAdapter(storage, { key = DATASET_STORAGE_KEY } = {}) {
  if (!storage) throw new Error("localStorage no está disponible.");
  return {
    kind: "localstorage",
    async load() {
      try {
        return normalizeList(JSON.parse(storage.getItem(key) || "[]"));
      } catch {
        return [];
      }
    },
    async save(records) {
      storage.setItem(key, JSON.stringify(records));
    },
    async remove() {
      storage.removeItem(key);
    }
  };
}

export function createIndexedDbDatasetAdapter({
  factory = globalThis.indexedDB,
  dbName = DATASET_IDB_NAME,
  storeName = DATASET_IDB_STORE,
  key = "historical"
} = {}) {
  if (!factory) throw new Error("IndexedDB no está disponible en este entorno.");

  let dbPromise = null;
  const open = () => {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const request = factory.open(dbName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("No se pudo abrir IndexedDB."));
      });
    }
    return dbPromise;
  };

  const run = async (mode, action) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request?.result ?? null);
      tx.onerror = () => reject(tx.error || new Error("Error de IndexedDB."));
      tx.onabort = () => reject(tx.error || new Error("Transacción de IndexedDB abortada."));
    });
  };

  return {
    kind: "indexeddb",
    async load() {
      return normalizeList(await run("readonly", (store) => store.get(key)));
    },
    async save(records) {
      await run("readwrite", (store) => store.put([...records], key));
    },
    async remove() {
      await run("readwrite", (store) => store.delete(key));
    }
  };
}

/**
 * Caché síncrona + persistencia asíncrona.
 * `getAll()` funciona en cualquier momento; `ready` resuelve la carga inicial.
 */
export function createDatasetStore({ adapter, key = DATASET_STORAGE_KEY, legacyAdapter = null } = {}) {
  if (!adapter) throw new Error("El almacén del dataset requiere un adaptador.");

  const state = { records: [], error: null, source: adapter.kind || "custom" };

  const ready = (async () => {
    try {
      let records = normalizeList(await adapter.load());
      if (records.length === 0 && legacyAdapter) {
        const legacy = normalizeList(await legacyAdapter.load());
        if (legacy.length > 0) {
          records = legacy;
          await adapter.save(records);
          state.source = `${adapter.kind}+migrated`;
        }
      }
      state.records = records;
      return state.records;
    } catch (error) {
      state.error = error?.message || "No se pudo cargar el dataset.";
      return state.records;
    }
  })();

  const persist = async (records) => {
    state.records = records;
    try {
      await adapter.save(records);
      state.error = null;
    } catch (error) {
      state.error = error?.message || "No se pudo guardar el dataset.";
      throw error;
    }
    return state.records;
  };

  return {
    ready,
    getAll() {
      return state.records;
    },
    status() {
      return { count: state.records.length, source: state.source, error: state.error };
    },
    async replaceAll(records) {
      return persist(normalizeList(records));
    },
    async upsert(incoming) {
      const merged = mergeSeasonRecords(state.records, normalizeList(incoming));
      await persist(merged.records);
      return merged;
    },
    async clear() {
      state.records = [];
      try {
        await adapter.remove();
        state.error = null;
      } catch (error) {
        state.error = error?.message || "No se pudo borrar el dataset.";
        throw error;
      }
      return state.records;
    }
  };
}

/** Elige IndexedDB con respaldo en localStorage y migra la clave antigua. */
export function createBrowserDatasetStore({
  storage = globalThis.localStorage,
  indexedDb = globalThis.indexedDB,
  key = DATASET_STORAGE_KEY
} = {}) {
  const legacyAdapter = storage ? createLocalStorageDatasetAdapter(storage, { key }) : null;

  if (indexedDb) {
    try {
      const adapter = createIndexedDbDatasetAdapter({ factory: indexedDb, key: "historical" });
      return createDatasetStore({ adapter, key, legacyAdapter });
    } catch {
      // Sigue con localStorage.
    }
  }

  if (storage) {
    return createDatasetStore({ adapter: createLocalStorageDatasetAdapter(storage, { key }), key });
  }

  throw new Error("No hay almacenamiento disponible en este navegador.");
}
