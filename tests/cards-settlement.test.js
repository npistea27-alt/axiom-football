import test from "node:test";
import assert from "node:assert/strict";

import {
  CARD_SETTLEMENT_PROFILES,
  resolveCardSettlement,
  settleCards
} from "../engine/market-models.js";
import { evaluateMarkets } from "../engine/market-catalog.js";
import { validateFamily } from "../engine/family-validation.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

function referenceAfter(dataset) {
  return new Date(new Date(dataset.at(-1).date).getTime() + 86400000).toISOString();
}

function evaluate(cardSettlement, lines = {}) {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  return evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset,
    lines,
    cardSettlement
  });
}

function market(evaluation, id) {
  return evaluation.families.find((family) => family.id === "CARDS").markets.find((entry) => entry.id === id);
}

test("settleCards aplica el perfil declarado", () => {
  const stats = { yellowCards: 2, redCards: 1 };
  assert.equal(settleCards(stats, CARD_SETTLEMENT_PROFILES.STANDARD), 3);
  assert.equal(settleCards(stats, CARD_SETTLEMENT_PROFILES.RED_DOUBLE), 4);
  assert.equal(settleCards(stats, CARD_SETTLEMENT_PROFILES.YELLOW_ONLY), 2);
});

test("una roja ausente cuenta como cero y no rompe el cálculo", () => {
  assert.equal(settleCards({ yellowCards: 2, redCards: null }), 2);
  assert.equal(settleCards({ yellowCards: 2 }), 2);
  assert.equal(settleCards({ redCards: 1 }), null, "sin amarillas no hay dato de tarjetas");
});

test("un perfil desconocido cae en el estándar y queda declarado", () => {
  assert.equal(resolveCardSettlement("NO_EXISTE").id, "STANDARD");
  const evaluation = evaluate("NO_EXISTE");
  assert.equal(evaluation.cardSettlement.applied, "STANDARD");
  assert.equal(evaluation.cardSettlement.fallback, true);
});

test("el perfil elegido se aplica igual al total y a cada equipo", () => {
  const standard = evaluate("STANDARD");
  const redDouble = evaluate("RED_DOUBLE");
  const yellowOnly = evaluate("YELLOW_ONLY");

  const over = (evaluation, id) => market(evaluation, id).probabilities[0].probability;

  assert.ok(over(redDouble, "cards_total_3.5") > over(standard, "cards_total_3.5"));
  assert.ok(over(standard, "cards_total_3.5") > over(yellowOnly, "cards_total_3.5"));
  assert.ok(over(redDouble, "cards_home_1.5") > over(standard, "cards_home_1.5"));
  assert.ok(over(standard, "cards_home_1.5") > over(yellowOnly, "cards_home_1.5"));
  assert.ok(over(redDouble, "cards_away_1.5") > over(yellowOnly, "cards_away_1.5"));
});

test("cada mercado de tarjetas declara su regla de liquidación", () => {
  const evaluation = evaluate("RED_DOUBLE");
  const cards = evaluation.families.find((family) => family.id === "CARDS");
  for (const entry of cards.markets.filter((item) => item.id.startsWith("cards_total") || item.id.startsWith("cards_home"))) {
    assert.equal(entry.settlement.id, "RED_DOUBLE");
    assert.match(entry.label, /roja 2/);
  }
  assert.equal(cards.coverage.settlement.id, "RED_DOUBLE");
});

test("amarillas y rojas se publican como mercados separados, sin mezclar reglas", () => {
  const evaluation = evaluate("STANDARD");
  const yellow = market(evaluation, "cards_yellow_3.5");
  const red = market(evaluation, "cards_red_0.5");
  assert.equal(yellow.settlement.id, "YELLOW_ONLY");
  assert.equal(red.settlement.id, "RED_ONLY");
  assert.notEqual(yellow.probabilities[0].probability, red.probabilities[0].probability);
});

test("la validación por familia respeta el perfil de tarjetas", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const standard = validateFamily({ dataset, family: "CARDS", cardSettlement: "STANDARD" });
  const redDouble = validateFamily({ dataset, family: "CARDS", cardSettlement: "RED_DOUBLE" });

  assert.equal(standard.settlement.id, "STANDARD");
  assert.equal(redDouble.settlement.id, "RED_DOUBLE");
  assert.ok(standard.evaluated > 0);
  assert.ok(redDouble.evaluated > 0);
  assert.notEqual(standard.brier, redDouble.brier, "cambiar la regla debe cambiar la validación");
});

test("sin perfil explícito la validación de tarjetas sigue usando amarillas", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  const legacy = validateFamily({ dataset, family: "CARDS" });
  assert.equal(legacy.settlement, null);
  assert.ok(legacy.evaluated > 0);
});

test("la segunda amarilla se cuenta según lo que trae el archivo, no por heurística", () => {
  const segundaAmarillaComoAmarillaYRoja = { yellowCards: 2, redCards: 1 };
  const segundaAmarillaComoUnaSola = { yellowCards: 2, redCards: 0 };

  assert.equal(settleCards(segundaAmarillaComoAmarillaYRoja, CARD_SETTLEMENT_PROFILES.STANDARD), 3);
  assert.equal(settleCards(segundaAmarillaComoAmarillaYRoja, CARD_SETTLEMENT_PROFILES.RED_DOUBLE), 4);
  assert.equal(settleCards(segundaAmarillaComoAmarillaYRoja, CARD_SETTLEMENT_PROFILES.YELLOW_ONLY), 2);

  assert.equal(settleCards(segundaAmarillaComoUnaSola, CARD_SETTLEMENT_PROFILES.STANDARD), 2);
  assert.equal(settleCards(segundaAmarillaComoUnaSola, CARD_SETTLEMENT_PROFILES.RED_DOUBLE), 2);
  assert.equal(settleCards(segundaAmarillaComoUnaSola, CARD_SETTLEMENT_PROFILES.YELLOW_ONLY), 2);
});

test("mercados y validación aplican el mismo perfil de tarjetas", () => {
  const dataset = buildStatsDataset({ matches: 80, withPlayers: false });
  for (const profile of ["STANDARD", "RED_DOUBLE", "YELLOW_ONLY"]) {
    const evaluation = evaluate(profile);
    const cards = evaluation.families.find((family) => family.id === "CARDS");
    const validation = validateFamily({ dataset, family: "CARDS", cardSettlement: profile });
    assert.equal(evaluation.cardSettlement.applied, profile);
    assert.equal(cards.coverage.settlement.id, profile);
    assert.equal(validation.settlement.id, profile, "la validación debe liquidar con el mismo perfil");
    for (const entry of cards.markets.filter((market) => market.settlement && market.settlement.id === profile)) {
      assert.equal(entry.settlement.id, validation.settlement.id);
    }
  }
});
