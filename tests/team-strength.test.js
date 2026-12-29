import test from "node:test";
import assert from "node:assert/strict";

import { predictMatchDixonColes } from "../engine/dixon-coles.js";
import { attachOpponentStrength, computeTeamRatings } from "../engine/team-strength.js";
import { createRandom, makeRealMatch as makeMatch } from "./helpers/dataset.js";

const DAY = (n) => `2024-06-${String(n).padStart(2, "0")}T12:00:00.000Z`;
const REFERENCE = "2024-07-01T00:00:00.000Z";

function buildScenario() {
  const fixtures = [
    [1, 2, 3, 0],
    [3, 4, 2, 1],
    [1, 3, 2, 0],
    [2, 4, 1, 1],
    [1, 4, 4, 0],
    [2, 3, 0, 0]
  ];
  const reversed = [
    [2, 1, 0, 2],
    [4, 3, 1, 2],
    [3, 1, 0, 1],
    [4, 2, 1, 1],
    [4, 1, 0, 3],
    [3, 2, 0, 0]
  ];

  const matches = [];
  let id = 1;
  for (const [homeTeamId, awayTeamId, homeGoals, awayGoals] of [...fixtures, ...reversed]) {
    matches.push(
      makeMatch({ id: id++, date: DAY(id), homeTeamId, awayTeamId, homeGoals, awayGoals })
    );
  }
  return matches;
}

test("ordena la fuerza de los equipos según resultados y rivales", () => {
  const ratings = computeTeamRatings(buildScenario(), { referenceDate: REFERENCE });
  const teams = ratings.teams;
  const strongest = Object.values(teams).reduce((best, team) =>
    team.strength > best.strength ? team : best
  );

  assert.equal(ratings.matchesUsed, 12);
  assert.equal(strongest.teamId, "1", "el equipo con mejores resultados debe liderar");
  assert.ok(teams["1"].attack > 1.1);
  assert.ok(teams["1"].defence < 0.8);
  assert.ok(teams["4"].defence > 1.2, "el equipo más goleado debe tener defensa débil");
  assert.ok(ratings.homeFactor >= 1);
});

test("separa rendimiento local y visitante", () => {
  const matches = [
    makeMatch({ id: 1, date: DAY(1), homeTeamId: 1, awayTeamId: 2, homeGoals: 4, awayGoals: 0 }),
    makeMatch({ id: 2, date: DAY(2), homeTeamId: 2, awayTeamId: 1, homeGoals: 3, awayGoals: 0 }),
    makeMatch({ id: 3, date: DAY(3), homeTeamId: 3, awayTeamId: 4, homeGoals: 1, awayGoals: 1 }),
    makeMatch({ id: 4, date: DAY(4), homeTeamId: 4, awayTeamId: 3, homeGoals: 1, awayGoals: 1 })
  ];
  const ratings = computeTeamRatings(matches, { referenceDate: REFERENCE, shrinkage: 0 });

  assert.ok(ratings.teams["1"].attackHome > ratings.teams["1"].attackAway);
});

test("no usa partidos posteriores a la fecha de referencia", () => {
  const matches = buildScenario();
  const ratings = computeTeamRatings(matches, { referenceDate: "2024-06-01T00:00:00.000Z" });

  assert.equal(ratings.matchesUsed, 0);
  assert.deepEqual(ratings.teams, {});
});

test("filtra por liga y descarta datos sintéticos por defecto", () => {
  const matches = [
    makeMatch({ id: 1, date: DAY(1), homeTeamId: 1, awayTeamId: 2, homeGoals: 2, awayGoals: 0 }),
    makeMatch({ id: 2, date: DAY(2), leagueId: 140, homeTeamId: 1, awayTeamId: 3, homeGoals: 1, awayGoals: 1 }),
    makeMatch({
      id: 3,
      date: DAY(3),
      homeTeamId: 1,
      awayTeamId: 4,
      homeGoals: 3,
      awayGoals: 0,
      dataSource: "SYNTHETIC_TEST_FIXTURE"
    })
  ];

  const filtered = computeTeamRatings(matches, { referenceDate: REFERENCE, leagueId: 39 });
  assert.equal(filtered.matchesUsed, 1);
  assert.equal(filtered.ignored.otherLeague, 1);
  assert.equal(filtered.ignored.synthetic, 1);

  const withSynthetic = computeTeamRatings(matches, {
    referenceDate: REFERENCE,
    leagueId: 39,
    includeSynthetic: true
  });
  assert.equal(withSynthetic.matchesUsed, 2);
});

test("la contracción evita extremos con muestras mínimas", () => {
  const matches = [
    makeMatch({ id: 1, date: DAY(1), homeTeamId: 1, awayTeamId: 2, homeGoals: 5, awayGoals: 0 }),
    makeMatch({ id: 2, date: DAY(2), homeTeamId: 2, awayTeamId: 3, homeGoals: 0, awayGoals: 0 }),
    makeMatch({ id: 3, date: DAY(3), homeTeamId: 3, awayTeamId: 1, homeGoals: 0, awayGoals: 0 })
  ];
  const ratings = computeTeamRatings(matches, { referenceDate: REFERENCE, shrinkage: 4 });

  assert.ok(ratings.teams["1"].attack < 2.5, "un solo partido no debe disparar el ataque");
  assert.ok(ratings.teams["1"].attack > ratings.teams["2"].attack);
});

test("attachOpponentStrength propaga la fuerza del rival", () => {
  const ratings = computeTeamRatings(buildScenario(), { referenceDate: REFERENCE });
  const enriched = attachOpponentStrength(
    [
      { date: DAY(1), goalsFor: 2, goalsAgainst: 0, opponentId: 1 },
      { date: DAY(2), goalsFor: 0, goalsAgainst: 1, opponentId: "999" },
      null
    ],
    ratings
  );

  assert.equal(enriched[0].opponentStrength, ratings.teams["1"].strength);
  assert.equal(enriched[1].opponentStrength, 1);
  assert.equal(enriched[2], null);
});

test("rechaza fechas de referencia inválidas", () => {
  assert.throws(() => computeTeamRatings(buildScenario(), { referenceDate: "no-es-fecha" }), /referenceDate inválida/);
  assert.throws(() => computeTeamRatings(buildScenario(), { referenceDate: REFERENCE, halfLifeDays: 0 }), /halfLifeDays/);
});

test("el ajuste por rival mejora el Brier en un torneo sintético", () => {
  const attack = { 1: 1.7, 2: 1.35, 3: 0.95, 4: 0.7 };
  const defence = { 1: 0.8, 2: 0.9, 3: 1.1, 4: 1.25 };
  const random = createRandom(7);
  const poisson = (lambda) => {
    const limit = Math.exp(-lambda);
    let k = 0;
    let p = 1;
    do {
      k += 1;
      p *= random();
    } while (p > limit);
    return k - 1;
  };

  const ids = [1, 2, 3, 4];
  const matches = [];
  let id = 1;
  for (let round = 0; round < 12; round += 1) {
    for (const home of ids) {
      for (const away of ids) {
        if (home === away) continue;
        const date = new Date(Date.UTC(2024, 0, 1) + (round * 7 + id) * 86400000).toISOString();
        matches.push(
          makeMatch({
            id: id++,
            date,
            homeTeamId: home,
            awayTeamId: away,
            homeGoals: poisson(1.35 * attack[home] * defence[away] * 1.12),
            awayGoals: poisson(1.35 * attack[away] * defence[home])
          })
        );
      }
    }
  }
  matches.sort((a, b) => new Date(a.date) - new Date(b.date));

  const rawHistory = new Map();
  const adjustedHistory = new Map();
  const push = (map, teamId, entry) => {
    const key = String(teamId);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entry);
  };

  let brierRaw = 0;
  let brierAdjusted = 0;
  let evaluated = 0;

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const ratings = computeTeamRatings(matches.slice(0, index), {
      referenceDate: match.date,
      includeSynthetic: true
    });

    const rawHome = rawHistory.get(String(match.homeTeamId)) || [];
    const rawAway = rawHistory.get(String(match.awayTeamId)) || [];
    const adjHome = attachOpponentStrength(adjustedHistory.get(String(match.homeTeamId)) || [], ratings);
    const adjAway = attachOpponentStrength(adjustedHistory.get(String(match.awayTeamId)) || [], ratings);

    const raw = predictMatchDixonColes({ homeMatches: rawHome, awayMatches: rawAway, referenceDate: match.date });
    const adjusted = predictMatchDixonColes({ homeMatches: adjHome, awayMatches: adjAway, referenceDate: match.date });

    if (raw.status === "OK" && adjusted.status === "OK") {
      const actual =
        match.homeGoals > match.awayGoals ? [1, 0, 0] : match.homeGoals === match.awayGoals ? [0, 1, 0] : [0, 0, 1];
      const score = (p) =>
        Math.pow(p.homeWin - actual[0], 2) + Math.pow(p.draw - actual[1], 2) + Math.pow(p.awayWin - actual[2], 2);
      brierRaw += score(raw.probabilities);
      brierAdjusted += score(adjusted.probabilities);
      evaluated += 1;
    }

    push(rawHistory, match.homeTeamId, {
      date: match.date,
      goalsFor: match.homeGoals,
      goalsAgainst: match.awayGoals
    });
    push(rawHistory, match.awayTeamId, {
      date: match.date,
      goalsFor: match.awayGoals,
      goalsAgainst: match.homeGoals
    });
    push(adjustedHistory, match.homeTeamId, {
      date: match.date,
      goalsFor: match.homeGoals,
      goalsAgainst: match.awayGoals,
      opponentId: match.awayTeamId
    });
    push(adjustedHistory, match.awayTeamId, {
      date: match.date,
      goalsFor: match.awayGoals,
      goalsAgainst: match.homeGoals,
      opponentId: match.homeTeamId
    });
  }

  assert.ok(evaluated > 100, `predicciones evaluadas: ${evaluated}`);
  assert.ok(
    brierAdjusted / evaluated < brierRaw / evaluated,
    `el ajuste por rival debería reducir el Brier (${(brierAdjusted / evaluated).toFixed(5)} vs ${(brierRaw / evaluated).toFixed(5)})`
  );
});
