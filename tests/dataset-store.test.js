import test from "node:test";
import assert from "node:assert/strict";

import {
  DATASET_STORAGE_KEY,
  createBrowserDatasetStore,
  createDatasetStore,
  createIndexedDbDatasetAdapter,
  createLocalStorageDatasetAdapter,
  createMemoryDatasetAdapter
} from "../engine/dataset-store.js";
import { makeRealMatch } from "./helpers/dataset.js";

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    }
  };
}

const record = (id, day = "01") =>
  makeRealMatch({ id, date: `2024-09-${day}T18:00:00.000Z`, homeTeamId: 10, awayTeamId: 20, homeGoals: 1, awayGoals: 0 });

test("el almacén en memoria carga, inserta y borra", async () => {
  const store = createDatasetStore({ adapter: createMemoryDatasetAdapter([record(1)]) });
  await store.ready;

  assert.equal(store.getAll().length, 1);
  assert.equal(store.status().source, "memory");

  const merged = await store.upsert([record(2, "02")]);
  assert.equal(merged.added, 1);
  assert.equal(store.getAll().length, 2);

  const again = await store.upsert([record(2, "02")]);
  assert.equal(again.added, 0);
  assert.equal(again.unchanged, 1);

  await store.clear();
  assert.equal(store.getAll().length, 0);
});

test("el adaptador de localStorage persiste y tolera JSON corrupto", async () => {
  const storage = fakeStorage();
  const adapter = createLocalStorageDatasetAdapter(storage);

  await adapter.save([record(1)]);
  assert.deepEqual(await adapter.load(), [record(1)]);

  storage.setItem(DATASET_STORAGE_KEY, "{ roto");
  assert.deepEqual(await adapter.load(), []);

  await adapter.remove();
  assert.equal(storage.getItem(DATASET_STORAGE_KEY), null);
});

test("sin IndexedDB el navegador usa localStorage", async () => {
  const storage = fakeStorage();
  const store = createBrowserDatasetStore({ storage, indexedDb: null });
  await store.ready;

  assert.equal(store.status().source, "localstorage");
  await store.upsert([record(1)]);
  assert.ok(storage.getItem(DATASET_STORAGE_KEY).includes("fixtureId"));
});

test("la primera carga migra la clave antigua a IndexedDB", async () => {
  const legacy = [record(1)];
  const legacyAdapter = createLocalStorageDatasetAdapter(fakeStorage({ [DATASET_STORAGE_KEY]: JSON.stringify(legacy) }));
  const target = createMemoryDatasetAdapter([]);

  const store = createDatasetStore({ adapter: target, legacyAdapter });
  await store.ready;

  assert.equal(store.getAll().length, 1);
  assert.equal(store.status().source, "memory+migrated");
  assert.deepEqual(await target.load(), legacy);
});

test("IndexedDB sin fábrica falla con un mensaje claro", () => {
  assert.throws(() => createIndexedDbDatasetAdapter({ factory: null }), /IndexedDB/);
});

test("un fallo de escritura se registra y se propaga", async () => {
  const failing = {
    kind: "failing",
    async load() {
      return [];
    },
    async save() {
      throw new Error("disco lleno");
    },
    async remove() {}
  };
  const store = createDatasetStore({ adapter: failing });
  await store.ready;

  await assert.rejects(() => store.upsert([record(1)]), /disco lleno/);
  assert.equal(store.status().error, "disco lleno");
});

test("si IndexedDB falla al abrir se leen los históricos guardados en localStorage", async () => {
  // Navegador con IndexedDB bloqueado (modo privado, cuota, permisos) pero con
  // históricos ya guardados en localStorage: antes se perdían y la interfaz
  // decía «no hay históricos guardados».
  const storage = fakeStorage({ [DATASET_STORAGE_KEY]: JSON.stringify([record(1)]) });
  const brokenIndexedDb = {
    open() {
      const request = {};
      setTimeout(() => request.onerror?.(), 0);
      return request;
    }
  };
  const store = createBrowserDatasetStore({ storage, indexedDb: brokenIndexedDb });
  const loaded = await store.ready;

  assert.equal(loaded.length, 1);
  assert.equal(store.status().error, null);
  assert.match(store.status().source, /fallback:localstorage/);
  assert.match(store.status().warning, /almacenamiento alternativo/);
});

test("si IndexedDB falla al guardar el dataset se guarda en el respaldo", async () => {
  const storage = fakeStorage();
  const brokenIndexedDb = {
    open() {
      const request = {};
      setTimeout(() => request.onerror?.(), 0);
      return request;
    }
  };
  const store = createBrowserDatasetStore({ storage, indexedDb: brokenIndexedDb });
  await store.ready;

  await store.replaceAll([record(1)]);
  assert.equal(store.getAll().length, 1);
  assert.equal(store.status().error, null);
  assert.match(store.status().warning, /se guardó en el almacenamiento alternativo/);
  assert.ok(storage.getItem(DATASET_STORAGE_KEY).includes("fixtureId"));
});

test("sin IndexedDB ni respaldo el error de carga se declara en el estado", async () => {
  const failing = {
    kind: "failing",
    async load() {
      throw new Error("sin permiso");
    },
    async save() {},
    async remove() {}
  };
  const store = createDatasetStore({ adapter: failing });
  const loaded = await store.ready;

  assert.deepEqual(loaded, []);
  assert.equal(store.status().error, "sin permiso");
});

test("borrar avisa cuando el respaldo conserva los históricos", async () => {
  const primary = createMemoryDatasetAdapter([record(1)]);
  primary.remove = async () => {
    throw new Error("bloqueado");
  };
  const fallback = createMemoryDatasetAdapter([record(1)]);
  const store = createDatasetStore({ adapter: primary, fallbackAdapter: fallback });
  await store.ready;

  const cleared = await store.clear();

  assert.deepEqual(cleared, [], "la caché en memoria sí se vacía");
  assert.equal((await fallback.load()).length, 0, "el respaldo se borra igualmente");
  assert.match(store.status().warning, /puede reaparecer al recargar/);
});

test("borrar falla si ningún almacén se puede vaciar", async () => {
  const broken = (kind) => ({
    kind,
    async load() {
      return [];
    },
    async save() {},
    async remove() {
      throw new Error(`${kind} bloqueado`);
    }
  });
  const store = createDatasetStore({ adapter: broken("idb"), fallbackAdapter: broken("localstorage") });
  await store.ready;

  await assert.rejects(() => store.clear(), /bloqueado/);
  assert.equal(store.status().error, "idb bloqueado");
});
