import test from "node:test";
import assert from "node:assert/strict";

import {
  buildManifest,
  computeDatasetChecksum,
  manifestKey,
  mergeSeasonRecords,
  recordFingerprint,
  verifyManifest
} from "../engine/ingestion-manifest.js";
import { buildLeagueDataset, makeRealMatch } from "./helpers/dataset.js";

const records = () => buildLeagueDataset({ rounds: 3, dataSource: "REAL" }).records;

test("el checksum no depende del orden ni de los timestamps de ingesta", async () => {
  const base = records();
  const shuffled = [...base].reverse().map((record, index) => ({
    ...record,
    fetchedAt: new Date(Date.UTC(2025, 0, index + 1)).toISOString(),
    dataSource: "REAL"
  }));

  const a = await computeDatasetChecksum(base);
  const b = await computeDatasetChecksum(shuffled);

  assert.match(a, /^sha256:[0-9a-f]{64}$/);
  assert.equal(a, b);
});

test("el checksum cambia si cambia un resultado", async () => {
  const base = records();
  const changed = base.map((record, index) => (index === 0 ? { ...record, homeGoals: record.homeGoals + 1 } : record));

  assert.notEqual(await computeDatasetChecksum(base), await computeDatasetChecksum(changed));
});

test("el manifiesto resume conteos, cobertura y rango de fechas", async () => {
  const base = records();
  const manifest = await buildManifest({
    leagueId: 39,
    season: 2024,
    records: base,
    pages: 2,
    requestsUsed: 2,
    integrity: { ok: true, incompleteCount: 0, duplicateCount: 0 }
  });

  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.status, "COMPLETE");
  assert.equal(manifest.fixtures, base.length);
  assert.equal(manifest.pages, 2);
  assert.equal(manifest.requestsUsed, 2);
  assert.equal(manifest.coverage.FT, base.length);
  assert.deepEqual(manifest.sources, ["REAL"]);
  assert.equal(manifest.firstKickoff, base[0].date);
  assert.equal(manifest.lastKickoff, base[base.length - 1].date);
  assert.match(manifest.checksum, /^sha256:/);
  assert.equal(manifestKey(39, 2024), "39:2024");
});

test("un manifiesto sin registros es EMPTY y con integridad fallida es PARTIAL", async () => {
  const empty = await buildManifest({ leagueId: 39, season: 2024, records: [] });
  assert.equal(empty.status, "EMPTY");
  assert.equal(empty.fixtures, 0);

  const partial = await buildManifest({
    leagueId: 39,
    season: 2024,
    records: records(),
    integrity: { ok: false, incompleteCount: 1, duplicateCount: 0 }
  });
  assert.equal(partial.status, "PARTIAL");
  assert.equal(partial.integrity.incomplete, 1);
});

test("verifyManifest acepta el original y detecta manipulaciones", async () => {
  const base = records();
  const manifest = await buildManifest({ leagueId: 39, season: 2024, records: base });

  assert.equal((await verifyManifest(base, manifest)).ok, true);

  const tampered = base.map((record, index) => (index === 0 ? { ...record, awayGoals: record.awayGoals + 2 } : record));
  const tamperedResult = await verifyManifest(tampered, manifest);
  assert.equal(tamperedResult.ok, false);
  assert.ok(tamperedResult.issues.some((issue) => /checksum/.test(issue)));

  const otherLeague = await verifyManifest(base.map((record) => ({ ...record, leagueId: 140 })), manifest);
  assert.equal(otherLeague.ok, false);
  assert.ok(otherLeague.issues.some((issue) => /otra liga/.test(issue)));

  const shorter = await verifyManifest(base.slice(0, -1), manifest);
  assert.equal(shorter.ok, false);
  assert.ok(shorter.issues.some((issue) => /fixtures declarados/.test(issue)));

  assert.equal((await verifyManifest(base, null)).ok, false);
});

test("mergeSeasonRecords es idempotente y solo actualiza lo que cambia", () => {
  const base = records().slice(0, 6);
  const extra = makeRealMatch({
    id: 9001,
    date: "2024-06-30T18:00:00.000Z",
    homeTeamId: 1,
    awayTeamId: 2,
    homeGoals: 3,
    awayGoals: 0
  });
  const updated = { ...base[0], homeGoals: base[0].homeGoals + 1 };

  const first = mergeSeasonRecords(base, [...base, extra, updated]);
  assert.equal(first.added, 1);
  assert.equal(first.updated, 1);
  assert.equal(first.unchanged, base.length);
  assert.equal(first.records.length, base.length + 1);

  const second = mergeSeasonRecords(first.records, first.records);
  assert.equal(second.added, 0);
  assert.equal(second.updated, 0);
  assert.equal(second.unchanged, first.records.length);
  assert.deepEqual(second.records.map(recordFingerprint), first.records.map(recordFingerprint));
});

test("el manifiesto exige liga y temporada validas", async () => {
  await assert.rejects(() => buildManifest({ leagueId: null, season: 2024, records: [] }), /leagueId/);
  await assert.rejects(() => buildManifest({ leagueId: 39, season: "x", records: [] }), /season/);
});
