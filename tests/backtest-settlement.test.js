import test from "node:test";
import assert from "node:assert/strict";

import { SETTLEMENT_STATUS, describeMarket, settleMarket } from "../backtest/lib/settlement.js";

const record = {
  fixtureId: 1,
  leagueId: 39,
  season: 2024,
  date: "2024-09-01T12:00:00.000Z",
  homeGoals: 2,
  awayGoals: 1,
  homeGoalsHT: 1,
  awayGoalsHT: 0,
  stats: {
    home: { corners: 7, yellowCards: 2, redCards: 1, shotsTotal: 14, shotsOnTarget: 5, fouls: 12, offsides: null },
    away: { corners: 4, yellowCards: 3, redCards: 0, shotsTotal: 9, shotsOnTarget: 3, fouls: 10, offsides: null },
    halves: null
  }
};

const market = (id, line, labels) => ({ id, line: line ?? null, probabilities: labels.map((label) => ({ label })) });
const won = (settlement) => settlement.selections.map((selection) => selection.won);

test("1X2 liquida por el marcador final", () => {
  const settlement = settleMarket(market("result_1x2", null, ["Local", "Empate", "Visitante"]), record);
  assert.equal(settlement.status, SETTLEMENT_STATUS.SETTLED);
  assert.deepEqual(won(settlement), [1, 0, 0]);
  assert.equal(settlement.outcome, "HOME");
});

test("doble oportunidad liquida cada selección por separado", () => {
  const settlement = settleMarket(
    market("result_double_chance", null, ["Local o empate", "Local o visitante", "Empate o visitante"]),
    record
  );
  assert.deepEqual(won(settlement), [1, 1, 0]);
});

test("empate no acción devuelve la apuesta cuando empatan", () => {
  const draw = { ...record, homeGoals: 1, awayGoals: 1 };
  const settlement = settleMarket(market("result_dnb", null, ["Local", "Visitante"]), draw);
  assert.equal(settlement.status, SETTLEMENT_STATUS.PUSHED);
  assert.deepEqual(won(settlement), [null, null]);
});

test("goles totales: más y menos de línea", () => {
  const over = settleMarket(market("result_ou25", 2.5, ["Más de 2.5", "Menos de 2.5"]), record);
  assert.deepEqual(won(over), [1, 0]);
  const under = settleMarket(market("result_ou_45", 4.5, ["Más de 4.5", "Menos de 4.5"]), record);
  assert.deepEqual(won(under), [0, 1]);
});

test("línea entera exacta devuelve la apuesta", () => {
  const exact = { ...record, homeGoals: 2, awayGoals: 1 };
  const settlement = settleMarket(market("corners_total_11", 11, ["Más de 11", "Menos de 11"]), exact);
  assert.equal(settlement.status, SETTLEMENT_STATUS.PUSHED);
});

test("hándicap de goles con línea entera empata y devuelve la apuesta", () => {
  const push = settleMarket(market("result_ah_m1", -1, ["Local -1", "Visitante +1"]), record);
  assert.equal(push.status, SETTLEMENT_STATUS.PUSHED);

  const home = settleMarket(market("result_ah_1_5", 1.5, ["Local +1.5", "Visitante -1.5"]), record);
  assert.deepEqual(won(home), [1, 0]);

  const away = settleMarket(market("result_ah_m1_5", -1.5, ["Local -1.5", "Visitante +1.5"]), record);
  assert.deepEqual(won(away), [0, 1]);
});

test("ambos marcan y goles por equipo", () => {
  assert.deepEqual(won(settleMarket(market("result_btts", null, ["Sí", "No"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("result_team_home_1.5", 1.5, ["Local más de 1.5", "Local menos de 1.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("result_team_away_2.5", 2.5, ["Visitante más de 2.5", "Visitante menos de 2.5"]), record)), [0, 1]);
});

test("goles por mitad usan el marcador al descanso", () => {
  const first = settleMarket(market("result_1h_ou_05", 0.5, ["Más de 0.5 en 1ª parte", "Menos de 0.5 en 1ª parte"]), record);
  assert.deepEqual(won(first), [1, 0]);
  const second = settleMarket(market("result_2h_ou_05", 0.5, ["Más de 0.5 en 2ª parte", "Menos de 0.5 en 2ª parte"]), record);
  assert.deepEqual(won(second), [1, 0]);
});

test("corners: total, por equipo, hándicap y más corners", () => {
  assert.deepEqual(won(settleMarket(market("corners_total_9.5", 9.5, ["Más de 9.5", "Menos de 9.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("corners_home_5.5", 5.5, ["Más de 5.5", "Menos de 5.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("corners_away_4.5", 4.5, ["Más de 4.5", "Menos de 4.5"]), record)), [0, 1]);

  const handicap = settleMarket(market("corners_handicap_-1.5", -1.5, ["Local -1.5", "Visitante +1.5"]), record);
  assert.deepEqual(won(handicap), [1, 0]);
  const most = settleMarket(market("corners_most", null, ["Local", "Empate", "Visitante"]), record);
  assert.deepEqual(won(most), [1, 0, 0]);
});

test("tarjetas: perfil estándar suma amarillas y rojas", () => {
  assert.deepEqual(won(settleMarket(market("cards_total_5.5", 5.5, ["Más de 5.5", "Menos de 5.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("cards_yellow_4.5", 4.5, ["Más de 4.5", "Menos de 4.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("cards_red_0.5", 0.5, ["Más de 0.5", "Menos de 0.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("cards_home_1.5", 1.5, ["Más de 1.5", "Menos de 1.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("cards_away_2.5", 2.5, ["Más de 2.5", "Menos de 2.5"]), record)), [1, 0]);
});

test("el perfil YELLOW_ONLY ignora las rojas", () => {
  const settlement = settleMarket(market("cards_total_5.5", 5.5, ["Más de 5.5", "Menos de 5.5"]), record, {
    cardProfile: "YELLOW_ONLY"
  });
  // 5 amarillas: menos de 5.5
  assert.deepEqual(won(settlement), [0, 1]);
});

test("tiros, tiros a puerta y faltas", () => {
  assert.deepEqual(won(settleMarket(market("shots_total_20.5", 20.5, ["Más de 20.5", "Menos de 20.5"]), record)), [1, 0]);
  assert.deepEqual(won(settleMarket(market("shots_on_target_8.5", 8.5, ["Más de 8.5", "Menos de 8.5"]), record)), [0, 1]);
  assert.deepEqual(won(settleMarket(market("fouls_total_22.5", 22.5, ["Más de 22.5", "Menos de 22.5"]), record)), [0, 1]);
});

test("sin dato no se liquida: fueras de juego, mitades y jugadores", () => {
  assert.equal(settleMarket(market("offsides_total_3.5", 3.5, ["Más de 3.5", "Menos de 3.5"]), record).status, SETTLEMENT_STATUS.NOT_SETTLEABLE);
  assert.equal(settleMarket(market("corners_1h_3.5", 3.5, ["Más de 3.5", "Menos de 3.5"]), record).status, SETTLEMENT_STATUS.NOT_SETTLEABLE);
  assert.equal(settleMarket(market("cards_2h_1.5", 1.5, ["Más de 1.5", "Menos de 1.5"]), record).status, SETTLEMENT_STATUS.NOT_SETTLEABLE);
  assert.equal(settleMarket(market("player_55_shots_0.5", 0.5, ["Más de 0.5", "Menos de 0.5"]), record).status, SETTLEMENT_STATUS.NOT_SETTLEABLE);
});

test("un mercado desconocido no se liquida a ciegas", () => {
  const settlement = settleMarket(market("mercado_inventado", null, ["A", "B"]), record);
  assert.equal(settlement.status, SETTLEMENT_STATUS.UNKNOWN_MARKET);
});

test("todas las familias publicadas por el motor tienen regla de liquidación", () => {
  const ids = [
    "result_1x2",
    "result_double_chance",
    "result_dnb",
    "result_ou_05",
    "result_ou_15",
    "result_ou_35",
    "result_ou_45",
    "result_ou25",
    "result_btts",
    "result_ah_m1_5",
    "result_ah_m1",
    "result_ah_m0_5",
    "result_ah_0_5",
    "result_ah_1",
    "result_ah_1_5",
    "result_team_home_05",
    "result_team_home_15",
    "result_team_away_05",
    "result_team_away_15",
    "result_1h_ou_05",
    "result_1h_ou_15",
    "result_2h_ou_05",
    "result_2h_ou_15",
    "corners_total_8.5",
    "corners_home_4.5",
    "corners_away_4.5",
    "corners_handicap_-1.5",
    "corners_most",
    "corners_1h_3.5",
    "corners_2h_3.5",
    "cards_total_3.5",
    "cards_yellow_3.5",
    "cards_red_0.5",
    "cards_home_1.5",
    "cards_away_1.5",
    "cards_handicap_-0.5",
    "cards_1h_1.5",
    "cards_2h_1.5",
    "shots_total_20.5",
    "shots_on_target_8.5",
    "fouls_total_20.5",
    "offsides_total_3.5",
    "shots_home_9.5",
    "shots_away_9.5"
  ];
  for (const id of ids) {
    const rule = describeMarket(id);
    assert.notEqual(rule.kind, "UNKNOWN", `${id} sin regla`);
  }
});
