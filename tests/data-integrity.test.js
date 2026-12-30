import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_GOALS,
  SUPPORTED_LEAGUES,
  seasonWindow,
  validateHistoricalDataset,
  validateHistoricalMatch
} from "../engine/validate-historical-data.js";
import { buildLeagueDataset, makeMatch, makeRealMatch } from "./helpers/dataset.js";

const BASE = makeRealMatch({
  id: 5001,
  date: "2024-03-02T18:00:00.000Z",
  homeTeamId: 64,
  awayTeamId: 63,
  homeGoals: 2,
  awayGoals: 1
});

test("sonda A: una fecha fuera de la ventana de la temporada se rechaza", () => {
  const result = validateHistoricalMatch({ ...BASE, date: "2019-03-01T00:00:00.000Z" });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => /ventana de la temporada/.test(error)));
});

test("sonda B: una fecha futura respecto a la ingesta se rechaza", () => {
  const result = validateHistoricalMatch({ ...BASE, date: "2031-03-01T00:00:00.000Z" });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => /futura/.test(error)));
});

test("sonda C: un marcador fuera de cordura se rechaza", () => {
  assert.equal(validateHistoricalMatch({ ...BASE, homeGoals: MAX_GOALS + 1 }).valid, false);
  assert.equal(validateHistoricalMatch({ ...BASE, awayGoals: MAX_GOALS + 1 }).valid, false);
  assert.equal(validateHistoricalMatch({ ...BASE, homeGoals: MAX_GOALS }).valid, true);
});

test("sonda D: dos partidos de los mismos equipos el mismo día se detectan", () => {
  const first = makeRealMatch({
    id: 6001,
    date: "2024-03-02T18:00:00.000Z",
    homeTeamId: 64,
    awayTeamId: 63,
    homeGoals: 2,
    awayGoals: 1,
    homeTeamName: "Arsenal",
    awayTeamName: "Chelsea"
  });
  const duplicate = { ...first, fixtureId: 6002 };

  const result = validateHistoricalDataset([first, duplicate]);

  assert.equal(result.integrity.duplicateMatches.length, 1);
  assert.equal(result.integrity.ok, false);
  assert.equal(result.summary.realCount, 1, "el duplicado no debe entrar en el dataset");
});

test("un equipo con dos partidos el mismo día se marca como conflicto", () => {
  const first = makeRealMatch({
    id: 6101,
    date: "2024-03-02T18:00:00.000Z",
    homeTeamId: 64,
    awayTeamId: 63,
    homeGoals: 1,
    awayGoals: 0
  });
  const second = makeRealMatch({
    id: 6102,
    date: "2024-03-02T20:00:00.000Z",
    homeTeamId: 64,
    awayTeamId: 65,
    homeGoals: 2,
    awayGoals: 2
  });

  const result = validateHistoricalDataset([first, second]);

  assert.equal(result.integrity.teamConflicts.length, 1);
  assert.equal(result.integrity.ok, false);
  assert.equal(result.summary.incompleteCount, 1);
});

test("un identificador de equipo con dos nombres distintos se rechaza", () => {
  const first = makeRealMatch({
    id: 6201,
    date: "2024-03-02T18:00:00.000Z",
    homeTeamId: 64,
    awayTeamId: 63,
    homeGoals: 1,
    awayGoals: 0,
    homeTeamName: "Arsenal"
  });
  const second = makeRealMatch({
    id: 6202,
    date: "2024-03-09T18:00:00.000Z",
    homeTeamId: 64,
    awayTeamId: 65,
    homeGoals: 3,
    awayGoals: 0,
    homeTeamName: "Arsenal FC"
  });

  const result = validateHistoricalDataset([first, second]);

  assert.equal(result.integrity.teamConflicts.length, 1);
  assert.equal(result.integrity.teamConflicts[0].teamId, 64);
  assert.equal(result.summary.incompleteCount, 1);
});

test("los duplicados por fixtureId siguen detectándose", () => {
  const result = validateHistoricalDataset([BASE, { ...BASE }]);
  assert.equal(result.summary.duplicateCount, 1);
  assert.equal(result.summary.realCount, 1);
});

test("mezclar datos reales y sintéticos queda señalado sin romper la separación", () => {
  const synthetic = makeMatch({
    id: 6301,
    date: "2024-03-09T18:00:00.000Z",
    homeTeamId: 65,
    awayTeamId: 66,
    homeGoals: 1,
    awayGoals: 1
  });

  const result = validateHistoricalDataset([BASE, synthetic]);

  assert.equal(result.integrity.mixedSources, true);
  assert.equal(result.summary.realCount, 1);
  assert.equal(result.summary.syntheticCount, 1);
});

test("la ventana de temporada cubre ligas europeas y de año natural", () => {
  const european = seasonWindow(2024);
  assert.ok(european.startMs <= Date.UTC(2024, 7, 1), "agosto de 2024 entra en la temporada 2024");
  assert.ok(european.endMs >= Date.UTC(2025, 4, 31), "mayo de 2025 entra en la temporada 2024");

  const calendar = seasonWindow(2024);
  assert.ok(calendar.startMs <= Date.UTC(2024, 0, 15));
  assert.ok(calendar.endMs >= Date.UTC(2024, 11, 15));
});

test("el dataset sintético por defecto está marcado y es internamente consistente", () => {
  const { records } = buildLeagueDataset({ rounds: 20 });

  assert.ok(records.every((record) => record.dataSource === "SYNTHETIC_TEST_FIXTURE"));
  assert.equal(makeMatch({ id: 1, date: "2024-06-01T00:00:00.000Z", homeTeamId: 1, awayTeamId: 2, homeGoals: 1, awayGoals: 0 }).dataSource, "SYNTHETIC_TEST_FIXTURE");
  assert.equal(makeRealMatch({ id: 1, date: "2024-06-01T00:00:00.000Z", homeTeamId: 1, awayTeamId: 2, homeGoals: 1, awayGoals: 0 }).dataSource, "REAL");

  const result = validateHistoricalDataset(records);
  assert.equal(result.integrity.ok, true, `issues: ${JSON.stringify(result.integrity)}`);
  assert.equal(result.summary.syntheticCount, records.length);
  assert.equal(result.summary.realCount, 0);
});

test("las ligas soportadas no cambian por accidente", () => {
  assert.equal(SUPPORTED_LEAGUES.size, 9);
  assert.ok(SUPPORTED_LEAGUES.has(39) && SUPPORTED_LEAGUES.has(140));
});
