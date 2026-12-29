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
