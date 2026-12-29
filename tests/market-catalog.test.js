import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_LINES, applyOdds, evaluateMarkets } from "../engine/market-catalog.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

function referenceAfter(dataset) {
  return new Date(new Date(dataset[dataset.length - 1].date).getTime() + 86400000).toISOString();
}

function family(evaluation, id) {
  return evaluation.families.find((entry) => entry.id === id);
}

test("con estadísticas se evalúan las cinco familias", () => {
  const dataset = buildStatsDataset({ matches: 60 });
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    leagueId: 39,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  assert.deepEqual(
    evaluation.families.map((entry) => entry.id),
    ["RESULT", "CORNERS", "CARDS", "SHOTS", "PLAYERS"]
  );
  for (const id of ["RESULT", "CORNERS", "CARDS", "SHOTS", "PLAYERS"]) {
    assert.ok(family(evaluation, id).summary.available > 0, `${id} sin mercados disponibles`);
  }
  assert.equal(evaluation.summary.insufficient, 0);
});

test("sin estadísticas los mercados quedan explícitamente insuficientes", () => {
  const dataset = buildLeagueDataset({ rounds: 30, dataSource: "REAL" }).records;
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 2,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  const corners = family(evaluation, "CORNERS");
  assert.equal(corners.summary.available, 0);
  assert.match(corners.markets[0].reason, /Datos insuficientes/);
  assert.equal(family(evaluation, "CARDS").summary.available, 0);
  assert.equal(family(evaluation, "SHOTS").summary.available, 0);
  assert.equal(family(evaluation, "PLAYERS").summary.available, 0);
});

test("los goles no se usan como sustituto de corners ni tarjetas", () => {
  const dataset = buildLeagueDataset({ rounds: 30, dataSource: "REAL" }).records;
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 2,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  for (const id of ["CORNERS", "CARDS", "SHOTS"]) {
    for (const market of family(evaluation, id).markets) {
      assert.equal(market.available, false, `${market.id} no debería existir sin su dato`);
      assert.equal(market.probabilities.length, 0);
    }
  }
});

test("las probabilidades son válidas y la cuota justa descuenta la devolución", () => {
  const dataset = buildStatsDataset({ matches: 60 });
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  for (const block of evaluation.families) {
    for (const market of block.markets) {
      if (!market.available) continue;
      if (market.id === "result_double_chance") continue;
      const total = market.probabilities.reduce((acc, entry) => acc + entry.probability, 0) + (market.push || 0);
      assert.ok(Math.abs(total - 1) < 1e-6, `${market.id} suma ${total}`);
      for (const entry of market.probabilities) {
        assert.ok(entry.probability > 0 && entry.probability < 1);
        assert.ok(Math.abs(entry.fairOdds - (1 - entry.push) / entry.probability) < 1e-9);
        assert.ok(Math.abs(entry.probability + entry.push + entry.lose - 1) < 1e-9);
      }
    }
  }
});

test("las mitades solo aparecen cuando hay datos de mitades", () => {
  const withHalves = buildStatsDataset({ matches: 40, withHalves: true });
  const withoutHalves = buildStatsDataset({ matches: 40, withHalves: false });

  const withResult = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(withHalves),
    dataset: withHalves
  });
  const withoutResult = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(withoutHalves),
    dataset: withoutHalves
  });

  assert.ok(family(withResult, "CORNERS").markets.some((market) => market.id.startsWith("corners_1h_") && market.available));
  const blocked = family(withoutResult, "CORNERS").markets.find((market) => market.id === "corners_1h");
  assert.equal(blocked.available, false);
  assert.match(blocked.reason, /por mitad/);
});

test("aplica cuotas del usuario y calcula valor esperado", () => {
  const dataset = buildStatsDataset({ matches: 60 });
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset,
    odds: { "corners_total_9.5": [2.1, 1.8] }
  });

  const market = family(evaluation, "CORNERS").markets.find((entry) => entry.id === "corners_total_9.5");
  assert.ok(market.probabilities.every((entry) => Number.isFinite(entry.expectedValue)));
  assert.ok(Number.isFinite(market.expectedValue));
  assert.equal(market.expectedValue, Math.max(...market.probabilities.map((entry) => entry.expectedValue)));

  const manual = applyOdds(
    evaluateMarkets({ homeTeamId: 1, awayTeamId: 5, referenceDate: referenceAfter(dataset), dataset }),
    { "corners_total_9.5": { "Más de 9.5": 1.01 } }
  );
  const lowOdds = family(manual, "CORNERS").markets.find((entry) => entry.id === "corners_total_9.5");
  assert.ok(lowOdds.expectedValue < 0);
});

test("las líneas son configurables y las inválidas no rompen", () => {
  const dataset = buildStatsDataset({ matches: 40 });
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset,
    lines: { cornersTotal: [7.5], cardsTotal: [2.5] }
  });

  const corners = family(evaluation, "CORNERS").markets.filter((market) => market.id.startsWith("corners_total_"));
  assert.deepEqual(corners.map((market) => market.line), [7.5]);
  assert.deepEqual(DEFAULT_LINES.cornersTotal, [8.5, 9, 9.5, 10.5], "las líneas por defecto no se mutan");

  const invalid = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset,
    lines: { cornersTotal: [7.5] },
    odds: { "corners_total_7.5": ["n/a", null] }
  });
  const market = family(invalid, "CORNERS").markets.find((entry) => entry.id === "corners_total_7.5");
  assert.ok(market.probabilities.every((entry) => entry.userOdds === null));
});

test("los mercados de jugador exigen al menos cinco apariciones", () => {
  const few = buildStatsDataset({ matches: 4, withPlayers: true });
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(few),
    dataset: few
  });
  const players = family(evaluation, "PLAYERS");
  assert.equal(players.summary.available, 0);
  assert.match(players.markets[0].reason, /Datos insuficientes/);
});

test("un dato con media cero no rompe la evaluación", () => {
  const dataset = buildStatsDataset({ matches: 40, withPlayers: true }).map((record) => ({
    ...record,
    stats: {
      ...record.stats,
      home: { ...record.stats.home, offsides: 0 },
      away: { ...record.stats.away, offsides: 0 }
    }
  }));

  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  const offsides = family(evaluation, "SHOTS").markets.find((market) => market.id === "offsides_total");
  assert.equal(offsides.available, false);
  assert.match(offsides.reason, /media observada es cero/);
  assert.ok(family(evaluation, "SHOTS").summary.available > 0, "el resto de tiros sigue evaluándose");
});

test("un jugador sin tiros queda insuficiente y no rompe la familia", () => {
  const dataset = buildStatsDataset({ matches: 40, withPlayers: true }).map((record) => ({
    ...record,
    players: (record.players || []).map((player) =>
      player.playerId === 1001 ? { ...player, shotsTotal: 0, shotsOnTarget: 0 } : player
    )
  }));

  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  const players = family(evaluation, "PLAYERS");
  const blocked = players.markets.find((market) => market.id === "player_1001_shots");
  assert.equal(blocked.available, false);
  assert.match(blocked.reason, /no registra este dato/);
  assert.ok(players.summary.available > 0);
});

test("una muestra con medias cero no rompe el informe", () => {
  const dataset = buildStatsDataset({ matches: 40 }).map((record) => ({
    ...record,
    stats: {
      home: { ...record.stats.home, corners: 0, redCards: 0, yellowCards: 0, fouls: 0, offsides: 0 },
      away: { ...record.stats.away, corners: 0, redCards: 0, yellowCards: 0, fouls: 0, offsides: 0 }
    }
  }));

  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    leagueId: 39,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  const cards = family(evaluation, "CARDS");
  const corners = family(evaluation, "CORNERS");
  assert.equal(cards.summary.available, 0);
  assert.equal(corners.summary.available, 0);
  for (const market of [...cards.markets, ...corners.markets]) {
    assert.equal(market.available, false, `${market.id} no debe publicarse sin muestra`);
    assert.ok(market.reason, `${market.id} debe explicar por qué no se publica`);
  }
});

test("cada mercado de tiros informa la cobertura de su propio dato", () => {
  const records = [];
  for (let index = 0; index < 10; index += 1) {
    records.push({
      fixtureId: 9000 + index,
      date: `2026-01-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
      leagueId: 39,
      season: 2026,
      dataSource: "REAL",
      status: "FT",
      homeTeamId: 1,
      awayTeamId: 2,
      homeGoals: 1,
      awayGoals: 1,
      stats: {
        // sin shotsTotal: solo tiros a puerta y faltas
        home: { shotsOnTarget: 5, fouls: 11 },
        away: { shotsOnTarget: 4, fouls: 12 }
      }
    });
  }

  const catalog = evaluateMarkets({
    records,
    dataset: records,
    homeTeamId: 1,
    awayTeamId: 2,
    referenceDate: "2026-06-01T00:00:00.000Z"
  });
  const shots = catalog.families.find((family) => family.id === "SHOTS");
  const onTarget = shots.markets.find((market) => market.id.startsWith("shots_on_target_"));
  const total = shots.markets.find((market) => market.id === "shots_total");

  assert.equal(total.available, false);
  assert.equal(onTarget.available, true);
  assert.equal(onTarget.sample.matches, 10);
  assert.equal(onTarget.sample.coverage, 1);
  assert.ok(onTarget.confidence.level !== "INSUFICIENTE");
});
