import test from "node:test";
import assert from "node:assert/strict";

import { reportToMarkdown } from "../engine/report-export.js";
import { buildImportManifests } from "../engine/manual-import.js";
import { buildMatchReport } from "../engine/match-report.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

const NOW = "2026-12-29T10:00:00.000Z";

async function buildReport({ dataSource = "REAL", rounds = 6, manifests = [] } = {}) {
  const { records, referenceDate } = buildLeagueDataset({ rounds, dataSource });
  return buildMatchReport({
    dataset: records,
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: referenceDate,
    leagueId: 39,
    manifests
  });
}

test("el informe exportado conserva procedencia, muestra y cuotas justas", async () => {
  const report = await buildReport();
  const markdown = reportToMarkdown(report, { generatedAt: NOW, competition: "Premier League" });

  assert.match(markdown, /^# AXIOM · /);
  assert.match(markdown, /Competición: Premier League/);
  assert.match(markdown, /Procedencia: Datos reales importados/);
  assert.match(markdown, /Registros: 36 considerados · 36 usados · 0 excluidos/);
  assert.match(markdown, /Modelo: NO_VALIDADO/);
  assert.match(markdown, /\| Resultado final \(1X2\) \| Local \| \d+\.\d% \| \d+\.\d{2} \|/);
  assert.match(markdown, /no son recomendaciones/);
});

test("el manifiesto aparece cuando existe", async () => {
  const { records } = buildLeagueDataset({ rounds: 6, dataSource: "REAL" });
  const manifests = await buildImportManifests(records, { now: NOW });
  const report = await buildReport({ manifests });
  const markdown = reportToMarkdown(report, { generatedAt: NOW });

  assert.match(markdown, /Manifiesto: 39:2024 · 36 partidos · COMPLETE · sha256:/);
});

test("sin equipos seleccionados el informe explica el bloqueo y no publica mercados", () => {
  const { records, referenceDate } = buildLeagueDataset({ rounds: 6, dataSource: "REAL" });
  const report = buildMatchReport({ dataset: records, kickoff: referenceDate });
  const markdown = reportToMarkdown(report, { generatedAt: NOW });

  assert.match(markdown, /Selecciona equipo local y visitante/);
  assert.doesNotMatch(markdown, /\| Mercado \| Selección \|/);
});

test("el modo de pruebas se declara en el informe exportado", () => {
  const { records, referenceDate } = buildLeagueDataset({ rounds: 6, dataSource: "SYNTHETIC_TEST_FIXTURE" });
  const report = buildMatchReport({
    dataset: records,
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: referenceDate,
    includeSynthetic: true
  });
  const markdown = reportToMarkdown(report, { generatedAt: NOW });
  assert.match(markdown, /Modo: Pruebas \(sintético\)/);
  assert.match(markdown, /no son recomendaciones/);
});

test("las familias sin datos se listan aparte", async () => {
  const report = await buildReport();
  const markdown = reportToMarkdown(report, { generatedAt: NOW });
  assert.match(markdown, /Familias sin datos suficientes: Corners, Tarjetas/);
});

test("la muestra declara las ligas que la alimentan", async () => {
  const report = await buildReport();
  const markdown = reportToMarkdown(report, { generatedAt: "2026-12-29T10:00:00.000Z" });
  assert.match(markdown, /Ligas de la muestra/);
  assert.match(markdown, /\| [^|]+ \| \d+ \| \d+-\d+-\d+ \| [\d.]+ \/ [\d.]+ \| 39 \|/);
});

test("avisa cuando la forma mezcla competiciones", async () => {
  const { records, referenceDate } = buildLeagueDataset({ rounds: 6, dataSource: "REAL" });
  const mixed = records.map((record, index) => ({ ...record, leagueId: index % 2 === 0 ? 39 : 140 }));
  const report = buildMatchReport({ dataset: mixed, homeTeamId: 1, awayTeamId: 2, kickoff: referenceDate });

  const covered = new Set([...report.teams.home.competitions, ...report.teams.away.competitions]);
  assert.deepEqual([...covered].sort((a, b) => a - b), [39, 140]);

  const mixedTeam = [report.teams.home, report.teams.away].find((team) => team.competitions.length > 1);
  assert.ok(mixedTeam, "algún equipo declara dos competiciones");

  const markdown = reportToMarkdown(report, { generatedAt: "2026-12-29T10:00:00.000Z" });
  assert.match(markdown, /Ligas de la muestra/);
  assert.match(markdown, /\| 39, 140 \|/);
});
