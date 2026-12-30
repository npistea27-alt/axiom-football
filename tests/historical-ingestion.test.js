import test from "node:test";
import assert from "node:assert/strict";

import { createMemoryCheckpointStore } from "../engine/checkpoint-store.js";
import { createLedger, ledgerUsed } from "../engine/budget-ledger.js";
import {
  INTERRUPT_REASONS,
  discoverLeagueSeasons,
  fetchHistoricalSeason,
  normalizeApiFixture
} from "../engine/historical-ingestion.js";

const KEY = "test-key";

function apiFixture(id, { season = 2024, status = "FT", home = 10, away = 20, hg = 1, ag = 0, date = "2024-09-01T18:00:00.000Z" } = {}) {
  return {
    fixture: { id, date, status: { short: status } },
    league: { id: 39, season },
    teams: { home: { id: home, name: `H${home}` }, away: { id: away, name: `A${away}` } },
    goals: { home: hg, away: ag }
  };
}

function page(items, { total = 1, results = items.length, status = 200, season = 2024, errors = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return { results, paging: { current: 1, total }, response: items, errors };
    }
  };
}

function scriptedFetch(pages) {
  const calls = [];
  const fetchFn = async (url, options) => {
    calls.push({ url, key: options?.headers?.["x-apisports-key"] });
    const next = pages.shift();
    if (!next) throw new Error("Solicitud inesperada");
    return next;
  };
  return { fetchFn, calls };
}

test("normalizeApiFixture usa goles finales y nombres de equipo", () => {
  const record = normalizeApiFixture(apiFixture(1, { hg: 2, ag: 3 }), { leagueId: 39, season: 2024, fetchedAt: "2025-01-01T00:00:00.000Z" });
  assert.equal(record.fixtureId, 1);
  assert.equal(record.homeGoals, 2);
  assert.equal(record.awayGoals, 3);
  assert.equal(record.homeTeamName, "H10");
  assert.equal(record.dataSource, "REAL");
  assert.equal(record.status, "FT");
});

test("descarga paginada, descarta no finalizados y guarda checkpoint", async () => {
  const store = createMemoryCheckpointStore();
  const { fetchFn, calls } = scriptedFetch([
    page([apiFixture(1), apiFixture(2, { status: "NS" })], { total: 2 }),
    page([apiFixture(3, { home: 30, away: 40 })], { total: 2 })
  ]);
  const ledger = createLedger({ dailyLimit: 10, day: "2026-12-29" });

  const result = await fetchHistoricalSeason({
    leagueId: 39,
    season: 2024,
    fetchFn,
    apiKey: KEY,
    ledger,
    checkpointStore: store,
    checkpointKey: "39-2024"
  });

  assert.equal(result.completed, true);
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.requestsUsed, 2);
  assert.equal(result.checkpoint.rawRecords.length, 2, "el partido NS no entra");
  assert.equal(ledgerUsed(result.ledger), 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.key === KEY));
  assert.ok(calls.every((call) => call.url.includes("page=")));

  const saved = await store.load("39-2024");
  assert.equal(saved.nextPage, 3);
  assert.equal(saved.rawRecords.length, 2);
});

test("reanuda desde el checkpoint sin repetir páginas", async () => {
  const store = createMemoryCheckpointStore({
    initial: {
      "39-2024": {
        nextPage: 2,
        totalPages: 2,
        rawRecords: [normalizeApiFixture(apiFixture(1), { leagueId: 39, season: 2024, fetchedAt: "2025-01-01T00:00:00.000Z" })],
        requestsUsed: 1
      }
    }
  });
  const { fetchFn, calls } = scriptedFetch([page([apiFixture(2)], { total: 2 })]);
  const ledger = createLedger({ dailyLimit: 10, day: "2026-12-29" });

  const result = await fetchHistoricalSeason({
    leagueId: 39,
    season: 2024,
    fetchFn,
    apiKey: KEY,
    ledger,
    checkpointStore: store,
    checkpointKey: "39-2024"
  });

  assert.equal(result.completed, true);
  assert.equal(result.pagesFetched, 1);
  assert.equal(result.requestsUsed, 2);
  assert.equal(result.checkpoint.rawRecords.length, 2);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes("page=2"));
});

test("se detiene al agotar la cuota y conserva el checkpoint", async () => {
  const store = createMemoryCheckpointStore();
  const { fetchFn } = scriptedFetch([page([apiFixture(1)], { total: 5 })]);
  const ledger = createLedger({ dailyLimit: 1, day: "2026-12-29" });

  const result = await fetchHistoricalSeason({
    leagueId: 39,
    season: 2024,
    fetchFn,
    apiKey: KEY,
    ledger,
    checkpointStore: store,
    checkpointKey: "39-2024"
  });

  assert.equal(result.completed, false);
  assert.equal(result.interruptedReason, INTERRUPT_REASONS.QUOTA_EXHAUSTED);
  assert.equal(result.requestsUsed, 1);
  assert.equal((await store.load("39-2024")).nextPage, 2);
});

test("detecta temporada distinta a la solicitada", async () => {
  const { fetchFn } = scriptedFetch([page([apiFixture(1, { season: 2023 })], { total: 1 })]);
  const result = await fetchHistoricalSeason({ leagueId: 39, season: 2024, fetchFn, apiKey: KEY });

  assert.equal(result.completed, false);
  assert.equal(result.interruptedReason, INTERRUPT_REASONS.SEASON_MISMATCH);
  assert.equal(result.apiSeason, 2023);
});

test("detecta ausencia de cobertura", async () => {
  const { fetchFn } = scriptedFetch([page([], { total: 0, results: 0 })]);
  const result = await fetchHistoricalSeason({ leagueId: 39, season: 2024, fetchFn, apiKey: KEY });

  assert.equal(result.completed, false);
  assert.equal(result.interruptedReason, INTERRUPT_REASONS.NO_COVERAGE);
});

test("trata 429 como límite de tasa y 500 como error de API", async () => {
  const limited = scriptedFetch([page([], { status: 429 })]);
  const rate = await fetchHistoricalSeason({ leagueId: 39, season: 2024, fetchFn: limited.fetchFn, apiKey: KEY });
  assert.equal(rate.interruptedReason, INTERRUPT_REASONS.RATE_LIMITED);

  const failing = scriptedFetch([page([], { status: 500 })]);
  const error = await fetchHistoricalSeason({ leagueId: 39, season: 2024, fetchFn: failing.fetchFn, apiKey: KEY });
  assert.equal(error.interruptedReason, INTERRUPT_REASONS.API_ERROR);
  assert.equal(error.status, 500);
});

test("un objeto errors de la API se propaga como API_ERROR", async () => {
  const { fetchFn } = scriptedFetch([page([], { errors: { token: "invalid" } })]);
  const result = await fetchHistoricalSeason({ leagueId: 39, season: 2024, fetchFn, apiKey: KEY });

  assert.equal(result.interruptedReason, INTERRUPT_REASONS.API_ERROR);
  assert.deepEqual(result.errors, { token: "invalid" });
});

test("exige clave y función de fetch", async () => {
  await assert.rejects(() => fetchHistoricalSeason({ leagueId: 39, season: 2024, fetchFn: async () => {} }), /API_FOOTBALL_KEY/);
  await assert.rejects(() => fetchHistoricalSeason({ leagueId: 39, season: 2024, apiKey: KEY }), /fetchFn/);
});

test("discoverLeagueSeasons consume una solicitud del ledger", async () => {
  const fetchFn = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { errors: {}, response: [{ seasons: [{ year: 2024, current: true }] }] };
    }
  });
  const ledger = createLedger({ dailyLimit: 5, day: "2026-12-29" });

  const result = await discoverLeagueSeasons(39, { fetchFn, apiKey: KEY, ledger });

  assert.equal(result.seasons.length, 1);
  assert.equal(ledgerUsed(result.ledger), 1);
});

test("un partido de API-Football declara hora real del kickoff", async () => {
  const { normalizeApiFixture } = await import("../engine/historical-ingestion.js");
  const record = normalizeApiFixture({
    fixture: { id: 99, date: "2025-08-16T18:30:00+00:00", status: { short: "FT" }, venue: {} },
    league: { id: 140, season: 2025 },
    teams: { home: { id: 1, name: "Ath Madrid" }, away: { id: 2, name: "Ath Bilbao" } },
    goals: { home: 2, away: 1, halftime: { home: 1, away: 0 } },
    score: { halftime: { home: 1, away: 0 } }
  });
  assert.equal(record.kickoffPrecision, "time", "la API sí publica hora");
});
