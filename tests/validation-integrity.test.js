import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  APPROVED_PROTOCOL_RUNS,
  MODEL_STATUS,
  MODEL_STATUS_LABEL,
  evaluateModelValidationStatus,
  officialModelStatus
} from "../engine/model-validation.js";
import { runWalkForwardBacktest } from "../engine/backtest.js";
import { analyzeMatch } from "../engine/match-analysis.js";
import { VALUE_DECISIONS } from "../engine/value-engine.js";
import { renderModelQualityPanel } from "../pwa-analytics.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const perfectMetrics = {
  dataOrigin: "REAL",
  provenanceVerified: true,
  realMatches: 5000,
  evaluated: 5000,
  leaguesCovered: 5,
  brier1X2: 0.5,
  logLoss1X2: 0.9
};

test("el estado oficial es NO_VALIDADO aunque se superen todos los umbrales", () => {
  const status = evaluateModelValidationStatus(perfectMetrics);

  assert.equal(status.isModelValidated, false);
  assert.equal(status.status, MODEL_STATUS.NOT_VALIDATED);
  assert.equal(status.label, MODEL_STATUS_LABEL.NOT_VALIDATED);
  assert.equal(status.thresholdsMet, true, "los umbrales sí se superan: es solo diagnóstico");
  assert.equal(status.canRequestReview, true);
  assert.deepEqual(status.reasons, []);
});

test("ningún umbral aislado activa la validación", () => {
  const sinLogLoss = evaluateModelValidationStatus({ ...perfectMetrics, logLoss1X2: undefined });
  assert.equal(sinLogLoss.isModelValidated, false);
  assert.equal(sinLogLoss.thresholdsMet, false);

  const soloBrierBueno = evaluateModelValidationStatus({
    ...perfectMetrics,
    realMatches: 0,
    evaluated: 0,
    leaguesCovered: 0
  });
  assert.equal(soloBrierBueno.isModelValidated, false);
  assert.equal(soloBrierBueno.thresholdsMet, false);
});

test("un llamante no puede imponer la validación enviando isModelValidated", () => {
  const status = evaluateModelValidationStatus({ ...perfectMetrics, isModelValidated: true });
  assert.equal(status.isModelValidated, false);
  assert.equal(status.status, MODEL_STATUS.NOT_VALIDATED);
});

test("la validación exige una huella aprobada a mano", () => {
  assert.deepEqual([...APPROVED_PROTOCOL_RUNS], []);
  assert.equal(officialModelStatus().isModelValidated, false);
  assert.equal(officialModelStatus("cualquier-huella").isModelValidated, false);
  assert.equal(officialModelStatus("").isModelValidated, false);
  assert.equal(officialModelStatus(null).status, MODEL_STATUS.NOT_VALIDATED);
});

test("un resultado del backtest antiguo no puede cambiar el estado oficial", () => {
  const status = evaluateModelValidationStatus({ ...perfectMetrics, fromLegacyBacktest: true });

  assert.equal(status.isModelValidated, false);
  assert.equal(status.source, "LEGACY_BACKTEST");
  assert.equal(status.canRequestReview, false, "el diagnóstico interno no abre revisión");
  assert.ok(status.reasons.some((reason) => /diagnóstico/.test(reason)));
});

test("el runner del navegador se declara diagnóstico y no validante", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const backtest = runWalkForwardBacktest(records);

  assert.equal(backtest.source, "LEGACY_BACKTEST");
  assert.equal(backtest.canChangeModelStatus, false);
  assert.ok(backtest.dixonColes.evaluated > 0);
});

test("el panel de calidad ignora isModelValidated y solo sigue el estado oficial", () => {
  const conBanderaFalsa = renderModelQualityPanel({ isModelValidated: true, dataOrigin: "REAL" });
  assert.ok(!conBanderaFalsa.includes("MODELO VALIDADO"));
  assert.ok(conBanderaFalsa.includes("MODELO NO VALIDADO"));

  const oficial = renderModelQualityPanel({ modelStatus: MODEL_STATUS.VALIDATED, dataOrigin: "REAL" });
  assert.ok(oficial.includes("MODELO VALIDADO"));
});

test("una bandera del llamante no aprueba valor: manda la huella aprobada", () => {
  const history = Array.from({ length: 12 }, (_, index) => ({
    date: new Date(Date.UTC(2024, 0, index + 1)).toISOString(),
    goalsFor: 2,
    goalsAgainst: 1
  }));
  const result = analyzeMatch({
    homeMatches: history,
    awayMatches: history,
    referenceDate: "2025-01-01T00:00:00.000Z",
    odds1X2: { home: 2.4, draw: 3.4, away: 3.2 },
    isModelValidated: true
  });

  assert.notEqual(result.value.home.decision, VALUE_DECISIONS.VALUE_BET);
  assert.notEqual(result.value.draw.decision, VALUE_DECISIONS.VALUE_BET);
  assert.notEqual(result.value.away.decision, VALUE_DECISIONS.VALUE_BET);
});

test("la interfaz separa el diagnóstico interno del protocolo", () => {
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  const app = readFileSync(path.join(ROOT, "app.js"), "utf8");

  assert.ok(html.includes("no puede cambiar el estado del modelo"));
  assert.ok(html.includes("BACKTEST_VALIDATION_PROTOCOL.md"));
  assert.ok(html.includes("Calcular diagnóstico interno"));
  assert.ok(app.includes("fromLegacyBacktest: true"), "la interfaz debe marcar el cálculo como diagnóstico");
  assert.ok(app.includes("estado oficial"));
});
