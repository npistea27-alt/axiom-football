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
import * as matchReport from "../engine/match-report.js";
import * as familyValidation from "../engine/family-validation.js";
import * as metrics from "../engine/metrics.js";
import * as marketCatalog from "../engine/market-catalog.js";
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

test("el panel de calidad no muestra MODELO VALIDADO por ninguna bandera del llamante", () => {
  const intentos = [
    { isModelValidated: true },
    { modelStatus: MODEL_STATUS.VALIDATED },
    { modelStatus: MODEL_STATUS.VALIDATED, isModelValidated: true },
    { status: MODEL_STATUS.VALIDATED, label: MODEL_STATUS_LABEL.VALIDATED },
    { protocolRunChecksum: "huella-no-aprobada" },
    { protocolRunChecksum: "" },
    {}
  ];
  for (const metrics of intentos) {
    const html = renderModelQualityPanel({ ...metrics, dataOrigin: "REAL" });
    assert.ok(!html.includes("MODELO VALIDADO"), `el panel mostró validación con ${JSON.stringify(metrics)}`);
    assert.ok(html.includes("MODELO NO VALIDADO"));
  }
});

test("la etiqueta del panel es la del estado oficial, no la del llamante", () => {
  // El panel es una vista pura del estado oficial: con la lista de ejecuciones
  // aprobadas vacía, la etiqueta siempre coincide con officialModelStatus().
  for (const checksum of [null, undefined, "", "otra-huella"]) {
    const html = renderModelQualityPanel({ protocolRunChecksum: checksum, dataOrigin: "REAL" });
    const official = officialModelStatus(checksum ?? null);
    assert.ok(html.includes(official.label), `la etiqueta debe ser ${official.label}`);
  }
  assert.equal(officialModelStatus(null).label, MODEL_STATUS_LABEL.NOT_VALIDATED);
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

test("ninguna ruta de producción puede emitir un estado validado", () => {
  // Barrido de todos los productores de estado del repositorio.
  const { MODEL_STATUS: REPORT_STATUS, buildMatchReport } = matchReport;
  const { validateFamily } = familyValidation;
  const { describeValidationState } = metrics;

  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const target = records[records.length - 1];

  const report = buildMatchReport({
    dataset: records,
    homeTeamId: target.homeTeamId,
    awayTeamId: target.awayTeamId,
    kickoff: target.date,
    leagueId: target.leagueId,
    season: null
  });
  assert.equal(REPORT_STATUS, "NO_VALIDADO");
  assert.equal(report.status, "NO_VALIDADO");

  for (const family of ["CORNERS", "CARDS", "SHOTS", "RESULT"]) {
    const result = validateFamily({ dataset: records, family, line: 9.5 });
    assert.notEqual(result.status, "VALIDADO", `${family} no puede validarse automáticamente`);
    assert.ok(["NO_VALIDADO", "PENDIENTE_REVISION"].includes(result.status), `${family}: estado inesperado ${result.status}`);
  }

  for (const dataOrigin of ["REAL", "SYNTHETIC", "UNKNOWN"]) {
    for (const evaluated of [0, 10, 150, 10000]) {
      const state = describeValidationState({ evaluated, dataOrigin }).state;
      assert.notEqual(state, "VALIDADO", `metrics: ${dataOrigin}/${evaluated} no puede validar`);
      if (dataOrigin !== "REAL" || evaluated < 150) assert.equal(state, "NO_VALIDADO");
      else assert.equal(state, "PENDIENTE_REVISIÓN");
    }
  }

  // Cada mercado publicado por el catálogo lleva su etiqueta de familia.
  const catalog = marketCatalog.evaluateMarkets({
    homeTeamId: target.homeTeamId,
    awayTeamId: target.awayTeamId,
    leagueId: target.leagueId,
    referenceDate: target.date,
    dataset: records
  });
  const markets = catalog.families.flatMap((family) => family.markets);
  assert.ok(markets.length > 0, "el catálogo debe publicar mercados");
  for (const market of markets) {
    assert.equal(market.validation?.status, "NO_VALIDADO", `${market.id}: validación de mercado distinta de NO_VALIDADO`);
  }
});

test("solo el módulo de estado contiene la etiqueta MODELO VALIDADO", () => {
  const files = ["app.js", "pwa-analytics.js", "engine/match-report.js", "engine/report-export.js", "engine/market-catalog.js"];
  for (const file of files) {
    const text = readFileSync(path.join(ROOT, file), "utf8");
    assert.ok(!text.includes("MODELO VALIDADO"), `${file} no puede contener la etiqueta literal`);
  }
  const validation = readFileSync(path.join(ROOT, "engine/model-validation.js"), "utf8");
  assert.ok(validation.includes("MODELO VALIDADO"));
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
