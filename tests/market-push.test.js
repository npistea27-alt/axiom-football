import test from "node:test";
import assert from "node:assert/strict";

import {
  expectedValue,
  fairOdds,
  overUnder,
  poissonDistribution
} from "../engine/market-models.js";
import { applyOdds, evaluateMarkets } from "../engine/market-catalog.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

const close = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;

function referenceAfter(dataset) {
  return new Date(new Date(dataset.at(-1).date).getTime() + 86400000).toISOString();
}

function family(evaluation, id) {
  return evaluation.families.find((entry) => entry.id === id);
}

function evaluate(lines = {}) {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: true });
  return evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset,
    lines
  });
}

test("línea entera: ganar, perder y devolución suman 1", () => {
  const result = overUnder(poissonDistribution(9), 9);
  assert.ok(close(result.over + result.under + result.push, 1, 1e-9));
  assert.ok(result.push > 0.05, "una línea entera siempre tiene masa de devolución");
});

test("línea .5 no devuelve nada", () => {
  const result = overUnder(poissonDistribution(9), 9.5);
  assert.equal(result.push, 0);
  assert.ok(close(result.over + result.under, 1, 1e-9));
});

test("cuota justa descuenta la devolución", () => {
  const { over, push } = overUnder(poissonDistribution(9), 9);
  const fair = fairOdds(over, push);
  assert.ok(close(fair, (1 - push) / over));
  assert.ok(fair < 1 / over, "sin descontar la devolución la cuota justa quedaría inflada");
});

test("EV en la cuota justa con devolución es cero", () => {
  const { over, push } = overUnder(poissonDistribution(9), 9);
  const fair = fairOdds(over, push);
  assert.ok(close(expectedValue(over, fair, push), 0, 1e-12));
});

test("EV sin devolución es probabilidad por cuota menos uno", () => {
  assert.ok(close(expectedValue(0.5, 2), 0));
  assert.ok(close(expectedValue(0.5, 2.2), 0.1));
  assert.ok(close(expectedValue(0.3, 3), -0.1));
});

test("EV con devolución descuenta solo la parte que se devuelve", () => {
  assert.ok(close(expectedValue(0.4, 2, 0.2), 0));
  assert.ok(close(expectedValue(0.45, 2, 0.1), 0));
  assert.ok(close(expectedValue(0.5, 1.9, 0.1), 0.05));
  assert.ok(close(expectedValue(0.5, 2, 0.1), 0.1));
});

test("el catálogo no inventa una selección de devolución", () => {
  const evaluation = evaluate({ cornersTotal: [9] });
  const market = family(evaluation, "CORNERS").markets.find((entry) => entry.id === "corners_total_9");
  assert.equal(market.available, true);
  assert.ok(market.push > 0);
  assert.equal(market.probabilities.length, 2);
  assert.equal(market.probabilities.some((selection) => /exacto|push|devoluci/i.test(selection.label)), false);
});

test("cada selección de una línea entera declara ganar, devolver y perder", () => {
  const evaluation = evaluate({ cornersTotal: [9] });
  const market = family(evaluation, "CORNERS").markets.find((entry) => entry.id === "corners_total_9");
  for (const selection of market.probabilities) {
    assert.ok(close(selection.probability + selection.push + selection.lose, 1));
    assert.ok(close(selection.fairOdds, (1 - selection.push) / selection.probability));
  }
  const covered = market.probabilities.reduce((acc, selection) => acc + selection.probability, 0) + market.push;
  assert.ok(close(covered, 1, 1e-9), `ganar + devolver debe cubrir 1 (fue ${covered})`);
});

test("una línea .5 en el catálogo no lleva devolución", () => {
  const evaluation = evaluate();
  const market = family(evaluation, "CORNERS").markets.find((entry) => entry.id === "corners_total_8.5");
  assert.equal(market.push, 0);
  for (const selection of market.probabilities) {
    assert.equal(selection.push, 0);
    assert.ok(close(selection.fairOdds, 1 / selection.probability));
  }
});

test("el hándicap entero trata la devolución como metadato", () => {
  const evaluation = evaluate({ cornersHandicap: [0] });
  const market = family(evaluation, "CORNERS").markets.find((entry) => entry.id === "corners_handicap_0");
  assert.equal(market.available, true);
  assert.ok(market.push > 0);
  assert.equal(market.probabilities.some((selection) => /push|devoluci/i.test(selection.label)), false);
  for (const selection of market.probabilities) {
    assert.ok(close(selection.probability + selection.push + selection.lose, 1));
  }
});

test("applyOdds usa la devolución al calcular el valor esperado", () => {
  const evaluation = evaluate({ cornersTotal: [9] });
  const market = family(evaluation, "CORNERS").markets.find((entry) => entry.id === "corners_total_9");
  const fair = market.probabilities.map((selection) => selection.fairOdds);
  applyOdds(evaluation, { [market.id]: fair });
  for (const selection of market.probabilities) {
    assert.ok(close(selection.expectedValue, 0, 1e-9), `EV ${selection.expectedValue} debería ser 0 en la cuota justa`);
  }
});

test("applyOdds con cuota peor que la justa deja EV negativo en línea entera", () => {
  const evaluation = evaluate({ cornersTotal: [9] });
  const market = family(evaluation, "CORNERS").markets.find((entry) => entry.id === "corners_total_9");
  const selection = market.probabilities[0];
  const worse = (selection.fairOdds * 0.9).toFixed(2);
  applyOdds(evaluation, { [market.id]: [Number(worse), null] });
  assert.ok(market.probabilities[0].expectedValue < 0);
});
