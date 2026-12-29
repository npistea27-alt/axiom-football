import test from "node:test";
import assert from "node:assert/strict";

import { DATA_ORIGIN, IMPORT_HINTS, MODEL_STATUS, buildMatchReport } from "../engine/match-report.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

function referenceAfter(dataset, days = 1) {
  return new Date(new Date(dataset.at(-1).date).getTime() + days * 86400000).toISOString();
}

function reportFor(options = {}) {
  const dataset = options.dataset || buildStatsDataset({ matches: 80, withPlayers: true });
  return {
    dataset,
    report: buildMatchReport({
      dataset,
      homeTeamId: 1,
      awayTeamId: 5,
      referenceDate: options.referenceDate || referenceAfter(dataset),
      ...options
    })
  };
}

test("el informe siempre se declara NO VALIDADO", () => {
  const { report } = reportFor();
  assert.equal(report.status, MODEL_STATUS);
  assert.equal(report.status, "NO_VALIDADO");
});

test("separa datos reales, datos de prueba y ausencia de datos", () => {
  const real = reportFor({ dataset: buildStatsDataset({ matches: 60, dataSource: "REAL" }) }).report;
  assert.equal(real.provenance.origin, DATA_ORIGIN.REAL);
  assert.match(real.provenance.label, /reales importados/);

  const testData = reportFor({ dataset: buildStatsDataset({ matches: 60, dataSource: "SYNTHETIC_TEST_FIXTURE" }) }).report;
  assert.equal(testData.provenance.origin, DATA_ORIGIN.TEST);
  assert.match(testData.provenance.label, /prueba/);

  const mixed = reportFor({
    dataset: [
      ...buildStatsDataset({ matches: 20, dataSource: "REAL" }),
      ...buildStatsDataset({ matches: 20, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 99 })
    ]
  }).report;
  assert.equal(mixed.provenance.origin, DATA_ORIGIN.MIXED);
  assert.ok(mixed.notes.some((note) => /mezclados/.test(note)));

  const empty = buildMatchReport({ dataset: [], homeTeamId: 1, awayTeamId: 5 });
  assert.equal(empty.provenance.origin, DATA_ORIGIN.NONE);
  assert.equal(empty.evaluation, null);
  assert.deepEqual(empty.families, []);
  assert.ok(empty.notes.some((note) => /No hay partidos/.test(note)));
});

test("resume forma, goles y rendimiento local/visitante sin inventar datos", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const { report } = reportFor({ dataset });
  const home = report.teams.home;
  assert.equal(home.name, "Equipo 1");
  assert.equal(home.matches, home.wins + home.draws + home.losses);
  assert.equal(home.form.length, 5);
  assert.deepEqual(
    home.form.map((entry) => entry.outcome).every((value) => ["W", "D", "L"].includes(value)),
    true
  );
  const dates = home.form.map((entry) => new Date(entry.date).getTime());
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a), "la forma va de más reciente a más antigua");
  assert.equal(home.venueSplit.home.matches + home.venueSplit.away.matches, home.matches);
  assert.ok(home.goalsFor !== null && home.goalsAgainst !== null);
});

test("las familias sin muestra se abstienen y dicen qué importar", () => {
  const dataset = buildStatsDataset({ matches: 6, withPlayers: false });
  const { report } = reportFor({ dataset });
  const result = report.families.find((family) => family.id === "RESULT");
  const players = report.families.find((family) => family.id === "PLAYERS");
  assert.ok(result.insufficient > 0, "con 6 partidos no hay muestra para 1X2");
  assert.ok(players.insufficient > 0);

  for (const family of report.families) {
    for (const market of family.missing) {
      assert.ok(market.reason.length > 10, `${market.id} sin motivo`);
      assert.equal(market.importHint, IMPORT_HINTS[family.id]);
      assert.ok(market.importHint.length > 20);
    }
  }
  assert.equal(players.available, 0, "sin estadísticas de jugador no hay mercados de jugador");
});

test("el informe no usa partidos posteriores a la fecha de referencia", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const cutoff = dataset[39].date;
  const { report } = reportFor({ dataset, referenceDate: cutoff });
  assert.ok(new Date(report.teams.home.lastDate).getTime() <= new Date(cutoff).getTime());
  for (const entry of [...report.teams.home.form, ...report.teams.away.form]) {
    assert.ok(new Date(entry.date).getTime() <= new Date(cutoff).getTime());
  }
});

test("sin equipos seleccionados no hay evaluación y se explica", () => {
  const dataset = buildStatsDataset({ matches: 40 });
  const report = buildMatchReport({ dataset, homeTeamId: null, awayTeamId: null });
  assert.equal(report.evaluation, null);
  assert.ok(report.notes.some((note) => /Selecciona equipo local y visitante/.test(note)));
});

test("la competición filtra la evaluación pero no la forma del equipo", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const filtered = reportFor({ dataset, leagueId: 39 }).report;
  const unfiltered = reportFor({ dataset }).report;
  assert.equal(filtered.leagueId, 39);
  assert.equal(filtered.teams.home.matches, unfiltered.teams.home.matches);
  assert.ok(filtered.evaluation.families.some((family) => family.id === "RESULT"));
});

test("1X2 solo se evalúa con datos reales y el informe lo explica", () => {
  const testData = reportFor({ dataset: buildStatsDataset({ matches: 60, dataSource: "SYNTHETIC_TEST_FIXTURE" }) }).report;
  const testResult = testData.families.find((family) => family.id === "RESULT");
  assert.equal(testResult.available, 0, "los datos de prueba no alimentan el modelo de resultado");
  assert.ok(testData.notes.some((note) => /marcados como REAL/.test(note)));

  const realData = reportFor({ dataset: buildStatsDataset({ matches: 60, dataSource: "REAL" }) }).report;
  const realResult = realData.families.find((family) => family.id === "RESULT");
  assert.ok(realResult.available > 0, "con datos reales el 1X2 debe evaluarse");
  assert.ok(!realData.notes.some((note) => /marcados como REAL/.test(note)));
});

test("cada mercado publicado trae probabilidad, cuota justa y confianza", () => {
  const { report } = reportFor();
  const markets = report.families.flatMap((family) => family.markets).filter((market) => market.available);
  assert.ok(markets.length > 20);
  for (const market of markets) {
    assert.ok(market.confidence?.level, `${market.id} sin confianza`);
    for (const selection of market.probabilities) {
      assert.ok(selection.probability > 0 && selection.probability <= 1);
      assert.ok(selection.fairOdds > 1);
    }
  }
});
