import test from "node:test";
import assert from "node:assert/strict";

import { evaluateMarkets } from "../engine/market-catalog.js";
import { buildLeagueDataset } from "./helpers/dataset.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

function family(evaluation, id) {
  return evaluation.families.find((entry) => entry.id === id);
}

function reasonFor(evaluation, familyId) {
  return family(evaluation, familyId).markets[0].reason || "";
}

function referenceAfter(dataset, extraDays = 3) {
  const last = dataset.reduce((max, record) => {
    const ms = new Date(record.date).getTime();
    return Number.isFinite(ms) && ms > max ? ms : max;
  }, 0);
  return new Date(last + extraDays * 86400000).toISOString();
}

/** Añade un partido con equipos sin historial. La fecha del partido es la
 * referencia: así el propio partido queda fuera de las tasas por equipo. */
function withMatchWithoutHistory(dataset, { homeTeamId = 1, awayTeamId = 999 } = {}) {
  const template = dataset[dataset.length - 1];
  const date = new Date(new Date(template.date).getTime() + 2 * 86400000).toISOString();
  const records = [
    ...dataset,
    {
      ...template,
      fixtureId: 99001,
      date,
      homeTeamId,
      awayTeamId,
      homeGoals: 1,
      awayGoals: 1
    }
  ];
  return { records, referenceDate: date };
}

test("sin historial del visitante el motivo lo dice y no culpa a la liga", () => {
  const { records, referenceDate } = withMatchWithoutHistory(buildStatsDataset({ matches: 40 }));
  const evaluation = evaluateMarkets({ homeTeamId: 1, awayTeamId: 999, referenceDate, dataset: records });

  const corners = reasonFor(evaluation, "CORNERS");
  const cards = reasonFor(evaluation, "CARDS");

  assert.match(corners, /Sin historial de corners del equipo visitante/);
  assert.match(cards, /Sin historial de tarjetas del equipo visitante/);
  for (const reason of [corners, cards]) {
    assert.ok(!/Datos insuficientes: \d+ partidos/.test(reason), `motivo engañoso: ${reason}`);
  }
});

test("sin historial del local también se identifica el lado", () => {
  const { records, referenceDate } = withMatchWithoutHistory(buildStatsDataset({ matches: 40 }), {
    homeTeamId: 999,
    awayTeamId: 1
  });
  const evaluation = evaluateMarkets({ homeTeamId: 999, awayTeamId: 1, referenceDate, dataset: records });

  assert.match(reasonFor(evaluation, "CORNERS"), /equipo local/);
  assert.match(reasonFor(evaluation, "CARDS"), /equipo local/);
});

test("si faltan los dos historiales se nombran ambos", () => {
  const { records, referenceDate } = withMatchWithoutHistory(buildStatsDataset({ matches: 40 }), {
    homeTeamId: 998,
    awayTeamId: 999
  });
  const evaluation = evaluateMarkets({ homeTeamId: 998, awayTeamId: 999, referenceDate, dataset: records });

  assert.match(reasonFor(evaluation, "CORNERS"), /equipo local y visitante/);
  assert.match(reasonFor(evaluation, "CARDS"), /equipo local y visitante/);
});

test("si la liga no publica el dato el motivo sigue siendo de muestra", () => {
  const dataset = buildLeagueDataset({ rounds: 30, dataSource: "REAL" }).records;
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 2,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  assert.match(reasonFor(evaluation, "CORNERS"), /Datos insuficientes: 0 partidos con corners \(mínimo 8\)/);
  assert.match(reasonFor(evaluation, "CARDS"), /Datos insuficientes: 0 partidos con tarjetas \(mínimo 8\)/);
});

test("los mercados de corners y tarjetas siguen disponibles con historial completo", () => {
  const dataset = buildStatsDataset({ matches: 40 });
  const evaluation = evaluateMarkets({
    homeTeamId: 1,
    awayTeamId: 5,
    referenceDate: referenceAfter(dataset),
    dataset
  });

  assert.ok(family(evaluation, "CORNERS").summary.available > 0);
  assert.ok(family(evaluation, "CARDS").summary.available > 0);
});
