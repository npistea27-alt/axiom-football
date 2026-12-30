import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildInventory,
  dedupeByFixtureId,
  findDuplicates,
  historyBeforeDay,
  kickoffPrecision,
  loadDataset,
  partitionByProvenance,
  recordsChecksum,
  sortChronologically
} from "../backtest/lib/dataset.js";
import { makeLeagueSchedule } from "./helpers/backtest-fixtures.js";

function writePackage(dir, name, records) {
  const payload = {
    packageVersion: 1,
    generatedAt: "2026-01-01T00:00:00.000Z",
    competition: { code: "T1", leagueId: 39, name: "Test", season: 2024 },
    source: { provider: "fixture" },
    checksums: {},
    coverage: {},
    problems: [],
    records
  };
  fs.writeFileSync(path.join(dir, name), `${JSON.stringify(payload)}\n`, "utf8");
}

test("carga paquetes, calcula checksums e inventario verificable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axiom-bt-"));
  const records = makeLeagueSchedule({ teams: 4, rounds: 3 });
  writePackage(dir, "E0-2425.json", records);

  const dataset = loadDataset(dir);
  assert.equal(dataset.records.length, 6);
  assert.equal(dataset.packages.length, 1);
  assert.match(dataset.packages[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(dataset.problems.length, 0);

  const again = loadDataset(dir);
  assert.equal(again.checksum, dataset.checksum, "el checksum debe ser reproducible");

  const inventory = buildInventory(dataset);
  assert.equal(inventory.records, 6);
  assert.equal(inventory.teams, 4);
  assert.equal(inventory.leagues.length, 1);
  assert.equal(inventory.coverage.stats.corners, 6);
  assert.equal(inventory.coverage.players, 0);
  assert.equal(inventory.coverage.halvesStats, 0);
  assert.equal(inventory.quality.duplicates, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("el checksum cambia si cambia un resultado", () => {
  const records = makeLeagueSchedule({ teams: 4, rounds: 2 });
  const modified = records.map((record, index) => (index === 0 ? { ...record, homeGoals: 9 } : record));
  assert.notEqual(recordsChecksum(records), recordsChecksum(modified));
  assert.equal(recordsChecksum(records), recordsChecksum(records.map((record) => ({ ...record }))));
});

test("detecta y resuelve duplicados por fixtureId", () => {
  const records = makeLeagueSchedule({ teams: 4, rounds: 2 });
  const duplicated = [...records, { ...records[0] }];
  const found = findDuplicates(duplicated);
  assert.equal(found.count, 1);
  assert.deepEqual(found.ids, [String(records[0].fixtureId)]);

  const { records: unique, conflicts } = dedupeByFixtureId(duplicated);
  assert.equal(unique.length, records.length);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].sameScore, true);

  const conflicting = [...records, { ...records[0], homeGoals: 7 }];
  const { conflicts: differences } = dedupeByFixtureId(conflicting);
  assert.equal(differences[0].sameScore, false);
});

test("separa datos reales, sintéticos y sin etiqueta", () => {
  const records = makeLeagueSchedule({ teams: 4, rounds: 1 });
  const mixed = [
    ...records,
    { ...records[0], fixtureId: 999, dataSource: "SYNTHETIC_TEST_FIXTURE" },
    { ...records[0], fixtureId: 1000, dataSource: undefined }
  ];
  const split = partitionByProvenance(mixed);
  assert.equal(split.real.length, records.length);
  assert.equal(split.synthetic.length, 1);
  assert.equal(split.unlabelled.length, 1);
});

test("la historia excluye el día completo del partido", () => {
  const records = [
    { fixtureId: 1, date: "2024-03-01T12:00:00.000Z" },
    { fixtureId: 2, date: "2024-03-01T20:00:00.000Z" },
    { fixtureId: 3, date: "2024-02-29T12:00:00.000Z" }
  ];
  const history = historyBeforeDay(records, "2024-03-01");
  assert.deepEqual(history.map((record) => record.fixtureId), [3]);
});

test("la precisión temporal no se inventa", () => {
  assert.equal(kickoffPrecision({ date: "2024-03-01T12:00:00.000Z" }), "date");
  assert.equal(kickoffPrecision({ date: "2024-03-01T19:30:00.000Z" }), "unknown");
  assert.equal(kickoffPrecision({ date: "2024-03-01T19:30:00.000Z", kickoffPrecision: "time" }), "time");
  assert.equal(kickoffPrecision({ date: "2024-03-01T12:00:00.000Z", kickoffPrecision: "date" }), "date");
});

test("el orden es determinista y no asume orden intra-día", () => {
  const records = [
    { fixtureId: 9, date: "2024-03-02T12:00:00.000Z" },
    { fixtureId: 2, date: "2024-03-01T12:00:00.000Z" },
    { fixtureId: 5, date: "2024-03-01T12:00:00.000Z" }
  ];
  const sorted = sortChronologically(records).map((record) => record.fixtureId);
  assert.deepEqual(sorted, [2, 5, 9]);
  assert.deepEqual(sortChronologically([...records].reverse()).map((record) => record.fixtureId), [2, 5, 9]);
});

test("un registro incompleto se reporta como problema de esquema", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axiom-bt-bad-"));
  const broken = { fixtureId: 1, leagueId: 39, season: 2024, date: "2024-03-01T12:00:00.000Z", homeTeamId: 1, awayTeamId: 2 };
  writePackage(dir, "rotos.json", [broken]);
  const dataset = loadDataset(dir);
  assert.ok(dataset.problems.length >= 2, "faltan goles y no hay marcador válido");
  fs.rmSync(dir, { recursive: true, force: true });
});
