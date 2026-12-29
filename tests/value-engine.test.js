import test from "node:test";
import assert from "node:assert/strict";

import {
  VALUE_DECISIONS,
  computeBookmakerOverround,
  evaluateMarketValue
} from "../engine/value-engine.js";
import {
  ODDS_STATUS,
  assessOddsFreshness,
  normalizeOddsSnapshot,
  removeBookmakerMargin
} from "../engine/odds-provider.js";

test("sin cuota verificable no se calcula valor", () => {
  const result = evaluateMarketValue({ modelProbability: 0.5 });
  assert.equal(result.decision, VALUE_DECISIONS.ODDS_UNAVAILABLE);
  assert.equal(result.expectedValue, null);
  assert.equal(result.fairOdds, 2);
});

test("probabilidades fuera de rango se rechazan", () => {
  for (const probability of [0, 1, -0.1, 1.4, Number.NaN]) {
    const result = evaluateMarketValue({ modelProbability: probability, decimalOdds: 2.5 });
    assert.equal(result.decision, VALUE_DECISIONS.INSUFFICIENT_DATA);
  }
});

test("un modelo no validado nunca aprueba una apuesta", () => {
  const result = evaluateMarketValue({
    modelProbability: 0.5,
    decimalOdds: 2.4,
    sampleQuality: "HIGH",
    isValidated: false
  });
  assert.equal(result.decision, VALUE_DECISIONS.NO_BET);
  assert.ok(result.expectedValue > 0, "el EV puede ser positivo pero no habilita la apuesta");
});

test("un modelo validado con EV suficiente y buena muestra sí detecta valor", () => {
  const result = evaluateMarketValue({
    modelProbability: 0.5,
    decimalOdds: 2.4,
    sampleQuality: "HIGH",
    isValidated: true
  });
  assert.equal(result.decision, VALUE_DECISIONS.VALUE_BET);
  assert.equal(result.expectedValue, 0.2);
  assert.equal(result.fairOdds, 2);
});

test("un EV por debajo del umbral no se aprueba", () => {
  const result = evaluateMarketValue({
    modelProbability: 0.4,
    decimalOdds: 2.4,
    sampleQuality: "HIGH",
    isValidated: true
  });
  assert.equal(result.decision, VALUE_DECISIONS.NO_VALUE);
  assert.ok(result.expectedValue < 0);
});

test("una muestra de calidad LOW impide aprobar aunque haya EV", () => {
  const result = evaluateMarketValue({
    modelProbability: 0.6,
    decimalOdds: 2.5,
    sampleQuality: "LOW",
    isValidated: true
  });
  assert.equal(result.decision, VALUE_DECISIONS.NO_VALUE);
});

test("el umbral de aprobación es el +5 % que anuncia la interfaz", () => {
  const borderline = evaluateMarketValue({
    modelProbability: 0.43,
    decimalOdds: 2.4,
    sampleQuality: "HIGH",
    isValidated: true
  });
  assert.ok(borderline.expectedValue > 0.03 && borderline.expectedValue < 0.05, `EV ${borderline.expectedValue}`);
  assert.equal(borderline.decision, VALUE_DECISIONS.NO_VALUE, "un 3 % no llega al +5 % mostrado en la PWA");

  const enough = evaluateMarketValue({
    modelProbability: 0.45,
    decimalOdds: 2.4,
    sampleQuality: "HIGH",
    isValidated: true
  });
  assert.equal(enough.decision, VALUE_DECISIONS.VALUE_BET);
});

test("la devolución se descuenta de la cuota justa y del valor esperado", () => {
  const result = evaluateMarketValue({
    modelProbability: 0.4,
    decimalOdds: 2,
    push: 0.2,
    sampleQuality: "HIGH",
    isValidated: true
  });
  assert.equal(result.fairOdds, 2, "sin descontar la devolución la cuota justa sería 2.5");
  assert.equal(result.expectedValue, 0);

  const noOdds = evaluateMarketValue({ modelProbability: 0.4, push: 0.2 });
  assert.equal(noOdds.decision, VALUE_DECISIONS.ODDS_UNAVAILABLE);
  assert.equal(noOdds.fairOdds, 2);

  const allRefunded = evaluateMarketValue({ modelProbability: 0.4, decimalOdds: 2, push: 1 });
  assert.equal(allRefunded.decision, VALUE_DECISIONS.INSUFFICIENT_DATA);
  assert.equal(allRefunded.expectedValue, null);
});

test("sin push explícito el 1X2 conserva la fórmula clásica", () => {
  const result = evaluateMarketValue({ modelProbability: 0.5, decimalOdds: 2.2, isValidated: true, sampleQuality: "HIGH" });
  assert.equal(result.fairOdds, 2);
  assert.equal(result.expectedValue, 0.1);
});

test("el overround solo se calcula con cuotas decimales válidas", () => {
  assert.equal(computeBookmakerOverround([1.9, 3.4, 4.2]), 0.0585);
  assert.equal(computeBookmakerOverround([1.0, 3.4]), null);
  assert.equal(computeBookmakerOverround([2.0]), null);
  assert.equal(computeBookmakerOverround([]), null);
});

test("removeBookmakerMargin devuelve probabilidades sin margen que suman 1", () => {
  const result = removeBookmakerMargin([1.9, 3.4, 4.2]);
  assert.equal(result.overround, 0.0585);
  const total = result.fairProbabilities.reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 1) < 1e-3, `suma de probabilidades justas: ${total}`);
});

test("removeBookmakerMargin rechaza cuotas inválidas", () => {
  assert.equal(removeBookmakerMargin([1.9]), null);
  assert.equal(removeBookmakerMargin([1.9, 0.5, 4.2]), null);
  assert.equal(removeBookmakerMargin(null), null);
});

test("la frescura de la cuota distingue disponible, caducada e inválida", () => {
  assert.equal(
    assessOddsFreshness("2024-01-01T00:00:00.000Z", "2024-01-01T00:10:00.000Z").status,
    ODDS_STATUS.AVAILABLE
  );
  assert.equal(
    assessOddsFreshness("2024-01-01T00:00:00.000Z", "2024-01-01T05:00:00.000Z").status,
    ODDS_STATUS.STALE
  );
  assert.equal(
    assessOddsFreshness("2024-01-02T00:00:00.000Z", "2024-01-01T00:00:00.000Z").status,
    ODDS_STATUS.INVALID
  );
  assert.equal(assessOddsFreshness(null, "2024-01-01T00:00:00.000Z").status, ODDS_STATUS.UNAVAILABLE);
});

test("normalizeOddsSnapshot nunca inventa cuotas", () => {
  const withoutSource = normalizeOddsSnapshot({ odds: { home: 1.9, draw: 3.4, away: 4.2 } });
  assert.equal(withoutSource.status, ODDS_STATUS.UNAVAILABLE);
  assert.equal(withoutSource.odds, null);

  const invalid = normalizeOddsSnapshot({
    odds: { home: 1.0, draw: 3.4, away: 4.2 },
    capturedAt: "2024-01-01T00:00:00.000Z",
    source: "test"
  });
  assert.equal(invalid.status, ODDS_STATUS.INVALID);

  const valid = normalizeOddsSnapshot({
    odds: { home: 1.9, draw: 3.4, away: 4.2 },
    capturedAt: "2024-01-01T00:00:00.000Z",
    referenceDate: "2024-01-01T00:10:00.000Z",
    source: "test"
  });
  assert.equal(valid.status, ODDS_STATUS.AVAILABLE);
  assert.equal(valid.margin.overround, 0.0585);
});
