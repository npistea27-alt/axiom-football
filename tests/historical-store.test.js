import test from "node:test";
import assert from "node:assert/strict";

import {
  buildStorePath,
  detectTeamConflicts,
  getMatchHistoryInputs,
  normalizeHistoricalRecord,
  queryTeamMatches
} from "../engine/historical-store.js";
import { makeRealMatch as makeMatch } from "./helpers/dataset.js";

const BEFORE = "2024-06-01T00:00:00.000Z";

function baseRecords() {
  return [
    makeMatch({ id: 1, date: "2024-05-01T12:00:00.000Z", homeTeamId: 1, awayTeamId: 2, homeGoals: 3, awayGoals: 1 }),
    makeMatch({ id: 2, date: "2024-05-10T12:00:00.000Z", homeTeamId: 1, awayTeamId: 3, homeGoals: 0, awayGoals: 2 }),
    makeMatch({ id: 3, date: "2024-05-20T12:00:00.000Z", homeTeamId: 4, awayTeamId: 1, homeGoals: 1, awayGoals: 1 })
  ];
}

test("no hay fuga temporal: un partido en la fecha de referencia queda excluido", () => {
  const dataset = baseRecords();
  const atReference = makeMatch({
    id: 99,
    date: BEFORE,
    homeTeamId: 1,
    awayTeamId: 2,
    homeGoals: 5,
    awayGoals: 5
  });

  const included = queryTeamMatches([...dataset, atReference], {
    teamId: 1,
    leagueId: 39,
    beforeDate: BEFORE
  });

  assert.equal(included.length, 3);
  assert.ok(included.every((match) => match.matchId !== 99));
});

test("un partido futuro nunca entra en el historial consultado", () => {
  const dataset = baseRecords();
  const future = makeMatch({
    id: 100,
    date: "2024-07-01T12:00:00.000Z",
    homeTeamId: 1,
    awayTeamId: 2,
    homeGoals: 9,
    awayGoals: 0
  });

  const history = queryTeamMatches([...dataset, future], { teamId: 1, leagueId: 39, beforeDate: BEFORE });
  assert.ok(history.every((match) => match.matchId !== 100));

  const withFuture = getMatchHistoryInputs([...dataset, future], {
    homeTeamId: 1,
    awayTeamId: 2,
    leagueId: 39,
    referenceDate: BEFORE
  });
  assert.equal(withFuture.homeMatches.length, 3);
});

test("los datos sintéticos se excluyen salvo petición explícita", () => {
  const synthetic = makeMatch({
    id: 50,
    date: "2024-05-15T12:00:00.000Z",
    homeTeamId: 1,
    awayTeamId: 2,
    homeGoals: 2,
    awayGoals: 2,
    dataSource: "SYNTHETIC_TEST_FIXTURE"
  });
  const dataset = [...baseRecords(), synthetic];

  assert.equal(queryTeamMatches(dataset, { teamId: 1, leagueId: 39, beforeDate: BEFORE }).length, 3);
  assert.equal(
    queryTeamMatches(dataset, { teamId: 1, leagueId: 39, beforeDate: BEFORE, includeSynthetic: true }).length,
    4
  );
});

test("el filtro por liga evita mezclar competiciones", () => {
  const otherLeague = makeMatch({
    id: 60,
    leagueId: 140,
    date: "2024-05-12T12:00:00.000Z",
    homeTeamId: 1,
    awayTeamId: 2,
    homeGoals: 4,
    awayGoals: 0
  });
  const dataset = [...baseRecords(), otherLeague];

  const onlyPremier = queryTeamMatches(dataset, { teamId: 1, leagueId: 39, beforeDate: BEFORE });
  assert.equal(onlyPremier.length, 3);
  assert.ok(onlyPremier.every((match) => match.leagueId === 39));
});

test("los goles se devuelven desde la perspectiva del equipo consultado", () => {
  const dataset = baseRecords();
  const home = queryTeamMatches(dataset, { teamId: 1, leagueId: 39, beforeDate: BEFORE });
  const away = queryTeamMatches(dataset, { teamId: 4, leagueId: 39, beforeDate: BEFORE });

  assert.deepEqual(home[0], {
    matchId: 3,
    leagueId: 39,
    season: 2024,
    date: "2024-05-20T12:00:00.000Z",
    isHome: false,
    opponentId: 4,
    goalsFor: 1,
    goalsAgainst: 1,
    source: "REAL"
  });

  assert.equal(away[0].isHome, true);
  assert.equal(away[0].opponentId, 1);
  assert.equal(away[0].goalsFor, 1);
  assert.equal(away[0].goalsAgainst, 1);
});

test("el historial se ordena del más reciente al más antiguo", () => {
  const history = queryTeamMatches(baseRecords(), { teamId: 1, leagueId: 39, beforeDate: BEFORE });
  const dates = history.map((match) => new Date(match.date).getTime());
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a));
});

test("el límite se aplica después de ordenar", () => {
  const history = queryTeamMatches(baseRecords(), { teamId: 1, leagueId: 39, beforeDate: BEFORE, limit: 2 });
  assert.equal(history.length, 2);
  assert.equal(history[0].matchId, 3);
});

test("acepta el esquema nuevo (matchId/source/ingestionTimestamp)", () => {
  const legacy = {
    matchId: 7,
    leagueId: 39,
    season: 2024,
    date: "2024-05-01T12:00:00.000Z",
    homeTeamId: 1,
    awayTeamId: 2,
    homeGoals: 3,
    awayGoals: 1,
    status: "FT",
    source: "REAL",
    ingestionTimestamp: "2025-01-01T00:00:00.000Z"
  };

  const normalized = normalizeHistoricalRecord(legacy);
  assert.equal(normalized.fixtureId, 7);
  assert.equal(normalized.dataSource, "REAL");
  assert.equal(normalized.fetchedAt, "2025-01-01T00:00:00.000Z");

  const history = queryTeamMatches([legacy], { teamId: 1, leagueId: 39, beforeDate: BEFORE });
  assert.equal(history.length, 1);
  assert.equal(history[0].source, "REAL");
});

test("getMatchHistoryInputs marca el origen REAL solo con datos reales", () => {
  const real = getMatchHistoryInputs(baseRecords(), {
    homeTeamId: 1,
    awayTeamId: 4,
    leagueId: 39,
    referenceDate: BEFORE
  });
  assert.equal(real.dataOrigin, "REAL");
  assert.equal(real.homeMatches.length, 3);
  assert.equal(real.awayMatches.length, 1);

  const empty = getMatchHistoryInputs([], {
    homeTeamId: 1,
    awayTeamId: 4,
    leagueId: 39,
    referenceDate: BEFORE
  });
  assert.equal(empty.dataOrigin, "UNAVAILABLE");
  assert.deepEqual(empty.homeMatches, []);
});

test("buildStorePath valida liga y temporada", () => {
  assert.equal(buildStorePath(39, 2024), "data/historical/39/2024.json");
  assert.throws(() => buildStorePath(0, 2024), /leagueId/);
  assert.throws(() => buildStorePath(39, 1999), /season/);
});

test("detectTeamConflicts encuentra dos partidos del mismo equipo el mismo día", () => {
  const conflicts = detectTeamConflicts([
    makeMatch({ id: 1, date: "2024-05-01T10:00:00.000Z", homeTeamId: 1, awayTeamId: 2, homeGoals: 1, awayGoals: 0 }),
    makeMatch({ id: 2, date: "2024-05-01T20:00:00.000Z", homeTeamId: 1, awayTeamId: 3, homeGoals: 0, awayGoals: 0 })
  ]);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].matchIds.sort(), [1, 2]);
});
