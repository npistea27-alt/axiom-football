import test from "node:test";
import assert from "node:assert/strict";

import { applyOdds, evaluateMarkets } from "../engine/market-catalog.js";
import { expectedValue, fairOdds } from "../engine/market-models.js";
import { validateFamily } from "../engine/family-validation.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

const STAT_FAMILIES = ["CORNERS", "CARDS", "SHOTS", "PLAYERS"];

function referenceAfter(dataset) {
  return new Date(new Date(dataset.at(-1).date).getTime() + 86400000).toISOString();
}

function evaluate(dataset, options = {}) {
  return evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: options.referenceDate || referenceAfter(dataset),
    dataset,
    lines: options.lines || {},
    cardSettlement: options.cardSettlement || "STANDARD"
  });
}

function probabilities(evaluation, familyId) {
  const family = evaluation.families.find((entry) => entry.id === familyId);
  return family.markets.map((market) => [
    market.id,
    market.probabilities.map((selection) => [selection.label, selection.probability, selection.push])
  ]);
}

function withStats(dataset, transform) {
  return dataset.map((record) => ({ ...record, stats: transform({ ...record.stats }) }));
}

test("todo mercado exclusivo reparte exactamente su probabilidad", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: true });
  const evaluation = evaluate(dataset, { lines: { cornersHandicap: [0], cardsTotal: [4] } });

  let checked = 0;
  for (const family of evaluation.families) {
    for (const market of family.markets) {
      if (!market.available || market.exclusive === false) continue;
      const total = market.probabilities.reduce((acc, selection) => acc + selection.probability, 0) + (market.push || 0);
      assert.ok(Math.abs(total - 1) < 1e-9, `${market.id} reparte ${total}`);
      for (const selection of market.probabilities) {
        assert.ok(selection.probability >= 0 && selection.probability <= 1, `${market.id} tiene probabilidad fuera de rango`);
      }
      checked += 1;
    }
  }
  assert.ok(checked > 40, `se revisaron ${checked} mercados`);
});

test("la doble oportunidad se declara no exclusiva porque sus resultados se solapan", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: false });
  const evaluation = evaluate(dataset);
  const doubleChance = evaluation.families
    .find((family) => family.id === "RESULT")
    .markets.find((market) => market.id === "result_double_chance");
  assert.equal(doubleChance.exclusive, false);
  const total = doubleChance.probabilities.reduce((acc, selection) => acc + selection.probability, 0);
  assert.ok(Math.abs(total - 2) < 1e-6);
});

test("cambiar los goles no mueve corners, tarjetas, tiros ni jugadores", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: true });
  const mutated = dataset.map((record) => ({ ...record, homeGoals: 7, awayGoals: 0 }));
  const base = evaluate(dataset);
  const altered = evaluate(mutated);

  for (const family of STAT_FAMILIES) {
    assert.deepEqual(probabilities(altered, family), probabilities(base, family), `${family} no debe depender de los goles`);
  }
  assert.notDeepEqual(probabilities(altered, "RESULT"), probabilities(base, "RESULT"));
});

test("cambiar los corners no mueve tarjetas ni tiros", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: true });
  const mutated = withStats(dataset, (stats) => ({
    ...stats,
    home: { ...stats.home, corners: stats.home.corners + 6 },
    away: { ...stats.away, corners: stats.away.corners + 6 }
  }));
  const base = evaluate(dataset);
  const altered = evaluate(mutated);

  for (const family of ["CARDS", "SHOTS", "PLAYERS"]) {
    assert.deepEqual(probabilities(altered, family), probabilities(base, family), `${family} no debe depender de los corners`);
  }
  assert.notDeepEqual(probabilities(altered, "CORNERS"), probabilities(base, "CORNERS"));
});

test("cambiar las tarjetas no mueve corners ni tiros", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: true });
  const mutated = withStats(dataset, (stats) => ({
    ...stats,
    home: { ...stats.home, yellowCards: stats.home.yellowCards + 5, redCards: 1 },
    away: { ...stats.away, yellowCards: stats.away.yellowCards + 5 }
  }));
  const base = evaluate(dataset);
  const altered = evaluate(mutated);

  for (const family of ["CORNERS", "SHOTS"]) {
    assert.deepEqual(probabilities(altered, family), probabilities(base, family), `${family} no debe depender de las tarjetas`);
  }
  assert.notDeepEqual(probabilities(altered, "CARDS"), probabilities(base, "CARDS"));
});

test("un partido posterior a la referencia no cambia ninguna probabilidad", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: true });
  const referenceDate = dataset[40].date;
  const mutated = dataset.map((record, index) =>
    index >= 40
      ? {
          ...record,
          homeGoals: 9,
          awayGoals: 9,
          stats: {
            ...record.stats,
            home: { ...record.stats.home, corners: 30, yellowCards: 9, shotsTotal: 40 },
            away: { ...record.stats.away, corners: 30, yellowCards: 9, shotsTotal: 40 }
          }
        }
      : record
  );

  const base = evaluate(dataset, { referenceDate });
  const altered = evaluate(mutated, { referenceDate });

  for (const family of ["RESULT", ...STAT_FAMILIES]) {
    assert.deepEqual(probabilities(altered, family), probabilities(base, family), `${family} usó datos posteriores al partido`);
  }
});

test("la validación walk-forward no usa el resultado que intenta predecir", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: false });
  const base = dataset.slice(0, 51);
  const mutated = base.map((record, index) =>
    index === 50
      ? {
          ...record,
          stats: {
            ...record.stats,
            home: { ...record.stats.home, corners: 40 },
            away: { ...record.stats.away, corners: 40 }
          }
        }
      : record
  );

  const original = validateFamily({ dataset: base, family: "CORNERS" });
  const altered = validateFamily({ dataset: mutated, family: "CORNERS" });
  const alteredById = new Map(altered.predictions.map((prediction) => [prediction.fixtureId, prediction.p]));

  assert.ok(original.predictions.length > 0);
  for (const prediction of original.predictions) {
    if (prediction.fixtureId === base[50].fixtureId) continue;
    assert.equal(alteredById.get(prediction.fixtureId), prediction.p, `la predicción de ${prediction.fixtureId} cambió al mutar el futuro`);
  }
});

test("sin estadísticas no hay mercados disponibles ni valor esperado", () => {
  const dataset = buildStatsDataset({ matches: 40, withPlayers: false }).map((record) => ({ ...record, stats: null, players: [] }));
  const evaluation = evaluate(dataset);

  for (const familyId of STAT_FAMILIES) {
    const family = evaluation.families.find((entry) => entry.id === familyId);
    assert.equal(family.summary.available, 0, `${familyId} no debería tener mercados disponibles`);
    for (const market of family.markets) {
      assert.equal(market.available, false);
      assert.ok(market.reason);
    }
  }

  applyOdds(evaluation, { "cards_total_3.5": [2.5, 2.5], "corners_total_8.5": [2.0, 2.0] });
  for (const familyId of STAT_FAMILIES) {
    for (const market of evaluation.families.find((entry) => entry.id === familyId).markets) {
      assert.equal(market.expectedValue, null);
    }
  }
});

test("cobertura baja impide la confianza alta y queda explicada", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: false }).map((record, index) =>
    index % 3 === 0 ? record : { ...record, stats: null }
  );
  const evaluation = evaluate(dataset);
  const corners = evaluation.families.find((entry) => entry.id === "CORNERS");

  assert.ok(corners.summary.available > 0, "con 20 partidos aún hay muestra mínima");
  assert.ok(corners.coverage.coverage < 0.5);
  for (const market of corners.markets.filter((entry) => entry.available)) {
    assert.notEqual(market.confidence.level, "ALTA");
    assert.ok(market.confidence.reasons.some((reason) => /cobertura/i.test(reason)));
  }
});

test("cuota justa y valor esperado usan la misma regla de liquidación", () => {
  const dataset = buildStatsDataset({ matches: 60, withPlayers: true });
  for (const cardSettlement of ["STANDARD", "RED_DOUBLE", "YELLOW_ONLY"]) {
    const evaluation = evaluate(dataset, {
      cardSettlement,
      lines: { cornersTotal: [9], cardsTotal: [4], cornersHandicap: [0] }
    });
    let checked = 0;
    for (const family of evaluation.families) {
      for (const market of family.markets.filter((entry) => entry.available)) {
        for (const selection of market.probabilities) {
          const push = selection.push || 0;
          const label = `${cardSettlement} ${market.id} ${selection.label}`;
          assert.ok(Math.abs(fairOdds(selection.probability, push) - selection.fairOdds) < 1e-12, label);
          assert.ok(
            Math.abs(expectedValue(selection.probability, selection.fairOdds, push)) < 1e-12,
            `el EV en la cuota justa debe ser cero: ${label}`
          );
          checked += 1;
        }
      }
    }
    assert.ok(checked > 20, `se esperaban selecciones que auditar, se revisaron ${checked}`);
  }
});

test("toda abstención declara el motivo concreto de la falta de datos", () => {
  const dataset = buildStatsDataset({ matches: 20, withPlayers: false });
  const evaluation = evaluate(dataset, { cardSettlement: "STANDARD" });
  const unavailable = evaluation.families.flatMap((family) =>
    family.markets.filter((market) => !market.available).map((market) => ({ family: family.id, market }))
  );
  assert.ok(unavailable.length > 0, "el escenario debe producir abstenciones");
  for (const { family, market } of unavailable) {
    assert.equal(typeof market.reason, "string", `${family}/${market.id} sin motivo`);
    assert.ok(market.reason.length > 12, `${family}/${market.id}: motivo demasiado corto`);
    assert.match(market.reason, /insuficiente|no hay|sin /i, `${family}/${market.id}: «${market.reason}»`);
    assert.deepEqual(market.probabilities, [], `${family}/${market.id} no debe publicar probabilidades`);
  }
});
