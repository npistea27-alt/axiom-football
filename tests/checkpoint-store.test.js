import test from "node:test";
import assert from "node:assert/strict";

import {
  createFileCheckpointStore,
  createIndexedDbCheckpointStore,
  createMemoryCheckpointStore,
  sanitizeKey
} from "../engine/checkpoint-store.js";

function fakeFs() {
  const files = new Map();
  const dirs = new Set();
  return {
    files,
    dirs,
    async mkdir(dir) {
      dirs.add(dir);
    },
    async writeFile(file, text) {
      files.set(file, text);
    },
    async readFile(file) {
      if (!files.has(file)) {
        const error = new Error("ENOENT");
        error.code = "ENOENT";
        throw error;
      }
      return files.get(file);
    },
    async rm(file) {
      files.delete(file);
    },
    async readdir(dir) {
      return [...files.keys()].filter((file) => file.startsWith(`${dir}/`)).map((file) => file.slice(dir.length + 1));
    }
  };
}

test("las claves de checkpoint se sanean y no quedan vacías", () => {
  assert.equal(sanitizeKey("season 39/2024"), "season_39_2024");
  assert.equal(sanitizeKey("a:b"), "a_b");
  assert.throws(() => sanitizeKey("   "), /vacia/);
});

test("el almacén en memoria guarda, lista y borra", async () => {
  const store = createMemoryCheckpointStore();
  await store.save("season:39:2024", { nextPage: 3, totalPages: 19, rawRecords: [] });

  assert.deepEqual(await store.load("season:39:2024"), { nextPage: 3, totalPages: 19, rawRecords: [] });
  assert.deepEqual(await store.list(), ["season_39_2024"]);
  assert.equal(await store.load("inexistente"), null);

  await store.remove("season:39:2024");
  assert.deepEqual(await store.list(), []);
});

test("el almacén de archivos escribe JSON fuera del repositorio", async () => {
  const fs = fakeFs();
  const store = createFileCheckpointStore({ baseDir: "/tmp/axiom-data/checkpoints", fs });

  await store.save("39:2024", { nextPage: 2 });
  assert.ok(fs.dirs.has("/tmp/axiom-data/checkpoints"));
  assert.equal(fs.files.get("/tmp/axiom-data/checkpoints/39_2024.json"), JSON.stringify({ nextPage: 2 }, null, 2));

  assert.deepEqual(await store.load("39:2024"), { nextPage: 2 });
  assert.equal(await store.load("40:2024"), null);
  assert.deepEqual(await store.list(), ["39_2024"]);

  await store.remove("39:2024");
  assert.deepEqual(await store.list(), []);
});

test("el almacén de archivos aplica prefijo y no lista otros archivos", async () => {
  const fs = fakeFs();
  const store = createFileCheckpointStore({ baseDir: "/data", fs, prefix: "ckpt-" });

  await store.save("39:2024", { ok: true });
  fs.files.set("/data/otro.json", "{}");

  assert.deepEqual(await store.list(), ["39_2024"]);
});

test("IndexedDB falla con un mensaje claro cuando no existe", () => {
  assert.throws(() => createIndexedDbCheckpointStore({ factory: null }), /IndexedDB/);
});
