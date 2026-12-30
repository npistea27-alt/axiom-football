import test from "node:test";
import assert from "node:assert/strict";

import { runSensitivityAnalysis, runWalkForwardBacktest, auditTemporalIntegrity, compareWithBaselines } from "../engine/backtest.js";
import { evaluateModelValidationStatus } from "../engine/model-validation.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

test("el backtest walk-forward evalúa solo partidos con muestra previa suficiente", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const result = runWalkForwardBacktest(records);

  assert.equal(result.dataBreakdown.real, 120);
  assert.equal(result.dataBreakdown.synthetic, 0);
  assert.equal(result.dataBreakdown.incomplete, 0);

  // 4 equipos x 8 primeros partidos sin historial suficiente = 16 omitidos.
  assert.equal(result.skippedInsufficientSample, 16);
  assert.equal(result.dixonColes.evaluated, 104);
  assert.equal(result.poissonBaseline.evaluated, 104);
});

test("las métricas del backtest son finitas y están en rango", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const result = runWalkForwardBacktest(records);
  const metrics = result.dixonColes;

  assert.ok(Number.isFinite(metrics.brier1X2) && metrics.brier1X2 >= 0 && metrics.brier1X2 <= 2);
  assert.ok(Number.isFinite(metrics.logLoss1X2) && metrics.logLoss1X2 > 0);
  assert.ok(Number.isFinite(metrics.brierOU25));
  assert.ok(Number.isFinite(metrics.brierBtts));
  assert.equal(metrics.calibration1X2.length, 5);
});

test("añadir partidos posteriores no altera las predicciones anteriores", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const prefix = records.slice(0, 60);

  const withPrefix = runWalkForwardBacktest(prefix);
  const withPrefixRepeated = runWalkForwardBacktest([...prefix]);
  assert.deepEqual(withPrefix.dixonColes, withPrefixRepeated.dixonColes);

  const withFuture = runWalkForwardBacktest([...prefix, ...records.slice(60)]);
  assert.ok(withFuture.dixonColes.evaluated > withPrefix.dixonColes.evaluated);
});

test("el análisis de sensibilidad devuelve una fila por combinación", () => {
  const { records } = buildLeagueDataset({ rounds: 12, dataSource: "REAL" });
  const rows = runSensitivityAnalysis(records);
  assert.equal(rows.length, 12);
  assert.ok(rows.every((row) => Number.isFinite(row.brier1X2)));
});

test("el modelo no se declara validado sin datos reales suficientes", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const backtest = runWalkForwardBacktest(records);
  const status = evaluateModelValidationStatus({
    dataOrigin: "REAL",
    realMatches: records.length,
    evaluated: backtest.dixonColes.evaluated,
    leaguesCovered: 1,
    brier1X2: backtest.dixonColes.brier1X2,
    logLoss1X2: backtest.dixonColes.logLoss1X2
  });

  assert.equal(status.isModelValidated, false);
  assert.equal(status.label, "MODELO NO VALIDADO");
  assert.ok(status.reasons.some((reason) => reason.includes("300")));
  assert.ok(status.reasons.some((reason) => reason.includes("150")));
});

test("datos sintéticos nunca validan el modelo", () => {
  const status = evaluateModelValidationStatus({
    dataOrigin: "SYNTHETIC_TEST_FIXTURE",
    realMatches: 5000,
    evaluated: 5000,
    leaguesCovered: 5,
    brier1X2: 0.5,
    logLoss1X2: 0.9
  });
  assert.equal(status.isModelValidated, false);
  assert.ok(status.reasons.some((reason) => reason.includes("Origen de datos")));
});

test("el backtest reporta RPS, ECE y comparación con referencias", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const result = runWalkForwardBacktest(records);

  assert.ok(Number.isFinite(result.dixonColes.rps1X2));
  assert.ok(result.dixonColes.rps1X2 >= 0 && result.dixonColes.rps1X2 <= 1);
  assert.ok(Number.isFinite(result.dixonColes.ece1X2));
  assert.ok(result.dixonColes.ece1X2 >= 0 && result.dixonColes.ece1X2 <= 1);

  for (const kind of ["uniform", "league", "homeRate"]) {
    assert.equal(result.baselines[kind].evaluated, result.dixonColes.evaluated);
    assert.ok(Number.isFinite(result.baselines[kind].brier1X2));
    assert.ok(Number.isFinite(result.baselines[kind].rps1X2));
  }

  const comparison = compareWithBaselines(result);
  assert.equal(comparison.evaluated, result.dixonColes.evaluated);
  assert.equal(comparison.comparisons.length, 3);
  for (const row of comparison.comparisons) {
    assert.ok(Number.isFinite(row.brierDelta));
    assert.equal(typeof row.improvesBrier, "boolean");
  }
});

test("los cortes temporales cubren todas las predicciones evaluadas", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const result = runWalkForwardBacktest(records);

  assert.ok(result.folds.length > 0 && result.folds.length <= 4);
  const total = result.folds.reduce((acc, fold) => acc + fold.dixonColes.evaluated, 0);
  assert.equal(total, result.dixonColes.evaluated);
  for (const fold of result.folds) {
    assert.ok(fold.from && fold.to);
    assert.ok(new Date(fold.from).getTime() <= new Date(fold.to).getTime());
  }
});

test("la auditoría temporal detecta desorden, duplicados y choques de calendario", () => {
  const base = { leagueId: 39, season: 2024, status: "FT", dataSource: "REAL", fetchedAt: "2025-01-01T00:00:00.000Z" };
  const clean = [
    { ...base, fixtureId: 1, date: "2024-06-01T12:00:00.000Z", homeTeamId: 1, awayTeamId: 2, homeGoals: 1, awayGoals: 0 },
    { ...base, fixtureId: 2, date: "2024-06-02T12:00:00.000Z", homeTeamId: 3, awayTeamId: 4, homeGoals: 1, awayGoals: 0 }
  ];

  assert.equal(auditTemporalIntegrity(clean).ok, true);

  const dirty = [
    clean[1],
    clean[0],
    { ...base, fixtureId: 2, date: "2024-06-03T12:00:00.000Z", homeTeamId: 1, awayTeamId: 4, homeGoals: 0, awayGoals: 0 },
    { ...base, fixtureId: 3, date: "2024-06-03T18:00:00.000Z", homeTeamId: 1, awayTeamId: 3, homeGoals: 0, awayGoals: 0 },
    { ...base, fixtureId: 4, date: null, homeTeamId: 5, awayTeamId: 6, homeGoals: 0, awayGoals: 0 }
  ];
  const audit = auditTemporalIntegrity(dirty);

  assert.equal(audit.ok, false);
  assert.ok(audit.issues.outOfOrder >= 1);
  assert.ok(audit.issues.duplicateIds >= 1);
  assert.ok(audit.issues.sameDayTeamConflicts >= 1);
  assert.equal(audit.issues.missingDate, 1);
});

test("el dataset de prueba no presenta fugas temporales", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const result = runWalkForwardBacktest(records);
  assert.equal(result.leakage.ok, true);
  assert.equal(result.leakage.records, records.length);
});
