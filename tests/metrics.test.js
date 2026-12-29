import test from "node:test";
import assert from "node:assert/strict";

import {
  brierDecomposition,
  brierScore,
  calibrationBins,
  describeValidationState,
  expectedCalibrationError,
  logLossForOutcome,
  rankedProbabilityScore,
  summarizeProbabilisticMetrics
} from "../engine/metrics.js";

const close = (actual, expected, tolerance = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
};

test("Brier multicategoría coincide con el cálculo manual", () => {
  close(brierScore([1 / 3, 1 / 3, 1 / 3], 0), 6 / 9);
  close(brierScore([0.5, 0.25, 0.25], 1), 0.875);
  close(brierScore([1, 0, 0], 0), 0);
});

test("RPS penaliza menos que el Brier un error cercano", () => {
  close(rankedProbabilityScore([1 / 3, 1 / 3, 1 / 3], 0), 5 / 18);
  close(rankedProbabilityScore([0.5, 0.25, 0.25], 1), 0.15625);
  close(rankedProbabilityScore([1, 0, 0], 0), 0);

  const nearMiss = rankedProbabilityScore([0.05, 0.15, 0.8], 1);
  const farMiss = rankedProbabilityScore([0.05, 0.15, 0.8], 0);
  assert.ok(nearMiss < farMiss, "un resultado adyacente debe puntuar mejor");
});

test("log-loss se acota para no devolver infinito", () => {
  close(logLossForOutcome(1 / 3), Math.log(3));
  assert.ok(Number.isFinite(logLossForOutcome(0)));
  assert.ok(Number.isFinite(logLossForOutcome(1)));
});

test("los bins de calibración agrupan y miden la brecha", () => {
  const pairs = Array.from({ length: 10 }, () => ({ p: 0.9, y: 1 }));
  const bins = calibrationBins(pairs, 10);
  const filled = bins.filter((b) => b.count > 0);
  assert.equal(filled.length, 1);
  assert.equal(filled[0].count, 10);
  close(filled[0].avgPredicted, 0.9);
  close(filled[0].observedRate, 1);
  close(expectedCalibrationError(bins), 0.1);
});

test("la descomposición de Murphy respeta la identidad", () => {
  const pairs = [
    { p: 0.8, y: 1 },
    { p: 0.7, y: 0 },
    { p: 0.6, y: 1 },
    { p: 0.3, y: 0 },
    { p: 0.9, y: 1 },
    { p: 0.2, y: 0 }
  ];
  const result = brierDecomposition(pairs);
  close(result.identityGap, 0, 1e-12);
  assert.ok(result.reliability >= 0);
  assert.ok(result.resolution >= 0);
  assert.ok(result.uncertainty > 0);
});

test("rechaza distribuciones y resultados inválidos", () => {
  assert.throws(() => brierScore([1], 0), /dos probabilidades/);
  assert.throws(() => brierScore([0, 0, 0], 0), /no suma/);
  assert.throws(() => brierScore([0.5, 0.5], 2), /Resultado inválido/);
});

test("resumen de predicciones 1X2 agrega Brier, RPS, log-loss y ECE", () => {
  const summary = summarizeProbabilisticMetrics([
    { probabilities: [0.5, 0.25, 0.25], outcome: 0 },
    { probabilities: [0.2, 0.3, 0.5], outcome: 2 }
  ]);

  assert.equal(summary.count, 2);
  close(summary.brier, (0.375 + 0.38) / 2);
  close(summary.rps, (0.15625 + 0.145) / 2);
  close(summary.logLoss, (Math.log(2) + Math.log(2)) / 2);
  assert.ok(summary.ece >= 0);
  assert.equal(summary.bins.length, 10);
});

test("sin muestras el resumen es explícito, no cero", () => {
  const summary = summarizeProbabilisticMetrics([]);
  assert.equal(summary.count, 0);
  assert.equal(summary.brier, null);
  assert.equal(summary.rps, null);
});

test("el estado de validación nunca se declara validado con datos sintéticos", () => {
  assert.equal(describeValidationState({ evaluated: 500, dataOrigin: "SYNTHETIC" }).state, "NO_VALIDADO");
  assert.equal(describeValidationState({ evaluated: 10, dataOrigin: "REAL" }).state, "NO_VALIDADO");
  assert.equal(describeValidationState({ evaluated: 200, dataOrigin: "REAL" }).state, "PENDIENTE_REVISIÓN");
});
