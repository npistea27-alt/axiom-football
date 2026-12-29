import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_LINES,
  compareOdds,
  describeOdds,
  isValidOdds,
  parseOddsLines,
  summarizeOdds
} from "../engine/odds-comparison.js";

const close = (actual, expected, tolerance = 1e-6) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
};

test("valida cuotas y calcula margen y probabilidades sin margen", () => {
  assert.equal(isValidOdds(2.1), true);
  assert.equal(isValidOdds(1.0), false);
  assert.equal(isValidOdds(1001), false);
  assert.equal(isValidOdds(Number.NaN), false);

  const summary = summarizeOdds([2.1, 3.4, 3.6]);
  close(summary.margin, 0.0481, 1e-4);
  close(summary.fair[0] + summary.fair[1] + summary.fair[2], 1, 1e-5);
  assert.equal(summarizeOdds([2.1, 3.4]), null);
});

test("lee lineas con nombre de casa, comas y comentarios", () => {
  const { books, errors } = parseOddsLines(`
# comentario
Pinnacle 2.10 3.40 3.60
Bet365; 2,05; 3,50; 3,70
`);

  assert.deepEqual(errors, []);
  assert.equal(books.length, 2);
  assert.equal(books[0].book, "Pinnacle");
  assert.equal(books[1].odds.home, 2.05);
  assert.ok(books[1].margin > 0);
});

test("rechaza lineas incompletas, cuotas fuera de rango y casas duplicadas", () => {
  const { books, errors } = parseOddsLines(`
Pinnacle 2.10 3.40
Bet365 0.90 3.50 3.70
Pinnacle 2.10 3.40 3.60
Pinnacle 2.00 3.40 3.60
`);

  assert.equal(books.length, 1, "solo la linea valida debe sobrevivir");
  assert.equal(errors.length, 3);
  assert.match(errors[0].reason, /tres cuotas/);
  assert.match(errors[1].reason, /rango/);
  assert.match(errors[2].reason, /duplicada/);
});

test("limita el numero de casas por comparacion", () => {
  const lines = Array.from({ length: MAX_LINES + 2 }, (_, index) => `Casa${index} 2.0 3.4 3.6`).join("\n");
  const { books, errors } = parseOddsLines(lines);
  assert.equal(books.length, MAX_LINES);
  assert.equal(errors.length, 2);
});

test("elige el mejor precio por resultado y calcula el consenso", () => {
  const { books } = parseOddsLines("Pinnacle 2.10 3.40 3.60\nBet365 2.05 3.50 3.70");
  const result = compareOdds(books);

  assert.equal(result.books, 2);
  assert.equal(result.best.home.price, 2.1);
  assert.equal(result.best.home.book, "Pinnacle");
  assert.equal(result.best.draw.price, 3.5);
  assert.equal(result.best.away.book, "Bet365");
  close(result.consensus.home + result.consensus.draw + result.consensus.away, 1, 1e-6);
  assert.equal(result.arb.available, false);
  assert.ok(result.margins.min > 0 && result.margins.max >= result.margins.min);
});

test("detecta arbitraje y reparte el stake", () => {
  const { books } = parseOddsLines("A 3.50 4.50 6.00\nB 3.60 4.60 6.20");
  const result = compareOdds(books);

  assert.equal(result.arb.available, true);
  assert.ok(result.arb.profit > 0.3);
  close(result.arb.stakeSplit.home + result.arb.stakeSplit.draw + result.arb.stakeSplit.away, 1, 1e-3);
  assert.ok(result.warnings.some((w) => /arbitraje/i.test(w)));
});

test("calcula valor esperado frente a las probabilidades del modelo", () => {
  const { books } = parseOddsLines("Pinnacle 2.10 3.40 3.60\nBet365 2.05 3.50 3.70");
  const result = compareOdds(books, { modelProbs: { home: 0.5, draw: 0.25, away: 0.25 } });

  const home = result.value.find((row) => row.market === "home");
  assert.equal(home.label, "1");
  close(home.expectedValue, 0.05, 1e-4);
  close(home.edge, 0.5 - 1 / 2.1, 1e-4);
  close(home.fairOdds, 2, 1e-9);

  const away = result.value.find((row) => row.market === "away");
  assert.equal(away.bestPrice, 3.7);
  close(away.expectedValue, 0.25 * 3.7 - 1, 1e-4);
});

test("sin cuotas no inventa resultados", () => {
  const result = compareOdds([], {});
  assert.equal(result.books, 0);
  assert.equal(result.best, null);
  assert.equal(result.value, null);
  assert.match(describeOdds(result), /Sin cuotas/);
});

test("describeOdds resume la mejor cuota disponible", () => {
  const { books } = parseOddsLines("Pinnacle 2.10 3.40 3.60");
  const text = describeOdds(compareOdds(books));
  assert.match(text, /1 2.1/);
  assert.match(text, /Pinnacle/);
});
