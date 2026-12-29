/**
 * Un fixture sintético nunca puede entrar como REAL, ni por la puerta canónica
 * ni por la de API-Football. Y al importar datos reales sobre sintéticos, cada
 * registro conserva su procedencia: no se reetiqueta nada.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { buildImportPreview, hasSyntheticMarker } from "../engine/manual-import.js";
import { buildMatchReport } from "../engine/match-report.js";

const NOW = "2026-12-29T12:00:00.000Z";

function canonical(overrides = {}) {
  return {
    fixtureId: 9001,
    leagueId: 39,
    season: 2025,
    date: "2025-11-01T15:00:00.000Z",
    status: "FT",
    homeTeamId: 50,
    homeTeamName: "Manchester City",
    awayTeamId: 52,
    awayTeamName: "Everton",
    homeGoals: 2,
    awayGoals: 1,
    dataSource: "REAL",
    fetchedAt: NOW,
    ...overrides
  };
}

function apiFixture(id, extra = {}) {
  return {
    fixture: { id, date: "2025-11-01T15:00:00.000Z", status: { short: "FT" } },
    league: { id: 39, season: 2025 },
    teams: { home: { id: 50, name: "Manchester City" }, away: { id: 52, name: "Everton" } },
    goals: { home: 2, away: 1 },
    ...extra
  };
}

function preview(content, format = "CANONICAL") {
  return buildImportPreview({ content, format, importedAt: NOW, existingRecords: [] });
}

test("un registro con marca de prueba no se convierte en REAL aunque diga REAL", async () => {
  const result = await preview(JSON.stringify({ records: [canonical({ synthetic: true })] }));
  assert.equal(result.accepted[0].dataSource, "SYNTHETIC_TEST_FIXTURE");
  assert.equal(result.summary.sources.real, 0);
  assert.equal(result.summary.sources.synthetic, 1);
});

test("las banderas de prueba se detectan en cualquier sitio", () => {
  assert.equal(hasSyntheticMarker({ dataSource: "SYNTHETIC" }), true);
  assert.equal(hasSyntheticMarker({ source: "TEST" }), true);
  assert.equal(hasSyntheticMarker({ testFixture: true }), true);
  assert.equal(hasSyntheticMarker({ provenance: { verification: "SYNTHETIC" } }), true);
  assert.equal(hasSyntheticMarker({ dataSource: "REAL" }), false);
  assert.equal(hasSyntheticMarker(null), false);
});

test("un archivo de API-Football marcado como prueba entra como prueba", async () => {
  const payload = { synthetic: true, response: [apiFixture(1), apiFixture(2)] };
  const result = await preview(JSON.stringify(payload), "API_FOOTBALL");
  assert.equal(result.accepted.length, 2);
  for (const record of result.accepted) {
    assert.equal(record.dataSource, "SYNTHETIC_TEST_FIXTURE");
  }
  assert.equal(result.summary.sources.real, 0);
});

test("en un archivo de API-Football solo el fixture marcado es de prueba", async () => {
  const payload = { response: [apiFixture(1), apiFixture(2, { testFixture: true })] };
  const result = await preview(JSON.stringify(payload), "API_FOOTBALL");
  const byId = new Map(result.accepted.map((record) => [record.fixtureId, record]));
  assert.equal(byId.get(1).dataSource, "REAL");
  assert.equal(byId.get(2).dataSource, "SYNTHETIC_TEST_FIXTURE");
});

test("importar reales sobre sintéticos no reetiqueta ninguno", async () => {
  const synthetic = await preview(JSON.stringify({
    records: [canonical({ fixtureId: 9100, dataSource: "SYNTHETIC_TEST_FIXTURE" })]
  }));
  const second = await buildImportPreview({
    content: JSON.stringify({ records: [canonical({ fixtureId: 9101 })] }),
    format: "CANONICAL",
    importedAt: NOW,
    existingRecords: synthetic.accepted
  });

  assert.equal(second.accepted.length, 1);
  assert.equal(second.accepted[0].dataSource, "REAL");
  const all = [...synthetic.accepted, ...second.accepted];
  assert.equal(all.filter((record) => record.dataSource === "REAL").length, 1);
  assert.equal(all.filter((record) => record.dataSource === "SYNTHETIC_TEST_FIXTURE").length, 1);
});

test("con históricos de prueba el informe no publica mercados de resultado", async () => {
  const synthetic = await preview(JSON.stringify({
    records: [canonical({ fixtureId: 9200, dataSource: "SYNTHETIC_TEST_FIXTURE" })]
  }));
  const report = buildMatchReport({
    dataset: synthetic.accepted,
    homeTeamId: 50,
    awayTeamId: 52,
    leagueId: 39,
    season: 2025,
    kickoff: "2025-12-01T15:00:00.000Z"
  });
  assert.equal(report.provenance.origin, "SYNTHETIC_TEST_FIXTURE");
  const published = report.families.flatMap((family) => family.markets.filter((market) => market.available));
  assert.equal(published.length, 0, "ningún mercado se publica con datos de prueba");
});
