import test from "node:test";
import assert from "node:assert/strict";

import {
  MIN_MARKET_SAMPLE,
  confidenceFor,
  differenceDistribution,
  expectedValue,
  fairOdds,
  fitCountDistribution,
  handicapProbabilities,
  negativeBinomialDistribution,
  overUnder,
  poissonDistribution,
  recencyWeight,
  shrinkMean,
  teamStatRates,
  threeWayFromCounts
} from "../engine/market-models.js";

const sum = (values) => values.reduce((acc, value) => acc + value, 0);

test("la distribución de Poisson está normalizada", () => {
  for (const lambda of [0.5, 2, 5, 9]) {
    const pmf = poissonDistribution(lambda, 40);
    assert.ok(Math.abs(sum(pmf) - 1) < 1e-9, `lambda=${lambda}`);
  }
});

test("la binomial negativa está normalizada y tiene más varianza", () => {
  const pmf = negativeBinomialDistribution(10, 4, 60);
  assert.ok(Math.abs(sum(pmf) - 1) < 1e-6);
  const mean = pmf.reduce((acc, p, k) => acc + k * p, 0);
  const variance = pmf.reduce((acc, p, k) => acc + p * (k - mean) ** 2, 0);
  assert.ok(variance > mean, "sobredispersión esperada");
});

test("over/under con línea entera contempla el push", () => {
  const pmf = [0, 0, 0, 1, 0, 0];
  const result = overUnder(pmf, 3);
  assert.equal(result.push, 1);
  assert.equal(result.over, 0);
  assert.equal(result.under, 0);

  const half = overUnder(pmf, 2.5);
  assert.equal(half.over, 1);
  assert.equal(half.push, 0);
});

test("la diferencia y el handicap son coherentes", () => {
  const home = poissonDistribution(2, 20);
  const away = poissonDistribution(2, 20);
  const diff = differenceDistribution(home, away);
  assert.ok(Math.abs(sum(diff.pmf) - 1) < 1e-9);

  const handicap = handicapProbabilities(home, away, 0);
  assert.ok(handicap.home > 0.3 && handicap.away > 0.3);
  assert.ok(Math.abs(handicap.home - handicap.away) < 1e-9, "con medias iguales el hándicap 0 es simétrico");

  const symmetric = handicapProbabilities(home, away, 0.5);
  assert.ok(symmetric.home > symmetric.away);
});

test("el mercado de más corners suma uno", () => {
  const threeWay = threeWayFromCounts(poissonDistribution(5, 25), poissonDistribution(4, 25));
  assert.ok(Math.abs(threeWay.home + threeWay.draw + threeWay.away - 1) < 1e-9);
});

test("cuota justa y valor esperado", () => {
  assert.equal(fairOdds(0.5), 2);
  assert.equal(fairOdds(0), null);
  assert.ok(Math.abs(expectedValue(0.55, 2) - 0.1) < 1e-12);
  assert.equal(expectedValue(0.55, 0.9), null);
});

test("el ajuste elige binomial negativa con sobredispersión", () => {
  const overdispersed = [0, 1, 1, 2, 3, 5, 7, 9, 12, 15, 2, 1, 6, 8];
  const fit = fitCountDistribution(overdispersed);
  assert.equal(fit.type, "NEGATIVE_BINOMIAL");
  assert.ok(fit.dispersion > 0);

  const poissonLike = [3, 4, 3, 2, 4, 3, 5, 3, 4, 2, 3, 4, 3, 3];
  assert.equal(fitCountDistribution(poissonLike).type, "POISSON");
});

test("la contracción y el peso por antigüedad funcionan", () => {
  const shrunk = shrinkMean({ values: [10, 10], weights: [1, 1], prior: 2, strength: 2 });
  assert.ok(shrunk.mean < 10 && shrunk.mean > 2);

  const now = Date.now();
  assert.ok(recencyWeight(now, now, 365) === 1);
  assert.ok(recencyWeight(now - 365 * 86400000, now, 365) < 0.51);
});

test("las tasas por equipo excluyen el mismo día y el futuro", () => {
  const records = [
    { date: "2024-01-01T12:00:00.000Z", homeTeamId: 1, awayTeamId: 2, stats: { home: { corners: 10 }, away: { corners: 2 } } },
    { date: "2024-02-01T12:00:00.000Z", homeTeamId: 2, awayTeamId: 1, stats: { home: { corners: 4 }, away: { corners: 6 } } },
    { date: "2024-03-01T12:00:00.000Z", homeTeamId: 1, awayTeamId: 3, stats: { home: { corners: 8 }, away: { corners: 5 } } }
  ];

  const rates = teamStatRates(records, { teamId: 1, field: "corners", beforeDate: "2024-03-01T00:00:00.000Z", prior: 6 });
  assert.equal(rates.matches, 2, "el partido del mismo día queda fuera");
  assert.ok(rates.forMean > 6 && rates.forMean < 9, `forMean=${rates.forMean}`);
  assert.ok(rates.againstMean > 2 && rates.againstMean < 6, `againstMean=${rates.againstMean}`);

  const future = teamStatRates(records, { teamId: 1, field: "corners", beforeDate: "2023-12-01T00:00:00.000Z" });
  assert.equal(future.matches, 0);
  assert.equal(future.forMean, null);
});

test("la confianza es insuficiente con muestra pequeña y alta con muestra amplia", () => {
  const low = confidenceFor({ matches: MIN_MARKET_SAMPLE - 1, dispersion: null, coverage: 0.2 });
  assert.equal(low.level, "INSUFICIENTE");
  assert.ok(low.reasons.length > 0);

  const high = confidenceFor({ matches: 60, dispersion: 5, coverage: 0.95 });
  assert.equal(high.level, "ALTA");

  const medium = confidenceFor({ matches: 15, dispersion: 5, coverage: 0.95 });
  assert.equal(medium.level, "MEDIA");

  const capped = confidenceFor({ matches: 20, dispersion: 5, coverage: 1 });
  assert.equal(capped.level, "MEDIA", "con 20 partidos no se puede declarar confianza alta");
  assert.ok(capped.reasons.some((reason) => /no puede ser ALTA/.test(reason)));
});
