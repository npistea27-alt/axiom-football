import test from "node:test";
import assert from "node:assert/strict";

import { evaluateMarkets, filterByScope } from "../engine/market-catalog.js";
import { buildMatchReport } from "../engine/match-report.js";
import { reportScopeLabel, reportToMarkdown } from "../engine/report-export.js";

const REFERENCE = "2026-06-01T00:00:00.000Z";

/** Dataset con la misma pareja en dos competiciones y con estadísticas opuestas. */
function twoCompetitions() {
  const records = [];
  for (let index = 0; index < 10; index += 1) {
    records.push({
      fixtureId: 1000 + index,
      leagueId: 39,
      season: 2025,
      date: `2026-01-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
      status: "FT",
      dataSource: "REAL",
      fetchedAt: "2026-03-01T00:00:00.000Z",
      homeTeamId: 1,
      awayTeamId: 2,
      homeGoals: 2,
      awayGoals: 1,
      stats: {
        home: { corners: 10, yellowCards: 2, redCards: 0, shotsTotal: 14, shotsOnTarget: 6, fouls: 10, offsides: 2 },
        away: { corners: 9, yellowCards: 1, redCards: 0, shotsTotal: 12, shotsOnTarget: 5, fouls: 11, offsides: 1 }
      }
    });
    records.push({
      fixtureId: 2000 + index,
      leagueId: 140,
      season: 2025,
      date: `2026-02-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
      status: "FT",
      dataSource: "REAL",
      fetchedAt: "2026-03-01T00:00:00.000Z",
      homeTeamId: 1,
      awayTeamId: 2,
      homeGoals: 0,
      awayGoals: 0,
      stats: {
        home: { corners: 2, yellowCards: 4, redCards: 1, shotsTotal: 5, shotsOnTarget: 1, fouls: 20, offsides: 5 },
        away: { corners: 1, yellowCards: 3, redCards: 0, shotsTotal: 4, shotsOnTarget: 1, fouls: 19, offsides: 4 }
      }
    });
  }
  return records;
}

function marketOf(evaluation, familyId, marketId) {
  const family = evaluation.families.find((entry) => entry.id === familyId);
  return family.markets.find((market) => market.id === marketId);
}

test("el filtro de competición llega a todas las familias, no solo a los goles", () => {
  const dataset = twoCompetitions();
  const all = evaluateMarkets({ dataset, homeTeamId: 1, awayTeamId: 2, referenceDate: REFERENCE });
  const premier = evaluateMarkets({ dataset, homeTeamId: 1, awayTeamId: 2, leagueId: 39, referenceDate: REFERENCE });

  const families = [
    ["CORNERS", "corners_total_8.5"],
    ["CARDS", "cards_total_3.5"],
    ["SHOTS", "shots_on_target_8.5"],
    ["RESULT", "result_1x2"]
  ];

  for (const [familyId, marketId] of families) {
    const pooled = marketOf(all, familyId, marketId);
    const filtered = marketOf(premier, familyId, marketId);
    assert.ok(filtered.available, `${familyId} sigue disponible con el filtro`);
    const pooledOver = pooled.probabilities[0].probability;
    const filteredOver = filtered.probabilities[0].probability;
    assert.notEqual(
      pooledOver,
      filteredOver,
      `${familyId}/${marketId} debe cambiar al filtrar: si no cambia, el filtro no se aplicó`
    );
  }

  assert.equal(premier.scope.applied, true);
  assert.equal(premier.scope.removed, 10);
  assert.deepEqual(premier.scope.kept.leagues, [39]);
  assert.deepEqual(premier.scope.available.leagues, [39, 140]);
});

test("la muestra filtrada no incluye la otra competición", () => {
  const dataset = twoCompetitions();
  const premier = evaluateMarkets({ dataset, homeTeamId: 1, awayTeamId: 2, leagueId: 39, referenceDate: REFERENCE });
  const corners = marketOf(premier, "CORNERS", "corners_total_8.5");
  assert.equal(corners.sample.matches, 10, "solo los 10 partidos de la liga 39");
  const cards = marketOf(premier, "CARDS", "cards_total_3.5");
  assert.equal(cards.sample.matches, 10);
  const shots = marketOf(premier, "SHOTS", "shots_on_target_8.5");
  assert.equal(shots.sample.matches, 10);
});

test("el filtro de temporada no mezcla campañas", () => {
  const dataset = twoCompetitions().map((record, index) => ({
    ...record,
    season: index % 4 < 2 ? 2025 : 2024
  }));
  const filtered = evaluateMarkets({ dataset, homeTeamId: 1, awayTeamId: 2, season: 2024, referenceDate: REFERENCE });
  assert.deepEqual(filtered.scope.kept.seasons, [2024]);
  assert.ok(filtered.scope.removed > 0);
  for (const family of filtered.families) {
    for (const market of family.markets) {
      if (!market.available) continue;
      assert.ok(market.sample, `${market.id} declara su muestra`);
    }
  }
});

test("sin datos para el filtro el motor se abstiene en vez de inventar", () => {
  const dataset = twoCompetitions();
  const empty = evaluateMarkets({ dataset, homeTeamId: 1, awayTeamId: 2, leagueId: 999, referenceDate: REFERENCE });
  assert.deepEqual(empty.scope.kept.leagues, []);
  assert.equal(empty.scope.removed, dataset.length);
  assert.equal(empty.summary.available, 0);
  for (const family of empty.families) {
    for (const market of family.markets) {
      assert.equal(market.available, false);
      assert.equal(market.probabilities.length, 0);
      assert.ok(market.reason);
    }
  }
});

test("filterByScope informa lo descartado y lo disponible", () => {
  const dataset = twoCompetitions();
  const scope = filterByScope(dataset, { leagueId: 140 });
  assert.equal(scope.records.length, 10);
  assert.equal(scope.removed, 10);
  assert.deepEqual(scope.available.leagues, [39, 140]);
  assert.deepEqual(scope.kept.leagues, [140]);

  const untouched = filterByScope(dataset, {});
  assert.equal(untouched.applied, false);
  assert.equal(untouched.removed, 0);
  assert.equal(untouched.records.length, dataset.length);
});

test("el informe de una sola competición no dice «Todas las competiciones»", () => {
  const records = twoCompetitions().filter((record) => record.leagueId === 39);
  const report = buildMatchReport({ dataset: records, homeTeamId: 1, awayTeamId: 2, kickoff: REFERENCE });
  const label = reportScopeLabel(report, { leagueLabel: (id) => `Liga ${id}` });
  assert.match(label, /Liga 39/);
  assert.doesNotMatch(label, /Todas las competiciones/);
  assert.match(label, /temporada 2025/);
});

test("con varias competiciones el informe las enumera y avisa", () => {
  const report = buildMatchReport({ dataset: twoCompetitions(), homeTeamId: 1, awayTeamId: 2, kickoff: REFERENCE });
  const label = reportScopeLabel(report, { leagueLabel: (id) => `Liga ${id}` });
  assert.match(label, /2 competiciones: Liga 39 · Liga 140/);
  assert.ok(
    report.notes.some((note) => /mezcla 2 competiciones \(Liga 39, Liga 140\)/.test(note)),
    `el informe avisa de la mezcla con nombres: ${report.notes.join(" | ")}`
  );
});

test("al filtrar, el informe declara el filtro y la etiqueta coincide", () => {
  const report = buildMatchReport({
    dataset: twoCompetitions(),
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: REFERENCE,
    leagueId: 39
  });
  assert.equal(report.scope.applied, true);
  assert.equal(report.scope.removed, 10);
  assert.deepEqual(report.scope.leagues, [39]);
  assert.ok(
    report.notes.some((note) => /Filtro aplicado: competición Liga 39/.test(note)),
    `la nota nombra la competición: ${report.notes.join(" | ")}`
  );

  const label = reportScopeLabel(report, { leagueLabel: (id) => `Liga ${id}` });
  assert.match(label, /^Liga 39/);
  assert.equal(report.teams.home.competitions.length, 1, "la muestra del equipo ya no mezcla ligas");
});

test("interfaz, Markdown y registro comparten la misma etiqueta de alcance", () => {
  const report = buildMatchReport({
    dataset: twoCompetitions(),
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: REFERENCE,
    leagueId: 39
  });
  const leagueLabel = (id) => `Liga ${id}`;
  const label = reportScopeLabel(report, { leagueLabel });
  const markdown = reportToMarkdown(report, { generatedAt: "2026-12-29T10:00:00.000Z" });

  assert.match(markdown, new RegExp(`- Competición: ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.doesNotMatch(markdown, /Competición: todas/);
});

test("el manifiesto elegido respeta la temporada del filtro", () => {
  const dataset = twoCompetitions();
  const manifests = [
    { id: "39:2025", leagueId: 39, season: 2025, fixtures: 380, status: "COMPLETE", checksum: "sha256:aaa", teamIds: [1, 2] },
    { id: "39:2024", leagueId: 39, season: 2024, fixtures: 380, status: "COMPLETE", checksum: "sha256:bbb", teamIds: [1, 2] }
  ];
  const report = buildMatchReport({
    dataset,
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: REFERENCE,
    leagueId: 39,
    season: 2024,
    manifests
  });
  assert.equal(report.traceability.manifest.id, "39:2024");
  assert.equal(report.traceability.manifest.checksum, "sha256:bbb");
});
