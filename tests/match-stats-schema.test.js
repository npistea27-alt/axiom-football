import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeApiStatistics,
  normalizeMatchStats,
  normalizePlayerStats,
  normalizeTeamStats,
  statsCoverage,
  validateTeamStats
} from "../engine/match-stats-schema.js";

test("normaliza estadísticas válidas y anula valores imposibles", () => {
  const stats = normalizeTeamStats({
    corners: 6,
    yellowCards: "2",
    redCards: -1,
    fouls: 99,
    shotsTotal: 12.5,
    shotsOnTarget: 4,
    possession: "54%"
  });

  assert.equal(stats.corners, 6);
  assert.equal(stats.yellowCards, 2);
  assert.equal(stats.redCards, null, "negativo fuera de rango");
  assert.equal(stats.fouls, null, "por encima del máximo");
  assert.equal(stats.shotsTotal, null, "los tiros deben ser enteros");
  assert.equal(stats.shotsOnTarget, 4);
  assert.equal(stats.possession, 54);
  assert.equal(stats.offsides, null, "ausente no se inventa");
});

test("un bloque sin ningún dato válido se descarta", () => {
  assert.equal(normalizeTeamStats({ corners: null, fouls: "n/a" }), null);
  assert.equal(normalizeTeamStats(null), null);
});

test("mapea los tipos de API-Football a campos canónicos", () => {
  const stats = normalizeApiStatistics([
    { type: "Corner Kicks", value: 7 },
    { type: "Yellow Cards", value: 2 },
    { type: "Red Cards", value: 0 },
    { type: "Total Shots", value: 14 },
    { type: "Shots on Goal", value: 5 },
    { type: "Fouls", value: 11 },
    { type: "Offsides", value: 3 },
    { type: "Ball Possession", value: "48%" },
    { type: "Passes %", value: "81%" }
  ]);

  assert.deepEqual(
    {
      corners: stats.corners,
      yellowCards: stats.yellowCards,
      redCards: stats.redCards,
      shotsTotal: stats.shotsTotal,
      shotsOnTarget: stats.shotsOnTarget,
      fouls: stats.fouls,
      offsides: stats.offsides,
      possession: stats.possession
    },
    {
      corners: 7,
      yellowCards: 2,
      redCards: 0,
      shotsTotal: 14,
      shotsOnTarget: 5,
      fouls: 11,
      offsides: 3,
      possession: 48
    }
  );
});

test("normaliza el array de estadísticas de API con los ids de equipo", () => {
  const stats = normalizeMatchStats(
    [
      { team: { id: 10 }, statistics: [{ type: "Corner Kicks", value: 6 }] },
      { team: { id: 20 }, statistics: [{ type: "Corner Kicks", value: 3 }] }
    ],
    { homeTeamId: 10, awayTeamId: 20 }
  );

  assert.equal(stats.home.corners, 6);
  assert.equal(stats.away.corners, 3);
  assert.equal(stats.halves, null);
});

test("normaliza mitades solo cuando existen datos", () => {
  const stats = normalizeMatchStats({
    home: { corners: 6, yellowCards: 2 },
    away: { corners: 4, yellowCards: 3 },
    halves: {
      first: { home: { corners: 3 }, away: { corners: 2 } },
      second: { home: { corners: 3 }, away: { corners: 2 } }
    }
  });

  assert.equal(stats.halves.first.home.corners, 3);
  assert.equal(stats.halves.second.away.corners, 2);

  const withoutHalves = normalizeMatchStats({ home: { corners: 6 }, away: { corners: 4 }, halves: {} });
  assert.equal(withoutHalves.halves, null);
});

test("valida rangos y coherencia de tiros", () => {
  assert.equal(validateTeamStats({ corners: 5 }).valid, true);

  const bad = validateTeamStats({ shotsTotal: 8, shotsOnTarget: 9 });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some((error) => /shotsOnTarget/.test(error)));

  const negative = validateTeamStats({ corners: -1 });
  assert.equal(negative.valid, false);
});

test("normaliza estadísticas de jugador y exige ids", () => {
  assert.equal(normalizePlayerStats({ name: "sin ids" }), null);

  const player = normalizePlayerStats({
    playerId: 77,
    teamId: 10,
    name: "Delantero",
    minutes: 90,
    shotsTotal: 3,
    shotsOnTarget: 2,
    yellowCards: 1
  });

  assert.equal(player.playerId, 77);
  assert.equal(player.shotsTotal, 3);
  assert.equal(player.redCards, 0);
  assert.equal(player.foulsCommitted, 0);
});

test("la cobertura cuenta solo partidos con el dato completo", () => {
  const records = [
    { stats: { home: { corners: 5 }, away: { corners: 4 } } },
    { stats: { home: { corners: 6 }, away: {} } },
    { stats: null },
    {}
  ];

  const coverage = statsCoverage(records, ["corners"]);
  assert.equal(coverage.matches, 4);
  assert.equal(coverage.withStats, 2);
  assert.equal(coverage.complete, 1);
});
