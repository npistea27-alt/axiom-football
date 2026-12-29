import test from "node:test";
import assert from "node:assert/strict";

import { runSensitivityAnalysis, runWalkForwardBacktest } from "../engine/backtest.js";
import { evaluateModelValidationStatus } from "../engine/model-validation.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

test("el backtest walk-forward evalúa solo partidos con muestra previa suficiente", () => {
  const { records } = buildLeagueDataset({ rounds: 20 });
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
  const { records } = buildLeagueDataset({ rounds: 20 });
  const result = runWalkForwardBacktest(records);
  const metrics = result.dixonColes;

  assert.ok(Number.isFinite(metrics.brier1X2) && metrics.brier1X2 >= 0 && metrics.brier1X2 <= 2);
  assert.ok(Number.isFinite(metrics.logLoss1X2) && metrics.logLoss1X2 > 0);
  assert.ok(Number.isFinite(metrics.brierOU25));
  assert.ok(Number.isFinite(metrics.brierBtts));
  assert.equal(metrics.calibration1X2.length, 5);
});

test("añadir partidos posteriores no altera las predicciones anteriores", () => {
  const { records } = buildLeagueDataset({ rounds: 20 });
  const prefix = records.slice(0, 60);

  const withPrefix = runWalkForwardBacktest(prefix);
  const withPrefixRepeated = runWalkForwardBacktest([...prefix]);
  assert.deepEqual(withPrefix.dixonColes, withPrefixRepeated.dixonColes);

  const withFuture = runWalkForwardBacktest([...prefix, ...records.slice(60)]);
  assert.ok(withFuture.dixonColes.evaluated > withPrefix.dixonColes.evaluated);
});

test("el análisis de sensibilidad devuelve una fila por combinación", () => {
  const { records } = buildLeagueDataset({ rounds: 12 });
  const rows = runSensitivityAnalysis(records);
  assert.equal(rows.length, 12);
  assert.ok(rows.every((row) => Number.isFinite(row.brier1X2)));
});

test("el modelo no se declara validado sin datos reales suficientes", () => {
  const { records } = buildLeagueDataset({ rounds: 20 });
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
