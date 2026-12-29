import test from "node:test";
import assert from "node:assert/strict";

import { applyImport, buildImportManifests, buildImportPreview } from "../engine/manual-import.js";
import { createDatasetStore, createMemoryDatasetAdapter } from "../engine/dataset-store.js";
import { getMatchHistoryInputs, queryTeamMatches } from "../engine/historical-store.js";
import { computeDatasetChecksum } from "../engine/ingestion-manifest.js";
import { evaluateModelValidationStatus } from "../engine/model-validation.js";
import { runWalkForwardBacktest } from "../engine/backtest.js";
import { buildLeagueDataset, makeRealMatch } from "./helpers/dataset.js";

const NOW = "2026-12-29T10:00:00.000Z";

async function importInto(store, records) {
  const preview = await buildImportPreview({ content: JSON.stringify(records), importedAt: NOW, existingRecords: store.getAll() });
  assert.equal(preview.ok, true, preview.blockers.join(" "));
  const result = applyImport(preview, store.getAll());
  await store.replaceAll(result.records);
  return { preview, result };
}

test("los registros importados se guardan y sobreviven a una recarga", async () => {
  const adapter = createMemoryDatasetAdapter([]);
  const store = createDatasetStore({ adapter });
  await store.ready;

  const records = buildLeagueDataset({ rounds: 6, dataSource: "REAL" }).records;
  const { preview } = await importInto(store, records);

  assert.equal(store.getAll().length, records.length);
  assert.equal(preview.summary.sources.real, records.length);

  const reloaded = createDatasetStore({ adapter });
  await reloaded.ready;
  assert.equal(reloaded.getAll().length, records.length);
});

test("el almacén alimenta historical-store sin fuga temporal", async () => {
  const store = createDatasetStore({ adapter: createMemoryDatasetAdapter([]) });
  await store.ready;

  const match = makeRealMatch({ id: 1, date: "2024-06-01T18:00:00.000Z", homeTeamId: 10, awayTeamId: 20, homeGoals: 2, awayGoals: 1 });
  await importInto(store, [match]);

  const sameDay = queryTeamMatches(store.getAll(), { teamId: 10, beforeDate: "2024-06-01T12:00:00.000Z" });
  assert.equal(sameDay.length, 0, "el mismo día queda excluido");

  const nextDay = queryTeamMatches(store.getAll(), { teamId: 10, beforeDate: "2024-06-02T00:00:00.000Z" });
  assert.equal(nextDay.length, 1);
  assert.equal(nextDay[0].goalsFor, 2);
  assert.equal(nextDay[0].provenance.type, "MANUAL_IMPORT");
});

test("los históricos importados se pueden usar en backtesting", async () => {
  const store = createDatasetStore({ adapter: createMemoryDatasetAdapter([]) });
  await store.ready;

  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  await importInto(store, records);

  const backtest = runWalkForwardBacktest(store.getAll());
  assert.equal(backtest.dataBreakdown.real, records.length);
  assert.ok(backtest.dixonColes.evaluated > 0);
  assert.ok(Number.isFinite(backtest.dixonColes.brier1X2));

  const status = evaluateModelValidationStatus({
    dataOrigin: "REAL",
    realMatches: records.length,
    evaluated: backtest.dixonColes.evaluated,
    leaguesCovered: 1,
    brier1X2: backtest.dixonColes.brier1X2,
    logLoss1X2: backtest.dixonColes.logLoss1X2,
    provenanceVerified: false
  });

  assert.equal(status.isModelValidated, false);
  assert.ok(status.reasons.some((reason) => /Procedencia no verificada/.test(reason)));
  assert.ok(status.reasons.some((reason) => /300/.test(reason)));
});

test("los datos sintéticos importados nunca permiten declarar el modelo validado", async () => {
  const store = createDatasetStore({ adapter: createMemoryDatasetAdapter([]) });
  await store.ready;

  const synthetic = buildLeagueDataset({ rounds: 20 }).records;
  await importInto(store, synthetic);

  const inputs = getMatchHistoryInputs(store.getAll(), {
    homeTeamId: 1,
    awayTeamId: 2,
    referenceDate: "2024-08-01T00:00:00.000Z"
  });
  assert.equal(inputs.homeMatches.length, 0, "por defecto se excluye lo sintético");
  assert.equal(inputs.dataOrigin, "UNAVAILABLE");

  const withSynthetic = getMatchHistoryInputs(store.getAll(), {
    homeTeamId: 1,
    awayTeamId: 2,
    referenceDate: "2024-08-01T00:00:00.000Z",
    includeSynthetic: true
  });
  assert.equal(withSynthetic.dataOrigin, "SYNTHETIC_TEST_FIXTURE");

  const status = evaluateModelValidationStatus({
    dataOrigin: withSynthetic.dataOrigin,
    realMatches: 0,
    evaluated: 120,
    leaguesCovered: 1,
    brier1X2: 0.5,
    logLoss1X2: 0.9
  });
  assert.equal(status.isModelValidated, false);
  assert.ok(status.reasons.some((reason) => /Origen de datos no es REAL/.test(reason)));
});

test("los manifiestos de importación coinciden con el checksum del dataset", async () => {
  const store = createDatasetStore({ adapter: createMemoryDatasetAdapter([]) });
  await store.ready;

  const { records } = buildLeagueDataset({ rounds: 4, dataSource: "REAL" });
  const { preview } = await importInto(store, records);

  assert.equal(preview.checksum, await computeDatasetChecksum(records));

  const manifests = await buildImportManifests(store.getAll(), { now: NOW });
  assert.equal(manifests.length, 1);
  assert.equal(manifests[0].leagueId, 39);
  assert.equal(manifests[0].season, 2024);
  assert.equal(manifests[0].fixtures, records.length);
  assert.equal(manifests[0].checksum, preview.checksum);
});

test("reimportar el mismo archivo no altera el almacén", async () => {
  const store = createDatasetStore({ adapter: createMemoryDatasetAdapter([]) });
  await store.ready;

  const records = buildLeagueDataset({ rounds: 4, dataSource: "REAL" }).records;
  await importInto(store, records);
  const before = JSON.stringify(store.getAll());

  const second = await buildImportPreview({ content: JSON.stringify(records), importedAt: NOW, existingRecords: store.getAll() });
  assert.equal(second.noop, true);

  await store.replaceAll(applyImport(second, store.getAll()).records);
  assert.equal(JSON.stringify(store.getAll()), before);
});
