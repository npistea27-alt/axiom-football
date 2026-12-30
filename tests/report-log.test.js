import test from "node:test";
import assert from "node:assert/strict";

import { appendSnapshot, snapshotFromReport, summarizeSnapshots, REPORT_LOG_LIMIT } from "../engine/report-log.js";
import { buildMatchReport } from "../engine/match-report.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

const NOW = "2026-12-29T10:00:00.000Z";

function buildReport(overrides = {}) {
  const { records, referenceDate } = buildLeagueDataset({ rounds: 6, dataSource: "REAL" });
  return buildMatchReport({
    dataset: records,
    homeTeamId: 1,
    awayTeamId: 2,
    kickoff: referenceDate,
    leagueId: 39,
    ...overrides
  });
}

test("la foto guarda mercados publicados con probabilidad y cuota justa", () => {
  const snapshot = snapshotFromReport(buildReport(), { competition: "Premier League", savedAt: NOW });

  assert.equal(snapshot.competition, "Premier League");
  assert.equal(snapshot.savedAt, NOW);
  assert.equal(snapshot.status, "NO_VALIDADO");
  assert.equal(snapshot.provenance.usedOrigin, "REAL");
  assert.ok(snapshot.markets.length > 0);
  const result = snapshot.markets.find((market) => market.marketId === "result_1x2");
  assert.ok(result);
  assert.deepEqual(result.selections.map((entry) => entry.label), ["Local", "Empate", "Visitante"]);
  for (const selection of result.selections) {
    assert.ok(selection.probability > 0 && selection.probability < 1);
    assert.ok(selection.fairOdds > 1);
  }
});

test("no se guardan mercados sin datos", () => {
  const snapshot = snapshotFromReport(buildReport(), { savedAt: NOW });
  assert.ok(snapshot.markets.every((market) => market.selections.length > 0));
  assert.equal(snapshot.markets.some((market) => market.familyId === "CORNERS"), false);
});

test("un informe sin mercados se registra igual, con cero mercados", () => {
  const { records, referenceDate } = buildLeagueDataset({ rounds: 6, dataSource: "REAL" });
  const report = buildMatchReport({ dataset: records, kickoff: referenceDate });
  const snapshot = snapshotFromReport(report, { savedAt: NOW });
  assert.deepEqual(snapshot.markets, []);
  assert.equal(snapshot.teams.home.id, null);
});

test("repetir el mismo partido reemplaza la foto anterior", () => {
  const first = snapshotFromReport(buildReport(), { savedAt: NOW });
  const second = snapshotFromReport(buildReport(), { savedAt: "2026-12-30T10:00:00.000Z" });

  const list = appendSnapshot(appendSnapshot([], first), second);
  assert.equal(list.length, 1);
  assert.equal(list[0].savedAt, "2026-12-30T10:00:00.000Z");
});

test("el registro respeta el límite y resume familias", () => {
  const snapshot = snapshotFromReport(buildReport(), { savedAt: NOW });
  let list = [];
  for (let index = 0; index < REPORT_LOG_LIMIT + 5; index += 1) {
    list = appendSnapshot(list, { ...snapshot, id: `foto-${index}` });
  }
  assert.equal(list.length, REPORT_LOG_LIMIT);

  const summary = summarizeSnapshots(list);
  assert.equal(summary.total, REPORT_LOG_LIMIT);
  assert.ok(summary.families.includes("RESULT"));
  assert.equal(summary.blocked, 0);
});

test("la foto de un informe histórico guarda la marca de retrospectivo", () => {
  const snapshot = snapshotFromReport(buildReport(), {
    competition: "LaLiga",
    savedAt: NOW,
    historical: { homeTeamName: "Ath Bilbao", awayTeamName: "Barcelona", homeGoals: 0, awayGoals: 3, date: "2025-05-25T12:00:00.000Z", kickoffPrecision: "date" }
  });

  assert.equal(snapshot.retrospective.label, "INFORME RETROSPECTIVO — PARTIDO FINALIZADO");
  assert.equal(snapshot.retrospective.result, "Ath Bilbao 0–3 Barcelona");
  assert.equal(snapshot.retrospective.day, "2025-05-25");
  assert.equal(snapshot.retrospective.kickoffPrecision, "date");
  assert.equal(snapshot.status, "NO_VALIDADO");
});

test("una foto normal no se marca como retrospectiva", () => {
  const snapshot = snapshotFromReport(buildReport(), { competition: "Premier League", savedAt: NOW });
  assert.equal(snapshot.retrospective, null);
});
