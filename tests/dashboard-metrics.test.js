import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_MIN_SAMPLE,
  PENDING_REVIEW_STATUSES,
  countAnalyzableFixtures,
  countPendingReview,
  summarizeDashboardMetrics
} from "../engine/dashboard-metrics.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

function fixture({ id = 900, date = "2024-07-01T18:00:00.000Z", leagueId = 39, status = "NS", home = 1, away = 2 } = {}) {
  return { id, date, leagueId, status, home: { id: home }, away: { id: away } };
}

test("sin histórico local no hay partidos analizables", () => {
  const summary = summarizeDashboardMetrics([fixture()], { dataset: [] });
  assert.equal(summary.analyzable, 0);
  assert.equal(summary.pendingReview, 1);
  assert.equal(summary.approved, 0);
});

test("cuenta un partido cuando ambos equipos superan la muestra mínima", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const summary = summarizeDashboardMetrics([fixture()], { dataset: records, minSample: DEFAULT_MIN_SAMPLE });
  assert.equal(summary.analyzable, 1);
});

test("la muestra mínima se respeta exactamente", () => {
  const { records, referenceDate } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  // 4 equipos, 6 partidos por jornada: cada equipo acumula 60 partidos.
  const afterSeason = fixture({ date: referenceDate });
  assert.equal(countAnalyzableFixtures([afterSeason], { dataset: records, minSample: 60 }), 1);
  assert.equal(countAnalyzableFixtures([afterSeason], { dataset: records, minSample: 61 }), 0);
});

test("solo usa partidos anteriores a la fecha del fixture", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const beforeAnyMatch = fixture({ date: "2024-05-31T00:00:00.000Z" });
  const afterFourRounds = fixture({ date: "2024-06-13T00:00:00.000Z" });

  assert.equal(countAnalyzableFixtures([beforeAnyMatch], { dataset: records, minSample: 8 }), 0);
  assert.equal(countAnalyzableFixtures([afterFourRounds], { dataset: records, minSample: 8 }), 1);
});

test("una liga distinta o inválida no produce analizables", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  assert.equal(countAnalyzableFixtures([fixture({ leagueId: 140 })], { dataset: records }), 0);
  assert.equal(countAnalyzableFixtures([fixture({ leagueId: null })], { dataset: records }), 0);
  assert.equal(countAnalyzableFixtures([fixture({ leagueId: "39" })], { dataset: records }), 1);
});

test("los fixtures incompletos se ignoran en el conteo", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const fixtures = [null, {}, { home: { id: 1 } }, { away: { id: 2 } }];
  assert.equal(countAnalyzableFixtures(fixtures, { dataset: records }), 0);
  assert.equal(summarizeDashboardMetrics(fixtures, { dataset: records }).analyzable, 0);
});

test("revisión T−30 cuenta NS, TBD y estados ausentes", () => {
  assert.deepEqual(PENDING_REVIEW_STATUSES, ["NS", "TBD"]);
  assert.equal(countPendingReview([fixture({ status: "NS" }), fixture({ status: "TBD" })].map((f, i) => ({ ...f, id: i }))), 2);
  assert.equal(countPendingReview([{ id: 1 }, { id: 2, status: "FT" }, { id: 3, status: "ns" }]), 2);
  assert.equal(countPendingReview([fixture({ status: "1H" }), fixture({ status: "FT" })]), 0);
});

test("nunca se declaran apuestas aprobadas", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const summary = summarizeDashboardMetrics([fixture()], { dataset: records });
  assert.equal(summary.approved, 0);
});

test("entradas no válidas no rompen el resumen", () => {
  const summary = summarizeDashboardMetrics(undefined, { dataset: null, minSample: "ocho" });
  assert.deepEqual(summary, { analyzable: 0, pendingReview: 0, approved: 0 });
});
