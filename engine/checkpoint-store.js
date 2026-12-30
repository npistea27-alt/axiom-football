/**
 * AXIOM FOOTBALL — Almacenes de checkpoints de ingesta.
 *
 * Un checkpoint guarda el avance de una temporada (pagina siguiente y registros
 * ya descargados) para poder reanudar sin repetir solicitudes. Hay tres
 * implementaciones con la misma interfaz asincrona:
 *
 *   { load(key), save(key, value), remove(key), list() }
 *
 * - memoria: pruebas y ejecuciones cortas.
 * - IndexedDB: PWA (persistencia en el navegador).
 * - archivos JSON: CLI local, siempre fuera del repositorio.
 */

const KEY_PATTERN = /[^a-z0-9._-]+/gi;

export function sanitizeKey(key) {
  const clean = String(key ?? "").trim().replace(KEY_PATTERN, "_");
  if (clean === "") throw new Error("Clave de checkpoint vacia.");
  return clean;
}

export function createMemoryCheckpointStore({ initial = {} } = {}) {
  const data = new Map(Object.entries(initial).map(([key, value]) => [sanitizeKey(key), JSON.stringify(value)]));
  return {
    kind: "memory",
    async load(key) {
      const raw = data.get(sanitizeKey(key));
      return raw === undefined ? null : JSON.parse(raw);
    },
    async save(key, value) {
      data.set(sanitizeKey(key), JSON.stringify(value));
    },
    async remove(key) {
      data.delete(sanitizeKey(key));
    },
    async list() {
      return [...data.keys()].sort();
    }
  };
}

export function createIndexedDbCheckpointStore({
  dbName = "axiom-football-ingestion",
  storeName = "checkpoints",
  factory = globalThis.indexedDB
} = {}) {
  if (!factory) {
    throw new Error("IndexedDB no esta disponible en este entorno.");
  }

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
      const store = tx.objectStore(storeName);
      const request = action(store);
      tx.oncomplete = () => resolve(request?.result ?? null);
      tx.onerror = () => reject(tx.error || new Error("Error de IndexedDB."));
      tx.onabort = () => reject(tx.error || new Error("Transaccion de IndexedDB abortada."));
    });
  };

  return {
    kind: "indexeddb",
    async load(key) {
      const value = await run("readonly", (store) => store.get(sanitizeKey(key)));
      return value ?? null;
    },
    async save(key, value) {
      await run("readwrite", (store) => store.put(value, sanitizeKey(key)));
    },
    async remove(key) {
      await run("readwrite", (store) => store.delete(sanitizeKey(key)));
    },
    async list() {
      const keys = await run("readonly", (store) => store.getAllKeys());
      return (keys || []).map(String).sort();
    }
  };
}

async function defaultFs() {
  return import("node:fs/promises");
}

export function createFileCheckpointStore({ baseDir, fs = null, prefix = "" } = {}) {
  if (!baseDir) throw new Error("baseDir es obligatorio para el almacen de archivos.");
  const fileFor = (key) => `${baseDir}/${prefix}${sanitizeKey(key)}.json`;
  let fsPromise = fs ? Promise.resolve(fs) : null;
  const getFs = () => {
    if (!fsPromise) fsPromise = defaultFs();
    return fsPromise;
  };

  return {
    kind: "file",
    async load(key) {
      const api = await getFs();
      try {
        const text = await api.readFile(fileFor(key), "utf8");
        return JSON.parse(text);
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async save(key, value) {
      const api = await getFs();
      await api.mkdir(baseDir, { recursive: true });
      await api.writeFile(fileFor(key), JSON.stringify(value, null, 2), "utf8");
    },
    async remove(key) {
      const api = await getFs();
      try {
        await api.rm(fileFor(key), { force: true });
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    },
    async list() {
      const api = await getFs();
      let names = [];
      try {
        names = await api.readdir(baseDir);
      } catch (error) {
        if (error?.code === "ENOENT") return [];
        throw error;
      }
      return names
        .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
        .map((name) => name.slice(prefix.length, -".json".length))
        .sort();
    }
  };
}
