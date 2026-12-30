/**
 * Flujo completo de la petición de informe: históricos → equipos → informe.
 * Sin DOM: reproduce lo que hace el formulario cuando el usuario pulsa
 * «Generar informe», para demostrar que con datos válidos hay informe y que
 * sin datos se abstiene con un único mensaje claro.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { applyImport, buildImportPreview } from "../engine/manual-import.js";
import { buildMatchReport } from "../engine/match-report.js";
import { createDatasetStore, createMemoryDatasetAdapter } from "../engine/dataset-store.js";
import { prepareReportRequest } from "../engine/report-intake.js";
import { buildLeagueDataset, LEAGUE } from "./helpers/dataset.js";

const KICKOFF = "2026-12-29T17:00:00.000Z";

async function datasetFrom(records) {
  const preview = await buildImportPreview({
    content: JSON.stringify(records),
    importedAt: KICKOFF,
    existingRecords: []
  });
  assert.equal(preview.ok, true, (preview.blockers || []).join(" "));
  return applyImport(preview, []).records;
}

async function realDataset({ rounds = 10 } = {}) {
  const { records } = buildLeagueDataset({ rounds, dataSource: "REAL" });
  return datasetFrom(records);
}

test("con históricos válidos la petición se acepta y resuelve los dos equipos", async () => {
  const dataset = await realDataset();
  const intake = prepareReportRequest({
    dataset,
    home: "Equipo 1",
    away: "Equipo 2",
    kickoff: KICKOFF
  });

  assert.equal(intake.ok, true, intake.message);
  assert.equal(intake.datasetSize, dataset.length);
  assert.equal(intake.homeTeamId, 1);
  assert.equal(intake.awayTeamId, 2);
  assert.equal(intake.message, "");
});

test("con históricos válidos el informe publica mercados y no aprueba apuestas", async () => {
  const dataset = await realDataset();
  const intake = prepareReportRequest({ dataset, home: "1", away: "2", kickoff: KICKOFF });
  assert.equal(intake.ok, true, intake.message);

  const report = buildMatchReport({
    dataset,
    homeTeamId: intake.homeTeamId,
    awayTeamId: intake.awayTeamId,
    kickoff: KICKOFF,
    leagueId: LEAGUE
  });

  assert.ok(report, "el informe existe");
  assert.ok(report.families.length > 0, "hay familias de mercados");
  const markets = report.families.flatMap((family) => family.markets);
  assert.ok(markets.length > 0, "hay mercados");
  assert.ok(markets.some((market) => Array.isArray(market.probabilities)), "al menos un mercado tiene probabilidades");
  assert.ok(report.evaluation.summary.available > 0, "hay mercados con datos");
  // El estado oficial no cambia: cada mercado declara su estado y ninguno está validado.
  // Literal exacto: en esta base el módulo de validación aún no exporta MODEL_STATUS.
  const VALIDATED_STATUS = "VALIDADO_POR_PROTOCOLO";
  const declared = markets.filter((market) => market.validation && typeof market.validation.status === "string");
  assert.equal(declared.length, markets.length, "todos los mercados declaran validation.status");
  const validated = declared.filter((market) => market.validation.status === VALIDATED_STATUS);
  assert.deepEqual(validated, [], "ningún mercado puede estar VALIDADO_POR_PROTOCOLO");
  assert.ok(markets.every((market) => market.decision !== "APUESTA APROBADA"));
});

test("un equipo escrito con tildes y espacios distintos se resuelve igual", async () => {
  const { records } = buildLeagueDataset({ rounds: 8, dataSource: "REAL" });
  const dataset = await datasetFrom(records);
  const intake = prepareReportRequest({ dataset, home: "  EQUIPO  1 ", away: "equipo 2", kickoff: KICKOFF });
  assert.equal(intake.ok, true, intake.message);
  assert.equal(intake.homeTeamId, 1);
  assert.equal(intake.awayTeamId, 2);
});

test("sin históricos se abstiene con un único mensaje y no culpa a los equipos", async () => {
  const store = createDatasetStore({ adapter: createMemoryDatasetAdapter([]) });
  const dataset = await store.ready;
  const intake = prepareReportRequest({ dataset, home: "Equipo 1", away: "Equipo 2", kickoff: KICKOFF });

  assert.equal(intake.ok, false);
  assert.equal(intake.problems.length, 1);
  assert.equal(intake.problems[0].field, "dataset");
  assert.match(intake.message, /No hay históricos guardados/);
  assert.match(intake.message, /Importación manual/);
  assert.doesNotMatch(intake.message, /No se encontró el equipo/);
  assert.equal(intake.homeTeamId, null);
  assert.equal(intake.awayTeamId, null);
});

test("con históricos pero un equipo inexistente se explica ese equipo", async () => {
  const dataset = await realDataset({ rounds: 6 });
  const intake = prepareReportRequest({ dataset, home: "Equipo 1", away: "Equipo Inexistente", kickoff: KICKOFF });
  assert.equal(intake.ok, false);
  assert.deepEqual(intake.problems.map((problem) => problem.field), ["away"]);
  assert.match(intake.message, /No se encontró el equipo visitante/);
});

test("el mismo equipo dos veces se rechaza antes de calcular", async () => {
  const dataset = await realDataset({ rounds: 6 });
  const intake = prepareReportRequest({ dataset, home: "Equipo 1", away: "1", kickoff: KICKOFF });
  assert.equal(intake.ok, false);
  assert.match(intake.message, /dos equipos distintos/);
});

test("sin kickoff válido no se genera informe", async () => {
  const dataset = await realDataset({ rounds: 6 });
  const intake = prepareReportRequest({ dataset, home: "Equipo 1", away: "Equipo 2", kickoff: null });
  assert.equal(intake.ok, false);
  assert.deepEqual(intake.problems.map((problem) => problem.field), ["kickoff"]);
});

test("con muestra insuficiente el informe se abstiene mercado a mercado", async () => {
  const { records } = buildLeagueDataset({ rounds: 1, dataSource: "REAL" });
  const dataset = await datasetFrom(records);
  const intake = prepareReportRequest({ dataset, home: "Equipo 1", away: "Equipo 2", kickoff: KICKOFF });
  assert.equal(intake.ok, true, intake.message);

  const report = buildMatchReport({
    dataset,
    homeTeamId: intake.homeTeamId,
    awayTeamId: intake.awayTeamId,
    kickoff: KICKOFF,
    leagueId: LEAGUE
  });

  const markets = report.families.flatMap((family) => family.markets);
  assert.ok(markets.length > 0);
  for (const market of markets) {
    if (Array.isArray(market.probabilities)) continue;
    assert.ok(market.available === false || market.available === undefined, `${market.id} no debería publicarse`);
    assert.match(String(market.reason ?? ""), /insuficiente|historial|No se pudieron estimar/i);
  }
  assert.equal(report.evaluation.summary.available, 0);
});
