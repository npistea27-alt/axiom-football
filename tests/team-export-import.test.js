import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchTeamHistory, statsCoverageOf } from "../engine/team-history-ingestion.js";
import { buildImportPreview } from "../engine/manual-import.js";
import { validateHistoricalDataset } from "../engine/validate-historical-data.js";

const NOW = "2026-12-29T12:00:00.000Z";

function apiFixture(id, index) {
  const cityHome = index % 2 === 0;
  return {
    fixture: { id, date: new Date(Date.UTC(2025, 7, 16) + index * 7 * 864e5).toISOString(), status: { short: "FT" } },
    league: { id: 39, season: 2025 },
    teams: {
      home: { id: cityHome ? 50 : 52, name: cityHome ? "Manchester City" : "Everton" },
      away: { id: cityHome ? 52 : 50, name: cityHome ? "Everton" : "Manchester City" }
    },
    goals: { home: 2, away: 1 }
  };
}

const STATS = (corners, yellow, red, shots, sot) => [
  { type: "Corner Kicks", value: corners },
  { type: "Yellow Cards", value: yellow },
  { type: "Red Cards", value: red },
  { type: "Total Shots", value: shots },
  { type: "Shots on Goal", value: sot },
  { type: "Fouls", value: 11 },
  { type: "Offsides", value: 2 }
];

/** Reproduce lo que `scripts/ingest-teams.mjs` deja en `exports/`. */
async function buildCliExport(teamCount = 10) {
  const fixtures = Array.from({ length: teamCount }, (_, index) => apiFixture(7000 + index, index));
  const byId = new Map(fixtures.map((item, index) => [
    item.fixture.id,
    [
      { team: item.teams.home, statistics: STATS(6 + (index % 3), 1, 0, 12, 5) },
      { team: item.teams.away, statistics: STATS(4, 2, index === 3 ? 1 : 0, 9, 3) }
    ]
  ]));
  const fetchFn = async (url) => {
    if (url.includes("/fixtures/statistics")) {
      const id = Number(new URL(url).searchParams.get("fixture"));
      return { ok: true, status: 200, json: async () => ({ response: byId.get(id) || [] }) };
    }
    return { ok: true, status: 200, json: async () => ({ response: fixtures }) };
  };
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    maxFixtures: teamCount,
    fetchedAt: NOW
  });
  return {
    requestsUsed: result.requestsUsed,
    content: JSON.stringify({
      app: "AXIOM FOOTBALL",
      leagueId: 39,
      season: 2025,
      teams: [50, 52],
      fetchedAt: NOW,
      records: result.records
    })
  };
}

test("la exportación del CLI entra por el importador existente con estadísticas", async () => {
  const { content, requestsUsed } = await buildCliExport(10);
  assert.equal(requestsUsed, 11, "una lista y diez partidos");

  const preview = await buildImportPreview({
    content,
    format: "CANONICAL",
    fileName: "axiom-39-2025-teams.json",
    importedAt: NOW,
    existingRecords: []
  });

  assert.equal(preview.summary.accepted, 10);
  assert.equal(preview.summary.rejected, 0);
  assert.equal(preview.summary.sources.real, 10);
  assert.match(preview.checksum, /^sha256:/);
  assert.equal(preview.blockers.length, 0);

  const coverage = statsCoverageOf(preview.accepted);
  assert.equal(coverage.corners, 10);
  assert.equal(coverage.yellowCards, 10);
  assert.equal(coverage.shotsOnTarget, 10);
  assert.equal(coverage.offsides, 10);

  const first = preview.accepted[0];
  assert.equal(first.leagueId, 39);
  assert.equal(first.season, 2025);
  assert.ok(Number.isInteger(first.fixtureId));
  assert.equal(first.dataSource, "REAL");
  assert.ok(first.fetchedAt);
});

test("volver a importar el mismo archivo no duplica partidos", async () => {
  const { content } = await buildCliExport(10);
  const first = await buildImportPreview({ content, format: "CANONICAL", importedAt: NOW, existingRecords: [] });
  const second = await buildImportPreview({
    content,
    format: "CANONICAL",
    importedAt: NOW,
    existingRecords: first.accepted
  });

  assert.equal(second.summary.accepted, 0);
  assert.equal(second.summary.duplicates, 10);
  assert.equal(second.noop, true, "el importador lo declara sin cambios, no vuelve a escribir");
});

test("los registros del CLI pasan la validación de integridad", async () => {
  const { content } = await buildCliExport(10);
  const preview = await buildImportPreview({ content, format: "CANONICAL", importedAt: NOW, existingRecords: [] });
  const validation = validateHistoricalDataset(preview.accepted);
  assert.equal(validation.integrity.ok, true, JSON.stringify(validation.integrity).slice(0, 400));
  assert.equal(validation.summary.duplicateCount, 0);
  assert.equal(validation.real.length, 10);
});

test("un archivo sin estadísticas no inventa corners ni tiros", async () => {
  const fixtures = Array.from({ length: 3 }, (_, index) => apiFixture(8000 + index, index));
  const fetchFn = async (url) => {
    if (url.includes("/fixtures/statistics")) return { ok: true, status: 200, json: async () => ({ response: [] }) };
    return { ok: true, status: 200, json: async () => ({ response: fixtures }) };
  };
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    fetchedAt: NOW
  });
  assert.deepEqual(result.missingStats.sort(), [8000, 8001, 8002]);
  assert.equal(statsCoverageOf(result.records).corners, 0);
});
