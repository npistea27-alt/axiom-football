import test from "node:test";
import assert from "node:assert/strict";

import {
  MANUAL_MAX_GOALS,
  MAX_LEAGUE_LENGTH,
  MAX_LAMBDA,
  MIN_LAMBDA,
  buildScoreMatrix,
  estimateExpectedGoals,
  normalizeLeague,
  poissonPmf,
  runManualAnalysis,
  summarizeScoreMatrix
} from "../engine/manual-model.js";

const TYPICAL_INPUT = {
  home: "Arsenal",
  away: "Chelsea",
  homeFor: "1.80",
  homeAgainst: "0.90",
  awayFor: "1.40",
  awayAgainst: "1.30",
  sample: "5",
  league: "Premier League"
};

const EXTREME_INPUT = {
  home: "Equipo A",
  away: "Equipo B",
  homeFor: "8",
  homeAgainst: "0",
  awayFor: "0",
  awayAgainst: "8",
  sample: "30",
  league: ""
};

function assertClose(actual, expected, epsilon = 1e-12, label = "") {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label} esperado ${expected}, recibido ${actual} (tolerancia ${epsilon})`
  );
}

test("poissonPmf cubre toda la masa de una distribución de Poisson", () => {
  for (const lambda of [MIN_LAMBDA, 0.8, 1.35, 2.5, MAX_LAMBDA]) {
    const total = Array.from({ length: 61 }, (_, goals) => poissonPmf(goals, lambda)).reduce(
      (sum, value) => sum + value,
      0
    );
    assertClose(total, 1, 1e-9, `suma Poisson lambda=${lambda}`);
  }
});

test("poissonPmf rechaza entradas no válidas", () => {
  assert.equal(poissonPmf(-1, 1.5), 0);
  assert.equal(poissonPmf(1.5, 1.5), 0);
  assert.equal(poissonPmf(0, 0), 1);
  assert.equal(poissonPmf(3, 0), 0);
});

test("estimateExpectedGoals respeta los límites y la regresión al promedio base", () => {
  const { lambdaHome, lambdaAway } = estimateExpectedGoals({
    homeFor: 8,
    homeAgainst: 0,
    awayFor: 0,
    awayAgainst: 8,
    sample: 30
  });
  assert.ok(lambdaHome <= MAX_LAMBDA && lambdaHome >= MIN_LAMBDA);
  assert.ok(lambdaAway <= MAX_LAMBDA && lambdaAway >= MIN_LAMBDA);

  const neutral = estimateExpectedGoals({
    homeFor: 1.35,
    homeAgainst: 1.1,
    awayFor: 1.1,
    awayAgainst: 1.35,
    sample: 1
  });
  assert.ok(neutral.lambdaHome > 0 && neutral.lambdaAway > 0);
});

test("buildScoreMatrix reporta una masa residual despreciable", () => {
  const matrix = buildScoreMatrix(MAX_LAMBDA, MAX_LAMBDA);
  assert.equal(matrix.cells.length, (MANUAL_MAX_GOALS + 1) ** 2);
  assertClose(matrix.totalMass + matrix.residualMass, 1, 1e-12, "masa total + residual");
  assert.ok(matrix.residualMass < 1e-4, `residual demasiado alto: ${matrix.residualMass}`);
});

test("summarizeScoreMatrix normaliza la matriz y produce mercados coherentes", () => {
  const { markets } = summarizeScoreMatrix(buildScoreMatrix(1.6, 1.1));

  assertClose(markets.homeWin + markets.draw + markets.awayWin, 1, 1e-12, "1X2");
  assertClose(markets.doubleChance1X + markets.doubleChance12 + markets.doubleChanceX2, 2, 1e-12, "dobles oportunidades");
  assertClose(markets.over05 + markets.under05, 1, 1e-12, "OU0.5");
  assertClose(markets.over15 + markets.under15, 1, 1e-12, "OU1.5");
  assertClose(markets.over25 + markets.under25, 1, 1e-12, "OU2.5");
  assertClose(markets.over35 + markets.under35, 1, 1e-12, "OU3.5");
  assertClose(markets.bttsYes + markets.bttsNo, 1, 1e-12, "BTTS");

  assertClose(markets.doubleChance1X, markets.homeWin + markets.draw, 1e-12, "DC 1X");
  assertClose(markets.doubleChance12, markets.homeWin + markets.awayWin, 1e-12, "DC 12");
  assertClose(markets.doubleChanceX2, markets.draw + markets.awayWin, 1e-12, "DC X2");

  assert.ok(markets.over05 > markets.over15);
  assert.ok(markets.over15 > markets.over25);
  assert.ok(markets.over25 > markets.over35);
});

test("runManualAnalysis normaliza 1X2, totales y BTTS en un caso típico", () => {
  const result = runManualAnalysis(TYPICAL_INPUT);
  const { markets } = result;

  assertClose(markets.homeWin + markets.draw + markets.awayWin, 1, 1e-12, "1X2 típico");
  assertClose(markets.over25 + markets.under25, 1, 1e-12, "OU2.5 típico");
  assertClose(markets.bttsYes + markets.bttsNo, 1, 1e-12, "BTTS típico");
  assert.equal(result.league, "Premier League");
  assert.equal(result.sample, 5);
  assert.equal(result.topScores.length, 3);
  assert.ok(result.best.probability >= 1 / 3 - 1e-12);
});

test("regresión: un partido de muchos goles ya no pierde masa de probabilidad", () => {
  const result = runManualAnalysis(EXTREME_INPUT);
  const { markets } = result;

  // Antes de la corrección la rejilla 0..8 sin renormalizar devolvía 0.9597.
  assertClose(markets.homeWin + markets.draw + markets.awayWin, 1, 1e-12, "1X2 extremo");
  assertClose(markets.over25 + markets.under25, 1, 1e-12, "OU2.5 extremo");
  assertClose(markets.bttsYes + markets.bttsNo, 1, 1e-12, "BTTS extremo");
  assert.ok(result.residualMass < 1e-4);
});

test("el campo league ausente no rompe el cálculo", () => {
  const { league: _ignored, ...withoutLeague } = TYPICAL_INPUT;
  const result = runManualAnalysis(withoutLeague);
  assert.equal(result.league, "");
  assert.ok(Number.isFinite(result.lambdaHome));
});

test("los topScores están ordenados de mayor a menor probabilidad", () => {
  const result = runManualAnalysis(TYPICAL_INPUT);
  const probabilities = result.topScores.map((entry) => entry.probability);
  const sorted = [...probabilities].sort((a, b) => b - a);
  assert.deepEqual(probabilities, sorted);
});

test("rechaza entradas inválidas con un mensaje explícito", () => {
  const cases = [
    [{ ...TYPICAL_INPUT, home: "" }, /Revisa nombres/],
    [{ ...TYPICAL_INPUT, away: "" }, /Revisa nombres/],
    [{ ...TYPICAL_INPUT, away: "arsenal" }, /equipos deben ser distintos/],
    [{ ...TYPICAL_INPUT, away: "Arsénál" }, /equipos deben ser distintos/],
    [{ ...TYPICAL_INPUT, sample: "0" }, /Revisa nombres/],
    [{ ...TYPICAL_INPUT, sample: "31" }, /Revisa nombres/],
    [{ ...TYPICAL_INPUT, homeFor: "9" }, /Revisa nombres/],
    [{ ...TYPICAL_INPUT, awayAgainst: "-1" }, /Revisa nombres/],
    [{ ...TYPICAL_INPUT, homeFor: "abc" }, /Revisa nombres/]
  ];

  for (const [input, pattern] of cases) {
    assert.throws(() => runManualAnalysis(input), pattern);
  }
});

test("normalizeLeague descarta valores ausentes o inválidos", () => {
  for (const value of [undefined, null, "", "   ", {}, [], true, false, Number.NaN, Infinity]) {
    assert.equal(normalizeLeague(value), "", `valor inválido aceptado: ${String(value)}`);
  }
});

test("normalizeLeague conserva ids numéricos y limpia texto", () => {
  assert.equal(normalizeLeague(39), "39");
  assert.equal(normalizeLeague(0), "0");
  assert.equal(normalizeLeague("  Premier   League  "), "Premier League");
  assert.equal(normalizeLeague("Liga\u0000BetPlay"), "Liga BetPlay");
  assert.equal(normalizeLeague("x".repeat(200)).length, MAX_LEAGUE_LENGTH);
});

test("runManualAnalysis sanea la competición sin alterar el cálculo", () => {
  const invalid = runManualAnalysis({ ...TYPICAL_INPUT, league: { name: "Premier League" } });
  assert.equal(invalid.league, "");
  assert.equal(invalid.markets.homeWin, runManualAnalysis(TYPICAL_INPUT).markets.homeWin);

  const missing = runManualAnalysis({ ...TYPICAL_INPUT, league: undefined });
  assert.equal(missing.league, "");
});
