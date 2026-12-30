import assert from "node:assert/strict";
import { test } from "node:test";

import {
  attachStats,
  estimateTeamHistoryRequests,
  fetchTeamHistory,
  normalizeTeamFixture,
  statsCoverageOf,
  TEAM_HISTORY_INTERRUPTS
} from "../engine/team-history-ingestion.js";
import { createQuotaBudget } from "../engine/historical-ingestion.js";

const NOW = "2026-12-29T12:00:00.000Z";

function fixture(id, { home = 50, away = 52, date, status = "FT", hg = 2, ag = 1 } = {}) {
  return {
    fixture: { id, date, status: { short: status } },
    league: { id: 39, season: 2025 },
    teams: {
      home: { id: home, name: home === 50 ? "Manchester City" : "Everton" },
      away: { id: away, name: away === 50 ? "Manchester City" : "Everton" }
    },
    goals: { home: hg, away: ag }
  };
}

function statistics() {
  return [
    {
      team: { id: 50 },
      statistics: [
        { type: "Corner Kicks", value: 7 },
        { type: "Yellow Cards", value: 1 },
        { type: "Red Cards", value: 0 },
        { type: "Total Shots", value: 15 },
        { type: "Shots on Goal", value: 6 },
        { type: "Fouls", value: 9 },
        { type: "Offsides", value: 3 }
      ]
    },
    {
      team: { id: 52 },
      statistics: [
        { type: "Corner Kicks", value: 4 },
        { type: "Yellow Cards", value: 3 },
        { type: "Red Cards", value: 1 },
        { type: "Total Shots", value: 8 },
        { type: "Shots on Goal", value: 2 },
        { type: "Fouls", value: 14 },
        { type: "Offsides", value: 1 }
      ]
    }
  ];
}

function fakeFetch({ fixtures, stats = statistics(), failStatsFor = [], status = 200, errors = null } = {}) {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (url.includes("/fixtures/statistics")) {
      const fixtureId = Number(new URL(url).searchParams.get("fixture"));
      if (failStatsFor.includes(fixtureId)) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ response: stats }) };
    }
    return { ok: status === 200, status, json: async () => ({ response: fixtures, errors }) };
  };
  return { fetchFn, calls };
}

test("el plan de Everton y Manchester City cabe en el presupuesto de 25 solicitudes", () => {
  assert.equal(estimateTeamHistoryRequests({ teams: 2, fixturesPerTeam: 12 }), 26);
  assert.equal(estimateTeamHistoryRequests({ teams: 2, fixturesPerTeam: 10 }), 22);
  assert.equal(estimateTeamHistoryRequests({ teams: 1, fixturesPerTeam: 0 }), 1);
  assert.equal(estimateTeamHistoryRequests({}), 21);
});

test("un partido de API-Football conserva goles finales y procedencia", () => {
  const record = normalizeTeamFixture(fixture(1, { date: "2025-11-01T15:00:00.000Z" }), {
    leagueId: 39,
    season: 2025,
    fetchedAt: NOW
  });
  assert.equal(record.fixtureId, 1);
  assert.equal(record.homeGoals, 2);
  assert.equal(record.awayGoals, 1);
  assert.equal(record.dataSource, "REAL");
  assert.equal(record.kickoff, "2025-11-01T15:00:00.000Z");
  assert.equal(normalizeTeamFixture({ fixture: { id: 2 }, goals: { home: null, away: 1 } }), null);
  assert.equal(normalizeTeamFixture({ fixture: { id: 3 }, goals: { home: 1, away: 0 }, teams: {} }), null);
});

test("las estadísticas se normalizan con los nombres de API-Football", () => {
  const record = normalizeTeamFixture(fixture(7, { date: "2025-11-01T15:00:00.000Z" }), {
    leagueId: 39,
    season: 2025,
    fetchedAt: NOW
  });
  const withStats = attachStats(record, statistics());
  assert.equal(withStats.stats.home.corners, 7);
  assert.equal(withStats.stats.away.corners, 4);
  assert.equal(withStats.stats.home.shotsTotal, 15);
  assert.equal(withStats.stats.home.shotsOnTarget, 6);
  assert.equal(withStats.stats.away.yellowCards, 3);
  assert.equal(withStats.stats.away.redCards, 1);
  assert.equal(withStats.stats.home.fouls, 9);
  assert.equal(withStats.stats.away.offsides, 1);
  assert.equal(attachStats(record, []), record, "sin respuesta no se inventan estadísticas");
});

test("una descarga de 3 partidos gasta 1 + 3 solicitudes y no repite fixture", async () => {
  const { fetchFn, calls } = fakeFetch({
    fixtures: [
      fixture(1, { date: "2025-11-01T15:00:00.000Z" }),
      fixture(2, { date: "2025-11-08T15:00:00.000Z", home: 52, away: 50 }),
      fixture(3, { date: "2025-11-22T15:00:00.000Z" })
    ]
  });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    fetchedAt: NOW
  });

  assert.equal(result.completed, true);
  assert.equal(result.records.length, 3);
  assert.equal(result.requestsUsed, 4);
  assert.equal(calls.length, 4);
  assert.equal(new Set(result.records.map((record) => record.fixtureId)).size, 3);
  assert.equal(calls[0].includes("/fixtures?team=50&league=39&season=2025"), true);
  assert.equal(calls.filter((url) => url.includes("/fixtures/statistics")).length, 3);
});

test("un partido ya guardado no se vuelve a pedir", async () => {
  const { fetchFn, calls } = fakeFetch({
    fixtures: [
      fixture(1, { date: "2025-11-01T15:00:00.000Z" }),
      fixture(2, { date: "2025-11-08T15:00:00.000Z" })
    ]
  });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    knownFixtureIds: [1],
    fetchedAt: NOW
  });

  assert.equal(result.skippedKnown, 1);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].fixtureId, 2);
  assert.equal(result.requestsUsed, 2, "solo la lista y el partido nuevo");
  assert.equal(calls.filter((url) => url.includes("fixture=1")).length, 0);
});

test("no se piden partidos no terminados, futuros ni de otra fecha de referencia", async () => {
  const { fetchFn } = fakeFetch({
    fixtures: [
      fixture(1, { date: "2025-11-01T15:00:00.000Z" }),
      fixture(2, { date: "2026-12-29T18:00:00.000Z" }),
      fixture(3, { date: "2025-11-08T15:00:00.000Z", status: "NS" }),
      fixture(4, { date: "2025-11-15T15:00:00.000Z", status: "PST" })
    ]
  });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    fetchedAt: NOW
  });

  assert.deepEqual(result.records.map((record) => record.fixtureId), [1]);
});

test("se queda con los más recientes y respeta el límite por equipo", async () => {
  const fixtures = Array.from({ length: 6 }, (_, index) =>
    fixture(index + 1, { date: `2025-10-${String(index + 1).padStart(2, "0")}T15:00:00.000Z` })
  );
  const { fetchFn } = fakeFetch({ fixtures });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    maxFixtures: 3,
    fetchedAt: NOW
  });

  assert.deepEqual(result.records.map((record) => record.fixtureId), [6, 5, 4]);
  assert.equal(result.requestsUsed, 4);
});

test("el presupuesto manda: se interrumpe sin pasarse de la cuota", async () => {
  const fixtures = Array.from({ length: 5 }, (_, index) =>
    fixture(index + 1, { date: `2025-10-${String(index + 1).padStart(2, "0")}T15:00:00.000Z` })
  );
  const { fetchFn, calls } = fakeFetch({ fixtures });
  const budget = createQuotaBudget(3, 0);
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    budget,
    fetchedAt: NOW
  });

  assert.equal(result.completed, false);
  assert.equal(result.interruptedReason, TEAM_HISTORY_INTERRUPTS.QUOTA_EXHAUSTED);
  assert.equal(result.requestsUsed, 3);
  assert.equal(calls.length, 3, "no hay solicitudes por encima del presupuesto");
  assert.equal(budget.used, 3);
});

test("sin presupuesto restante no se hace ninguna solicitud", async () => {
  const { fetchFn, calls } = fakeFetch({ fixtures: [] });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    budget: createQuotaBudget(1, 1),
    fetchedAt: NOW
  });
  assert.equal(result.interruptedReason, TEAM_HISTORY_INTERRUPTS.QUOTA_EXHAUSTED);
  assert.equal(calls.length, 0);
});

test("un 429 se informa como límite de la API, no como éxito", async () => {
  const { fetchFn } = fakeFetch({
    fixtures: [fixture(1, { date: "2025-11-01T15:00:00.000Z" }), fixture(2, { date: "2025-11-08T15:00:00.000Z" })],
    failStatsFor: [1]
  });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    fetchedAt: NOW
  });

  assert.equal(result.completed, false);
  assert.equal(result.interruptedReason, TEAM_HISTORY_INTERRUPTS.RATE_LIMITED);
  assert.equal(result.records.length, 1);
});

test("los errores de la API no se confunden con datos válidos", async () => {
  const { fetchFn } = fakeFetch({ fixtures: [], errors: { token: "invalid" } });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    fetchedAt: NOW
  });
  assert.equal(result.completed, false);
  assert.equal(result.interruptedReason, TEAM_HISTORY_INTERRUPTS.API_ERROR);
  assert.match(result.apiError, /token/);
  assert.equal(result.records.length, 0);
});

test("un partido sin estadísticas se registra y se declara como tal", async () => {
  const { fetchFn } = fakeFetch({ fixtures: [fixture(9, { date: "2025-11-01T15:00:00.000Z" })], stats: [] });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    fetchedAt: NOW
  });
  assert.equal(result.records.length, 1);
  assert.deepEqual(result.missingStats, [9]);
  assert.equal(result.records[0].stats, undefined, "no se inventan estadísticas");
});

test("sin clave no hay red: el módulo se niega antes de pedir nada", async () => {
  const { fetchFn, calls } = fakeFetch({ fixtures: [] });
  await assert.rejects(
    () => fetchTeamHistory({ teamId: 50, leagueId: 39, season: 2025, fetchFn, apiKey: "", fetchedAt: NOW }),
    /API_FOOTBALL_KEY/
  );
  assert.equal(calls.length, 0);
});

test("la cobertura cuenta las estadísticas realmente presentes", () => {
  const base = normalizeTeamFixture(fixture(1, { date: "2025-11-01T15:00:00.000Z" }), {
    leagueId: 39,
    season: 2025,
    fetchedAt: NOW
  });
  const withStats = attachStats(base, statistics());
  const coverage = statsCoverageOf([withStats, base]);
  assert.equal(coverage.fixtures, 2);
  assert.equal(coverage.corners, 1);
  assert.equal(coverage.shotsOnTarget, 1);
  assert.equal(coverage.players, 0);
});

test("la lista pide los últimos N en una sola solicitud", async () => {
  const { fetchFn, calls } = fakeFetch({ fixtures: [fixture(1, { date: "2025-11-01T15:00:00.000Z" })] });
  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    maxFixtures: 11,
    fetchedAt: NOW
  });
  assert.match(calls[0], /[?&]last=11(&|$)/);
  assert.equal(result.listRequests, 1);
  assert.equal(result.statsRequests, 1);
  assert.equal(result.requestsUsed, 2);
});

test("si el proveedor rechaza `last` se pagina desde el final sin bajar la temporada", async () => {
  const calls = [];
  const pages = {
    4: [fixture(41, { date: "2025-11-20T15:00:00.000Z" }), fixture(42, { date: "2025-11-27T15:00:00.000Z" })],
    3: [fixture(31, { date: "2025-11-01T15:00:00.000Z" }), fixture(32, { date: "2025-11-08T15:00:00.000Z" })]
  };
  const fetchFn = async (url) => {
    calls.push(url);
    if (url.includes("/fixtures/statistics")) return { ok: true, status: 200, json: async () => ({ response: [] }) };
    const page = Number(new URL(url).searchParams.get("page") || 0);
    if (page === 0) {
      return { ok: true, status: 200, json: async () => ({ response: [], paging: { current: 1, total: 4 }, errors: { last: "invalid parameter" } }) };
    }
    return { ok: true, status: 200, json: async () => ({ response: pages[page] || [], paging: { current: page, total: 4 } }) };
  };

  const result = await fetchTeamHistory({
    teamId: 50,
    leagueId: 39,
    season: 2025,
    fetchFn,
    apiKey: "clave-de-prueba",
    maxFixtures: 3,
    fetchedAt: NOW
  });

  assert.equal(result.completed, true);
  assert.equal(result.listRequests, 3, "la lista fallida y las dos últimas páginas");
  assert.deepEqual(result.records.map((record) => record.fixtureId), [42, 41, 32]);
  assert.ok(calls.some((url) => url.includes("page=4")));
  assert.ok(calls.some((url) => url.includes("page=3")));
  assert.ok(!calls.some((url) => url.includes("page=1&")) && !calls.some((url) => url.includes("page=2")), "no se descarga la temporada entera");
});
