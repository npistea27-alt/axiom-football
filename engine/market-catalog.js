/**
 * AXIOM FOOTBALL — Catálogo de mercados estadísticos.
 *
 * Cada familia (resultado, corners, tarjetas, tiros/estadísticas, jugadores)
 * se evalúa con su propio modelo y su propia muestra. Si un mercado no tiene
 * datos suficientes se devuelve `available: false` con el motivo; nunca se
 * fabrica una probabilidad a partir de otra familia.
 */

import { handicapFromMatrix, predictMatchDixonColes, teamGoalsFromMatrix, totalFromMatrix } from "./dixon-coles.js";
import { getMatchHistoryInputs } from "./historical-store.js";
import { statsCoverage } from "./match-stats-schema.js";
import {
  CARD_SETTLEMENT_PROFILES,
  MIN_MARKET_SAMPLE,
  confidenceFor,
  expectedValue,
  fairOdds,
  fitCountDistribution,
  handicapProbabilities,
  negativeBinomialDistribution,
  overUnder,
  poissonDistribution,
  recencyWeight,
  resolveCardSettlement,
  settleCards,
  shrinkMean,
  teamStatRates,
  threeWayFromCounts
} from "./market-models.js";

export const MARKET_FAMILIES = Object.freeze([
  { id: "RESULT", label: "Resultado y goles" },
  { id: "CORNERS", label: "Corners" },
  { id: "CARDS", label: "Tarjetas" },
  { id: "SHOTS", label: "Tiros y estadísticas" },
  { id: "PLAYERS", label: "Jugadores" }
]);

export const PROVENANCE_MODES = Object.freeze({
  REAL: "REAL",
  TEST: "TEST"
});

export const MIXED_POLICY = Object.freeze({
  BLOCK: "BLOCK",
  EXCLUDE: "EXCLUDE"
});

export const REAL_DECLARED_LABEL = "Datos reales declarados (no verificados)";
export const TEST_MODE_LABEL = "Modo de pruebas: incluye datos sintéticos";
export const MIXED_BLOCKED_LABEL = "Conjunto mixto bloqueado";

function sourceOf(record) {
  const value = record?.dataSource ?? record?.source ?? null;
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Separa por procedencia declarada. Un registro sin etiqueta no es real:
 * cuenta como no real y nunca entra en el modo de análisis real.
 */
export function splitByProvenance(dataset) {
  const list = Array.isArray(dataset) ? dataset : [];
  const real = [];
  const synthetic = [];
  const unlabelled = [];
  for (const record of list) {
    const source = sourceOf(record);
    if (source === "REAL") real.push(record);
    else if (source) synthetic.push(record);
    else unlabelled.push(record);
  }
  return { real, synthetic, unlabelled, total: list.length, nonReal: synthetic.length + unlabelled.length };
}

function mixedReason(nonReal, real) {
  return `Conjunto mixto: ${nonReal} registros no reales junto a ${real} reales. Excluye los sintéticos (o impórtalos aparte) para publicar probabilidades.`;
}

function blockFamilies(families, reason) {
  for (const family of families) {
    family.markets = family.markets.map((market) => ({
      ...market,
      available: false,
      probabilities: null,
      reason,
      blocked: true,
      userOdds: null
    }));
    family.summary = { available: 0, total: family.markets.length, insufficient: family.markets.length };
  }
}

export const DEFAULT_LINES = Object.freeze({
  cornersTotal: [8.5, 9, 9.5, 10.5],
  cornersTeam: [4.5, 5.5],
  cornersFirstHalf: [3.5, 4.5, 5.5],
  cornersHandicap: [-1.5, -0.5, 0.5, 1.5],
  cardsTotal: [3.5, 4, 4.5, 5.5],
  cardsTeam: [1.5, 2.5],
  cardsFirstHalf: [1.5, 2.5],
  cardsHandicap: [-1.5, -0.5, 0.5, 1.5],
  yellowsTotal: [3.5, 4.5],
  redsTotal: [0.5],
  shotsTotal: [20.5, 22.5, 24.5],
  shotsOnTarget: [8.5, 9.5, 10.5],
  shotsTeam: [9.5, 10.5],
  foulsTotal: [20.5, 22.5],
  offsidesTotal: [3.5, 4.5],
  playerShots: [0.5, 1.5],
  playerShotsOnTarget: [0.5],
  playerCards: [0.5],
  playerFouls: [0.5]
});

function before(records, referenceDate) {
  const refMs = new Date(referenceDate).getTime();
  if (!Number.isFinite(refMs)) return [];
  return (Array.isArray(records) ? records : []).filter((record) => {
    const ms = new Date(record?.date).getTime();
    return Number.isFinite(ms) && ms < refMs;
  });
}

function mean(values) {
  const list = (Array.isArray(values) ? values : []).filter((value) => Number.isFinite(value));
  if (list.length === 0) return null;
  return list.reduce((acc, value) => acc + value, 0) / list.length;
}

function pairValues(records, pick) {
  const home = [];
  const away = [];
  const total = [];
  for (const record of records) {
    const h = pick(record, "home");
    const a = pick(record, "away");
    if (Number.isFinite(h)) home.push(h);
    if (Number.isFinite(a)) away.push(a);
    if (Number.isFinite(h) && Number.isFinite(a)) total.push(h + a);
  }
  return { home, away, total };
}

function distributionFor(values, mean) {
  const fit = fitCountDistribution(values);
  const expected = Number.isFinite(mean) ? mean : fit.mean;
  if (!Number.isFinite(expected) || expected <= 0) return null;
  const pmf = fit.type === "NEGATIVE_BINOMIAL"
    ? negativeBinomialDistribution(expected, fit.dispersion)
    : poissonDistribution(expected);
  return { type: fit.type, mean: expected, dispersion: fit.dispersion, pmf };
}

function marketEntry({
  id,
  family,
  label,
  probabilities,
  sample,
  model,
  confidence,
  reason = null,
  line = null,
  push = null,
  settlement = null,
  exclusive = true
}) {
  const base = {
    id,
    family,
    label,
    line,
    sample,
    settlement,
    exclusive,
    push: Number.isFinite(push) ? push : null,
    userOdds: null,
    expectedValue: null,
    validation: { status: "NO_VALIDADO", note: "Sin validación fuera de muestra para esta familia." }
  };

  if (!probabilities || probabilities.length === 0) {
    return {
      ...base,
      available: false,
      reason: reason || "Datos insuficientes.",
      probabilities: [],
      model: model || "NONE",
      confidence: confidence || { level: "INSUFICIENTE", score: 0, reasons: [reason || "Datos insuficientes."] }
    };
  }

  const selections = probabilities.map((entry) => {
    const win = Math.min(1, Math.max(0, Number(entry.probability) || 0));
    const refund = Math.min(1, Math.max(0, Number.isFinite(entry.push) ? entry.push : 0));
    return {
      label: entry.label,
      probability: win,
      push: refund,
      lose: Math.max(0, 1 - win - refund),
      fairOdds: fairOdds(win, refund)
    };
  });

  return {
    ...base,
    available: true,
    reason: null,
    probabilities: selections,
    push: Number.isFinite(push) ? push : selections[0]?.push ?? 0,
    model,
    confidence
  };
}

function overUnderMarket({ id, family, label, line, pmf, sample, model, confidence, settlement = null }) {
  const result = overUnder(pmf, line);
  if (!result) {
    return marketEntry({ id, family, label, line, probabilities: null, sample, model, confidence, settlement });
  }
  const entries = [];
  if (result.over > 0) entries.push({ label: `Más de ${line}`, probability: result.over, push: result.push });
  if (result.under > 0) entries.push({ label: `Menos de ${line}`, probability: result.under, push: result.push });
  return marketEntry({ id, family, label, line, probabilities: entries, sample, model, confidence, push: result.push, settlement });
}

function coverageRatio(coverage) {
  if (!coverage.matches) return 0;
  return coverage.complete / coverage.matches;
}

function familyBlock({ family, label, markets, coverage }) {
  const available = markets.filter((market) => market.available).length;
  return {
    id: family,
    label,
    coverage,
    markets,
    summary: { available, total: markets.length, insufficient: markets.length - available }
  };
}

/** Resultado y goles a partir del modelo Dixon-Coles ya existente. */
function resultFamily({ dataset, homeTeamId, awayTeamId, leagueId, referenceDate }) {
  const inputs = getMatchHistoryInputs(dataset, { homeTeamId, awayTeamId, leagueId, referenceDate });
  const prediction = predictMatchDixonColes({
    homeMatches: inputs.homeMatches,
    awayMatches: inputs.awayMatches,
    referenceDate
  });
  const sample = {
    home: inputs.homeMatches.length,
    away: inputs.awayMatches.length,
    coverage: 1
  };
  const confidence = confidenceFor({
    matches: Math.min(sample.home, sample.away),
    dispersion: null,
    coverage: 1
  });

  if (!prediction?.probabilities) {
    return familyBlock({
      family: "RESULT",
      label: "Resultado y goles",
      coverage: sample,
      markets: [
        marketEntry({
          id: "result_1x2",
          family: "RESULT",
          label: "Resultado final (1X2)",
          probabilities: null,
          sample,
          reason: prediction?.reason || "Muestra insuficiente de partidos de goles.",
          confidence
        })
      ]
    });
  }

  const p = prediction.probabilities;
  const threeWay = [
    { label: "Local", probability: p.homeWin },
    { label: "Empate", probability: p.draw },
    { label: "Visitante", probability: p.awayWin }
  ];
  const doubleChance = [
    { label: "Local o empate", probability: p.homeWin + p.draw },
    { label: "Local o visitante", probability: p.homeWin + p.awayWin },
    { label: "Empate o visitante", probability: p.draw + p.awayWin }
  ];

  const markets = [
    marketEntry({ id: "result_1x2", family: "RESULT", label: "Resultado final (1X2)", probabilities: threeWay, sample, model: "DIXON_COLES", confidence }),
    marketEntry({ id: "result_double_chance", family: "RESULT", label: "Doble oportunidad", probabilities: doubleChance, sample, model: "DIXON_COLES", confidence, exclusive: false }),
    // Empate no acción: el empate devuelve la apuesta, así que va como `push`
    // y no como selección (win + push = 1 en cada selección).
    marketEntry({
      id: "result_dnb",
      family: "RESULT",
      label: "Empate no acción",
      probabilities: [
        { label: "Local", probability: p.homeWin, push: p.draw },
        { label: "Visitante", probability: p.awayWin, push: p.draw }
      ],
      sample,
      model: "DIXON_COLES",
      confidence,
      push: p.draw
    })
  ];

  for (const line of [0.5, 1.5, 3.5, 4.5]) {
    const over = totalFromMatrix(prediction.matrix, line).win;
    markets.push(
      marketEntry({
        id: `result_ou_${String(line).replace(".", "")}`,
        family: "RESULT",
        label: `Goles totales ${line}`,
        line,
        sample,
        model: "DIXON_COLES",
        confidence,
        probabilities: [
          { label: `Más de ${line}`, probability: over },
          { label: `Menos de ${line}`, probability: 1 - over }
        ]
      })
    );
  }

  if (Number.isFinite(p.over25)) {
    markets.push(
      marketEntry({
        id: "result_ou25",
        family: "RESULT",
        label: "Goles totales",
        line: 2.5,
        sample,
        model: "DIXON_COLES",
        confidence,
        probabilities: [
          { label: "Más de 2.5", probability: p.over25 },
          { label: "Menos de 2.5", probability: p.under25 }
        ]
      })
    );
  }
  if (Number.isFinite(p.bttsYes)) {
    markets.push(
      marketEntry({
        id: "result_btts",
        family: "RESULT",
        label: "Ambos equipos marcan",
        sample,
        model: "DIXON_COLES",
        confidence,
        probabilities: [
          { label: "Sí", probability: p.bttsYes },
          { label: "No", probability: p.bttsNo ?? 1 - p.bttsYes }
        ]
      })
    );
  }

  // Hándicap asiático de goles: `line` se suma al local. En líneas enteras el
  // empate exacto devuelve la apuesta y se informa como `push`, no como selección.
  for (const line of [-1.5, -1, -0.5, 0.5, 1, 1.5]) {
    const home = handicapFromMatrix(prediction.matrix, line);
    const awayWin = Math.max(0, 1 - home.win - home.push);
    markets.push(
      marketEntry({
        id: `result_ah_${String(line).replace(".", "_").replace("-", "m")}`,
        family: "RESULT",
        label: `Hándicap de goles ${line > 0 ? "+" : ""}${line}`,
        line,
        sample,
        model: "DIXON_COLES",
        confidence,
        push: home.push,
        probabilities: [
          { label: `Local ${line > 0 ? "+" : ""}${line}`, probability: home.win },
          { label: `Visitante ${-line > 0 ? "+" : ""}${-line}`, probability: awayWin }
        ]
      })
    );
  }

  // Goles por equipo: se leen de los marginales de la misma matriz.
  for (const [side, label] of [["home", "Local"], ["away", "Visitante"]]) {
    for (const line of [0.5, 1.5]) {
      const over = teamGoalsFromMatrix(prediction.matrix, side, line).win;
      markets.push(
        marketEntry({
          id: `result_team_${side}_${String(line).replace(".", "")}`,
          family: "RESULT",
          label: `${label}: goles ${line}`,
          line,
          sample,
          model: "DIXON_COLES",
          confidence,
          probabilities: [
            { label: `${label} más de ${line}`, probability: over },
            { label: `${label} menos de ${line}`, probability: 1 - over }
          ]
        })
      );
    }
  }

  markets.push(...halvesGoalMarkets({ dataset, homeTeamId, awayTeamId, referenceDate, confidence }));

  return familyBlock({ family: "RESULT", label: "Resultado y goles", coverage: sample, markets });
}

/**
 * Goles por mitad. Necesita el marcador al descanso (`homeGoalsHT`/`awayGoalsHT`);
 * sin él la familia se abstiene en vez de repartir los goles a partes iguales.
 * Cada media se modela como Poisson con la misma estructura ataque × defensa
 * que Dixon-Coles, estimada solo con partidos anteriores al kickoff.
 */
function halvesGoalMarkets({ dataset = [], homeTeamId, awayTeamId, referenceDate, confidence }) {
  const referenceMs = new Date(referenceDate).getTime();
  const before = (teamId) =>
    (Array.isArray(dataset) ? dataset : []).filter((record) => {
      const time = new Date(record?.date).getTime();
      if (!Number.isFinite(time) || !Number.isFinite(referenceMs) || time >= referenceMs) return false;
      return Number(record.homeTeamId) === Number(teamId) || Number(record.awayTeamId) === Number(teamId);
    });
  const homeMatches = before(homeTeamId);
  const awayMatches = before(awayTeamId);
  const played = [...homeMatches, ...awayMatches].filter(
    (record) => Number.isFinite(record?.homeGoalsHT) && Number.isFinite(record?.awayGoalsHT)
  );
  if (played.length < MIN_MARKET_SAMPLE) return [];

  const weightOf = (record) => {
    const time = new Date(record?.date).getTime();
    return Number.isFinite(time) && Number.isFinite(referenceMs) ? recencyWeight(time, referenceMs, 365) : 1;
  };
  const halfGoals = (record, teamId, half) => {
    const isHome = Number(record.homeTeamId) === Number(teamId);
    const ht = isHome ? record.homeGoalsHT : record.awayGoalsHT;
    if (half === "first") return ht;
    const ft = isHome ? record.homeGoals : record.awayGoals;
    return Number.isFinite(ft) ? ft - ht : null;
  };
  const ratesFor = (matches, teamId, half) => {
    const prior = half === "first" ? priorFirst : priorSecond;
    const scored = matches.map((record) => halfGoals(record, teamId, half));
    const conceded = matches.map((record) => halfGoals(record, Number(record.homeTeamId) === Number(teamId) ? record.awayTeamId : record.homeTeamId, half));
    const weights = matches.map(weightOf);
    return {
      scored: shrinkMean({ values: scored, weights, prior, strength: 4 }).mean,
      conceded: shrinkMean({ values: conceded, weights, prior, strength: 4 }).mean,
      matches: matches.length
    };
  };

  const leagueFirst = played.map((record) => (record.homeGoalsHT + record.awayGoalsHT) / 2);
  const leagueSecond = played
    .map((record) => ((record.homeGoals + record.awayGoals) - (record.homeGoalsHT + record.awayGoalsHT)) / 2)
    .filter((value) => Number.isFinite(value));
  const priorFirst = leagueFirst.reduce((a, b) => a + b, 0) / leagueFirst.length;
  const priorSecond = leagueSecond.length ? leagueSecond.reduce((a, b) => a + b, 0) / leagueSecond.length : priorFirst;

  const markets = [];
  for (const half of ["first", "second"]) {
    const prior = half === "first" ? priorFirst : priorSecond;
    if (!Number.isFinite(prior) || prior <= 0) continue;
    const home = ratesFor(homeMatches, homeTeamId, half);
    const away = ratesFor(awayMatches, awayTeamId, half);
    if (![home.scored, home.conceded, away.scored, away.conceded].every(Number.isFinite)) continue;

    const lambdaHome = Math.max(0.02, Math.min(4, prior * (home.scored / prior) * (away.conceded / prior)));
    const lambdaAway = Math.max(0.02, Math.min(4, prior * (away.scored / prior) * (home.conceded / prior)));
    const pmf = poissonDistribution(lambdaHome + lambdaAway, 12);
    const label = half === "first" ? "1ª parte" : "2ª parte";
    const sample = { home: home.matches, away: away.matches, coverage: played.length / Math.max(1, homeMatches.length + awayMatches.length) };

    for (const line of [0.5, 1.5]) {
      const result = overUnder(pmf, line);
      if (!result) continue;
      markets.push(
        marketEntry({
          id: `result_${half === "first" ? "1h" : "2h"}_ou_${String(line).replace(".", "")}`,
          family: "RESULT",
          label: `Goles ${label} ${line}`,
          line,
          sample,
          model: "POISSON_MITADES",
          confidence,
          probabilities: [
            { label: `Más de ${line} en ${label}`, probability: result.over },
            { label: `Menos de ${line} en ${label}`, probability: result.under }
          ]
        })
      );
    }
  }
  return markets;
}

/**
 * Motivo de abstención de un mercado por equipo. Separa dos causas que antes
 * compartían mensaje: la liga no tiene el dato y falta el historial de un
 * equipo (que deja las tasas en null aunque haya cientos de partidos).
 */
function statShortfallReason({ field, sampleSize, homeMatches, awayMatches }) {
  if (sampleSize < MIN_MARKET_SAMPLE) {
    return `Datos insuficientes: ${sampleSize} partidos con ${field} (mínimo ${MIN_MARKET_SAMPLE}).`;
  }
  const missing = [];
  if (!(homeMatches > 0)) missing.push("local");
  if (!(awayMatches > 0)) missing.push("visitante");
  if (missing.length > 0) {
    return `Sin historial de ${field} del equipo ${missing.join(" y ")}: no hay partidos previos con ese dato en esta liga.`;
  }
  return `No se pudieron estimar las tasas de ${field}: historial incompleto en alguno de los dos equipos.`;
}

function cornersFamily({ records, dataset, homeTeamId, awayTeamId, referenceDate, lines }) {
  const coverage = statsCoverage(records, ["corners"]);
  const values = pairValues(records, (record, side) => record?.stats?.[side]?.corners);
  const priorHome = mean(values.home);
  const priorAway = mean(values.away);
  const homeRates = teamStatRates(dataset, { teamId: homeTeamId, field: "corners", beforeDate: referenceDate, prior: priorHome });
  const awayRates = teamStatRates(dataset, { teamId: awayTeamId, field: "corners", beforeDate: referenceDate, prior: priorAway });

  const leagueMean = values.total.length ? values.total.reduce((a, b) => a + b, 0) / values.total.length : null;
  const lambdaHome = Number.isFinite(homeRates.forMean) && Number.isFinite(awayRates.againstMean)
    ? (homeRates.forMean + awayRates.againstMean) / 2
    : null;
  const lambdaAway = Number.isFinite(awayRates.forMean) && Number.isFinite(homeRates.againstMean)
    ? (awayRates.forMean + homeRates.againstMean) / 2
    : null;

  const sample = {
    matches: coverage.complete,
    total: coverage.matches,
    coverage: coverageRatio(coverage),
    home: homeRates.matches,
    away: awayRates.matches
  };
  const confidence = confidenceFor({
    matches: coverage.complete,
    dispersion: values.total.length >= MIN_MARKET_SAMPLE ? 1 : null,
    coverage: coverageRatio(coverage)
  });

  if (values.total.length < MIN_MARKET_SAMPLE || !Number.isFinite(lambdaHome) || !Number.isFinite(lambdaAway)) {
    const shortfall = statShortfallReason({
      field: "corners",
      sampleSize: values.total.length,
      homeMatches: homeRates.matches,
      awayMatches: awayRates.matches
    });
    return familyBlock({
      family: "CORNERS",
      label: "Corners",
      coverage: sample,
      markets: [
        marketEntry({
          id: "corners_total",
          family: "CORNERS",
          label: "Corners totales",
          probabilities: null,
          sample,
          reason: shortfall,
          confidence
        })
      ]
    });
  }

  const totalDistribution = distributionFor(values.total, lambdaHome + lambdaAway);
  const homeDistribution = distributionFor(values.home, lambdaHome);
  const awayDistribution = distributionFor(values.away, lambdaAway);
  const model = totalDistribution?.type || "NONE";
  const markets = [];

  if (totalDistribution) {
    for (const line of lines.cornersTotal) {
      markets.push(
        overUnderMarket({ id: `corners_total_${line}`, family: "CORNERS", label: `Corners totales ${line}`, line, pmf: totalDistribution.pmf, sample, model, confidence })
      );
    }
  }
  if (homeDistribution && awayDistribution) {
    for (const line of lines.cornersTeam) {
      markets.push(overUnderMarket({ id: `corners_home_${line}`, family: "CORNERS", label: `Corners del local ${line}`, line, pmf: homeDistribution.pmf, sample, model, confidence }));
      markets.push(overUnderMarket({ id: `corners_away_${line}`, family: "CORNERS", label: `Corners del visitante ${line}`, line, pmf: awayDistribution.pmf, sample, model, confidence }));
    }
    for (const line of lines.cornersHandicap) {
      const handicap = handicapProbabilities(homeDistribution.pmf, awayDistribution.pmf, line);
      const entries = [];
      if (handicap.home > 0) entries.push({ label: `Local ${line > 0 ? "+" : ""}${line}`, probability: handicap.home, push: handicap.push });
      if (handicap.away > 0) entries.push({ label: `Visitante ${-line > 0 ? "+" : ""}${-line}`, probability: handicap.away, push: handicap.push });
      markets.push(marketEntry({ id: `corners_handicap_${line}`, family: "CORNERS", label: `Handicap de corners ${line}`, line, probabilities: entries, sample, model, confidence, push: handicap.push }));
    }

    const most = threeWayFromCounts(homeDistribution.pmf, awayDistribution.pmf);
    markets.push(
      marketEntry({
        id: "corners_most",
        family: "CORNERS",
        label: "Equipo con más corners",
        probabilities: [
          { label: "Local", probability: most.home },
          { label: "Empate", probability: most.draw },
          { label: "Visitante", probability: most.away }
        ],
        sample,
        model,
        confidence
      })
    );
  }

  const firstHalf = pairValues(records, (record, side) => record?.stats?.halves?.first?.[side]?.corners);
  const secondHalf = pairValues(records, (record, side) => record?.stats?.halves?.second?.[side]?.corners);
  const halfDistribution = firstHalf.total.length >= MIN_MARKET_SAMPLE ? distributionFor(firstHalf.total, null) : null;
  const secondHalfDistribution = secondHalf.total.length >= MIN_MARKET_SAMPLE ? distributionFor(secondHalf.total, null) : null;
  if (halfDistribution) {
    for (const line of lines.cornersFirstHalf) {
      markets.push(
        overUnderMarket({ id: `corners_1h_${line}`, family: "CORNERS", label: `Corners 1ª parte ${line}`, line, pmf: halfDistribution.pmf, sample, model: halfDistribution.type, confidence })
      );
    }
  } else {
    markets.push(
      marketEntry({
        id: "corners_1h",
        family: "CORNERS",
        label: "Corners por mitades",
        probabilities: null,
        sample,
        reason: "Datos insuficientes: no hay corners por mitad en los históricos.",
        confidence
      })
    );
  }
  if (secondHalfDistribution) {
    for (const line of lines.cornersFirstHalf) {
      markets.push(
        overUnderMarket({ id: `corners_2h_${line}`, family: "CORNERS", label: `Corners 2ª parte ${line}`, line, pmf: secondHalfDistribution.pmf, sample, model: secondHalfDistribution.type, confidence })
      );
    }
  } else {
    markets.push(
      marketEntry({
        id: "corners_2h",
        family: "CORNERS",
        label: "Corners 2ª parte",
        probabilities: null,
        sample,
        reason: "Datos insuficientes: no hay corners de la 2ª parte en los históricos.",
        confidence
      })
    );
  }

  return familyBlock({ family: "CORNERS", label: "Corners", coverage: sample, markets });
}

function cardsFamily({ records, dataset, homeTeamId, awayTeamId, referenceDate, lines, settlement }) {
  const profile = settlement || CARD_SETTLEMENT_PROFILES.STANDARD;
  const settled = (stats, side) => settleCards(stats?.[side], profile);

  const cards = pairValues(records, (record, side) => settled(record?.stats, side));
  const yellow = pairValues(records, (record, side) => record?.stats?.[side]?.yellowCards);
  const red = pairValues(records, (record, side) => record?.stats?.[side]?.redCards);

  const coverage = statsCoverage(records, ["yellowCards"]);
  const homeRates = teamStatRates(dataset, {
    teamId: homeTeamId,
    field: "yellowCards",
    beforeDate: referenceDate,
    prior: mean(cards.home),
    extract: settled
  });
  const awayRates = teamStatRates(dataset, {
    teamId: awayTeamId,
    field: "yellowCards",
    beforeDate: referenceDate,
    prior: mean(cards.away),
    extract: settled
  });

  const lambdaHome = Number.isFinite(homeRates.forMean) && Number.isFinite(awayRates.againstMean)
    ? (homeRates.forMean + awayRates.againstMean) / 2
    : null;
  const lambdaAway = Number.isFinite(awayRates.forMean) && Number.isFinite(homeRates.againstMean)
    ? (awayRates.forMean + homeRates.againstMean) / 2
    : null;

  const sample = {
    matches: coverage.complete,
    total: coverage.matches,
    coverage: coverageRatio(coverage),
    home: homeRates.matches,
    away: awayRates.matches,
    settlement: { id: profile.id, label: profile.label }
  };
  const confidence = confidenceFor({
    matches: coverage.complete,
    dispersion: cards.total.length >= MIN_MARKET_SAMPLE ? 1 : null,
    coverage: coverageRatio(coverage)
  });

  if (cards.total.length < MIN_MARKET_SAMPLE || !Number.isFinite(lambdaHome) || !Number.isFinite(lambdaAway)) {
    const shortfall = statShortfallReason({
      field: "tarjetas",
      sampleSize: cards.total.length,
      homeMatches: homeRates.matches,
      awayMatches: awayRates.matches
    });
    return familyBlock({
      family: "CARDS",
      label: "Tarjetas",
      coverage: sample,
      markets: [
        marketEntry({
          id: "cards_total",
          family: "CARDS",
          label: `Tarjetas totales (${profile.label})`,
          probabilities: null,
          sample,
          settlement: { id: profile.id, label: profile.label },
          reason: shortfall,
          confidence
        })
      ]
    });
  }

  const totalDistribution = distributionFor(cards.total, lambdaHome + lambdaAway);
  const homeDistribution = distributionFor(cards.home, lambdaHome);
  const awayDistribution = distributionFor(cards.away, lambdaAway);
  const yellowDistribution = distributionFor(yellow.total, null);
  const redDistribution = distributionFor(red.total, null);
  const model = totalDistribution?.type || "NONE";
  const settlementMeta = { id: profile.id, label: profile.label };
  const markets = [];

  if (totalDistribution) {
    for (const line of lines.cardsTotal) {
      markets.push(overUnderMarket({ id: `cards_total_${line}`, family: "CARDS", label: `Tarjetas totales ${line} (${profile.label})`, line, pmf: totalDistribution.pmf, sample, model, confidence, settlement: settlementMeta }));
    }
  }
  if (yellowDistribution) {
    for (const line of lines.yellowsTotal) {
      markets.push(overUnderMarket({ id: `cards_yellow_${line}`, family: "CARDS", label: `Amarillas totales ${line}`, line, pmf: yellowDistribution.pmf, sample, model, confidence, settlement: { id: "YELLOW_ONLY", label: "Solo amarillas" } }));
    }
  }
  if (redDistribution) {
    for (const line of lines.redsTotal) {
      markets.push(overUnderMarket({ id: `cards_red_${line}`, family: "CARDS", label: `Rojas totales ${line}`, line, pmf: redDistribution.pmf, sample, model, confidence, settlement: { id: "RED_ONLY", label: "Solo rojas" } }));
    }
  }
  if (homeDistribution && awayDistribution) {
    for (const line of lines.cardsTeam) {
      markets.push(overUnderMarket({ id: `cards_home_${line}`, family: "CARDS", label: `Tarjetas del local ${line} (${profile.label})`, line, pmf: homeDistribution.pmf, sample, model, confidence, settlement: settlementMeta }));
      markets.push(overUnderMarket({ id: `cards_away_${line}`, family: "CARDS", label: `Tarjetas del visitante ${line} (${profile.label})`, line, pmf: awayDistribution.pmf, sample, model, confidence, settlement: settlementMeta }));
    }
    for (const line of lines.cardsHandicap) {
      const handicap = handicapProbabilities(homeDistribution.pmf, awayDistribution.pmf, line);
      const entries = [];
      if (handicap.home > 0) entries.push({ label: `Local ${line > 0 ? "+" : ""}${line}`, probability: handicap.home, push: handicap.push });
      if (handicap.away > 0) entries.push({ label: `Visitante ${-line > 0 ? "+" : ""}${-line}`, probability: handicap.away, push: handicap.push });
      markets.push(marketEntry({ id: `cards_handicap_${line}`, family: "CARDS", label: `Handicap de tarjetas ${line} (${profile.label})`, line, probabilities: entries, sample, model, confidence, push: handicap.push, settlement: settlementMeta }));
    }
  }

  const firstHalf = pairValues(records, (record, side) => settled(record?.stats?.halves?.first, side));
  const secondHalf = pairValues(records, (record, side) => settled(record?.stats?.halves?.second, side));
  const halfDistribution = firstHalf.total.length >= MIN_MARKET_SAMPLE ? distributionFor(firstHalf.total, null) : null;
  const secondHalfDistribution = secondHalf.total.length >= MIN_MARKET_SAMPLE ? distributionFor(secondHalf.total, null) : null;
  if (halfDistribution) {
    for (const line of lines.cardsFirstHalf) {
      markets.push(overUnderMarket({ id: `cards_1h_${line}`, family: "CARDS", label: `Tarjetas 1ª parte ${line} (${profile.label})`, line, pmf: halfDistribution.pmf, sample, model: halfDistribution.type, confidence, settlement: settlementMeta }));
    }
  } else {
    markets.push(
      marketEntry({
        id: "cards_1h",
        family: "CARDS",
        label: "Tarjetas por mitades",
        probabilities: null,
        sample,
        settlement: settlementMeta,
        reason: "Datos insuficientes: no hay tarjetas por mitad en los históricos.",
        confidence
      })
    );
  }
  if (secondHalfDistribution) {
    for (const line of lines.cardsFirstHalf) {
      markets.push(overUnderMarket({ id: `cards_2h_${line}`, family: "CARDS", label: `Tarjetas 2ª parte ${line} (${profile.label})`, line, pmf: secondHalfDistribution.pmf, sample, model: secondHalfDistribution.type, confidence, settlement: settlementMeta }));
    }
  } else {
    markets.push(
      marketEntry({
        id: "cards_2h",
        family: "CARDS",
        label: "Tarjetas 2ª parte",
        probabilities: null,
        sample,
        settlement: settlementMeta,
        reason: "Datos insuficientes: no hay tarjetas de la 2ª parte en los históricos.",
        confidence
      })
    );
  }

  if (markets.length === 0) {
    markets.push(
      marketEntry({
        id: "cards_total",
        family: "CARDS",
        label: "Tarjetas totales",
        probabilities: null,
        sample,
        settlement: settlementMeta,
        reason: "Datos insuficientes: la media de tarjetas de la muestra es cero.",
        confidence
      })
    );
  }

  return familyBlock({ family: "CARDS", label: "Tarjetas", coverage: sample, markets });
}

function shotsFamily({ records, dataset, homeTeamId, awayTeamId, referenceDate, lines }) {
  const shots = pairValues(records, (record, side) => record?.stats?.[side]?.shotsTotal);
  const onTarget = pairValues(records, (record, side) => record?.stats?.[side]?.shotsOnTarget);
  const fouls = pairValues(records, (record, side) => record?.stats?.[side]?.fouls);
  const offsides = pairValues(records, (record, side) => record?.stats?.[side]?.offsides);
  const coverageFor = (field) => {
    const coverage = statsCoverage(records, [field]);
    return {
      matches: coverage.complete,
      total: coverage.matches,
      coverage: coverageRatio(coverage)
    };
  };
  const shotsSample = coverageFor("shotsTotal");
  const sampleFor = (sample) =>
    confidenceFor({ matches: sample.matches, dispersion: 1, coverage: sample.coverage });
  const markets = [];

  const build = ({ id, label, field, values, lines: lineSet }) => {
    const sample = coverageFor(field);
    const confidence = sampleFor(sample);
    if (values.total.length < MIN_MARKET_SAMPLE) {
      markets.push(
        marketEntry({ id, family: "SHOTS", label, probabilities: null, sample, reason: `Datos insuficientes: ${values.total.length} partidos con el dato.`, confidence })
      );
      return;
    }
    const distribution = distributionFor(values.total, null);
    if (!distribution) {
      markets.push(
        marketEntry({ id, family: "SHOTS", label, probabilities: null, sample, reason: "Datos insuficientes: la media observada es cero.", confidence })
      );
      return;
    }
    for (const line of lineSet) {
      markets.push(overUnderMarket({ id: `${id}_${line}`, family: "SHOTS", label: `${label} ${line}`, line, pmf: distribution.pmf, sample, model: distribution.type, confidence }));
    }
  };

  build({ id: "shots_total", label: "Tiros totales", field: "shotsTotal", values: shots, lines: lines.shotsTotal });
  build({ id: "shots_on_target", label: "Tiros a puerta", field: "shotsOnTarget", values: onTarget, lines: lines.shotsOnTarget });
  build({ id: "fouls_total", label: "Faltas totales", field: "fouls", values: fouls, lines: lines.foulsTotal });
  build({ id: "offsides_total", label: "Fueras de juego", field: "offsides", values: offsides, lines: lines.offsidesTotal });

  const homeShots = teamStatRates(dataset, { teamId: homeTeamId, field: "shotsTotal", beforeDate: referenceDate, prior: mean(shots.home) });
  const awayShots = teamStatRates(dataset, { teamId: awayTeamId, field: "shotsTotal", beforeDate: referenceDate, prior: mean(shots.away) });
  const teamShotMarket = (side, rates, values) => {
    if (!Number.isFinite(rates.forMean) || rates.matches < MIN_MARKET_SAMPLE) return;
    const sample = shotsSample;
    const confidence = sampleFor(sample);
    const distribution = distributionFor(values, rates.forMean);
    if (!distribution) {
      markets.push(marketEntry({ id: `shots_${side}`, family: "SHOTS", label: `Tiros del ${side === "home" ? "local" : "visitante"}`, probabilities: null, sample, reason: "Datos insuficientes: la media observada es cero.", confidence }));
      return;
    }
    for (const line of lines.shotsTeam) {
      markets.push(overUnderMarket({ id: `shots_${side}_${line}`, family: "SHOTS", label: `Tiros del ${side === "home" ? "local" : "visitante"} ${line}`, line, pmf: distribution.pmf, sample, model: distribution.type, confidence }));
    }
  };
  teamShotMarket("home", homeShots, shots.home);
  teamShotMarket("away", awayShots, shots.away);

  const best = [shotsSample, coverageFor("shotsOnTarget"), coverageFor("fouls"), coverageFor("offsides")]
    .reduce((top, entry) => (entry.matches > top.matches ? entry : top), shotsSample);

  return familyBlock({ family: "SHOTS", label: "Tiros y estadísticas", coverage: best, markets });
}

function playersFamily({ records, homeTeamId, awayTeamId, lines }) {
  const byPlayer = new Map();
  for (const record of records) {
    const players = Array.isArray(record?.players) ? record.players : [];
    for (const player of players) {
      if (String(player.teamId) !== String(homeTeamId) && String(player.teamId) !== String(awayTeamId)) continue;
      if (!Number.isFinite(player.minutes) || player.minutes <= 0) continue;
      const entry = byPlayer.get(String(player.playerId)) || {
        playerId: player.playerId,
        teamId: player.teamId,
        name: player.name,
        matches: 0,
        shots: [],
        shotsOnTarget: [],
        cards: [],
        fouls: []
      };
      entry.matches += 1;
      entry.shots.push(player.shotsTotal ?? 0);
      entry.shotsOnTarget.push(player.shotsOnTarget ?? 0);
      entry.cards.push((player.yellowCards ?? 0) + (player.redCards ?? 0));
      entry.fouls.push(player.foulsCommitted ?? 0);
      byPlayer.set(String(player.playerId), entry);
    }
  }

  const eligible = [...byPlayer.values()].filter((entry) => entry.matches >= 5);
  const sample = { matches: eligible.length, total: byPlayer.size, coverage: eligible.length / Math.max(1, byPlayer.size) };

  if (eligible.length === 0) {
    return familyBlock({
      family: "PLAYERS",
      label: "Jugadores",
      coverage: sample,
      markets: [
        marketEntry({
          id: "players_unavailable",
          family: "PLAYERS",
          label: "Mercados de jugador",
          probabilities: null,
          sample,
          reason: "Datos insuficientes: no hay estadísticas de jugador con al menos 5 apariciones.",
          confidence: { level: "INSUFICIENTE", score: 0, reasons: ["Sin estadísticas de jugador."] }
        })
      ]
    });
  }

  const markets = [];
  for (const entry of eligible.slice(0, 12)) {
    const confidence = confidenceFor({ matches: entry.matches, dispersion: 1, coverage: 1 });
    const build = (idSuffix, labelSuffix, values, lineSet) => {
      const distribution = distributionFor(values, null);
      if (!distribution) {
        markets.push(
          marketEntry({
            id: `player_${entry.playerId}_${idSuffix}`,
            family: "PLAYERS",
            label: `${entry.name || entry.playerId} · ${labelSuffix}`,
            probabilities: null,
            sample: { matches: entry.matches, total: entry.matches, coverage: 1 },
            reason: "Datos insuficientes: el jugador no registra este dato.",
            confidence
          })
        );
        return;
      }
      for (const line of lineSet) {
        markets.push(
          overUnderMarket({
            id: `player_${entry.playerId}_${idSuffix}_${line}`,
            family: "PLAYERS",
            label: `${entry.name || entry.playerId} · ${labelSuffix} ${line}`,
            line,
            pmf: distribution.pmf,
            sample: { matches: entry.matches, total: entry.matches, coverage: 1 },
            model: distribution.type,
            confidence
          })
        );
      }
    };
    build("shots", "tiros", entry.shots, lines.playerShots);
    build("sot", "tiros a puerta", entry.shotsOnTarget, lines.playerShotsOnTarget);
    build("cards", "tarjetas", entry.cards, lines.playerCards);
    build("fouls", "faltas", entry.fouls, lines.playerFouls);
  }

  return familyBlock({ family: "PLAYERS", label: "Jugadores", coverage: sample, markets });
}

/**
 * Evalúa todas las familias disponibles para un partido.
 * `odds` permite adjuntar cuotas reales introducidas por el usuario.
 */
/**
 * Restringe el conjunto a una competición y/o temporada antes de evaluar.
 * Se aplica una sola vez: todas las familias deben ver la misma muestra, si no
 * los corners de una liga se mezclarían con los goles de otra.
 */
export function filterByScope(dataset, { leagueId = null, season = null } = {}) {
  const list = Array.isArray(dataset) ? dataset : [];
  const league = Number.isFinite(Number(leagueId)) && Number(leagueId) > 0 ? Number(leagueId) : null;
  const seasonId = Number.isFinite(Number(season)) && Number(season) > 0 ? Number(season) : null;
  const leaguesOf = (records) =>
    [...new Set(records.map((record) => Number(record?.leagueId)).filter((id) => Number.isFinite(id) && id > 0))].sort((a, b) => a - b);
  const seasonsOf = (records) =>
    [...new Set(records.map((record) => Number(record?.season)).filter((id) => Number.isFinite(id) && id > 0))].sort((a, b) => a - b);

  const records = list.filter(
    (record) =>
      (league === null || Number(record?.leagueId) === league) && (seasonId === null || Number(record?.season) === seasonId)
  );

  return {
    records,
    applied: league !== null || seasonId !== null,
    leagueId: league,
    season: seasonId,
    removed: list.length - records.length,
    available: { leagues: leaguesOf(list), seasons: seasonsOf(list) },
    kept: { leagues: leaguesOf(records), seasons: seasonsOf(records) }
  };
}

export function evaluateMarkets({
  homeTeamId,
  awayTeamId,
  leagueId = null,
  season = null,
  referenceDate,
  dataset = [],
  lines = {},
  odds = null,
  cardSettlement = "STANDARD",
  includeSynthetic = false,
  mixedPolicy = MIXED_POLICY.BLOCK
} = {}) {
  const mergedLines = { ...DEFAULT_LINES, ...lines };
  const settlementProfile = resolveCardSettlement(cardSettlement);
  const split = splitByProvenance(dataset);
  const mode = includeSynthetic ? PROVENANCE_MODES.TEST : PROVENANCE_MODES.REAL;
  const mixed = split.real.length > 0 && split.nonReal > 0;
  const blocked = mixed && !includeSynthetic && mixedPolicy === MIXED_POLICY.BLOCK;
  const byProvenance = includeSynthetic ? (Array.isArray(dataset) ? dataset : []) : split.real;
  const reason = blocked ? mixedReason(split.nonReal, split.real.length) : null;

  const scope = filterByScope(byProvenance, { leagueId, season });
  const scoped = scope.records;

  const records = before(scoped, referenceDate);

  const families = [
    resultFamily({ dataset: scoped, homeTeamId, awayTeamId, leagueId, referenceDate }),
    cornersFamily({ records, dataset: scoped, homeTeamId, awayTeamId, referenceDate, lines: mergedLines }),
    cardsFamily({ records, dataset: scoped, homeTeamId, awayTeamId, referenceDate, lines: mergedLines, settlement: settlementProfile }),
    shotsFamily({ records, dataset: scoped, homeTeamId, awayTeamId, referenceDate, lines: mergedLines }),
    playersFamily({ records, homeTeamId, awayTeamId, lines: mergedLines })
  ];

  if (blocked) blockFamilies(families, reason);

  const result = {
    referenceDate,
    cardSettlement: {
      requested: String(cardSettlement ?? "STANDARD"),
      applied: settlementProfile.id,
      label: settlementProfile.label,
      fallback: String(cardSettlement ?? "STANDARD").toUpperCase() !== settlementProfile.id
    },
    provenance: {
      mode,
      mixed,
      policy: mixedPolicy,
      blocked,
      reason,
      label: blocked ? MIXED_BLOCKED_LABEL : mode === PROVENANCE_MODES.TEST ? TEST_MODE_LABEL : REAL_DECLARED_LABEL,
      records: {
        total: split.total,
        used: blocked ? 0 : scoped.length,
        excluded: split.total - (blocked ? 0 : scoped.length),
        real: split.real.length,
        synthetic: split.synthetic.length,
        unlabelled: split.unlabelled.length
      }
    },
    scope,
    families,
    summary: { available: 0, total: 0, insufficient: 0 }
  };
  for (const family of families) {
    result.summary.available += family.summary.available;
    result.summary.total += family.summary.total;
    result.summary.insufficient += family.summary.insufficient;
  }

  if (odds) applyOdds(result, odds);
  return result;
}

/**
 * Adjunta cuotas del usuario y calcula valor esperado.
 * `odds`: { [marketId]: { [selectionLabel]: number } } o { [marketId]: number[] }.
 */
export function applyOdds(evaluation, odds) {
  for (const family of evaluation.families) {
    for (const market of family.markets) {
      const entry = odds?.[market.id];
      if (!entry || !market.available) continue;
      const selections = market.probabilities.map((selection) => {
        const value = Array.isArray(entry) ? entry[market.probabilities.indexOf(selection)] : entry[selection.label];
        const userOdds = Number(value);
        if (!Number.isFinite(userOdds) || userOdds <= 1) {
          return { ...selection, userOdds: null, expectedValue: null };
        }
        return {
          ...selection,
          userOdds,
          expectedValue: expectedValue(selection.probability, userOdds, selection.push)
        };
      });
      market.probabilities = selections;
      market.userOdds = selections.map((selection) => selection.userOdds);
      const best = selections.reduce(
        (acc, selection) => (Number.isFinite(selection.expectedValue) && (!acc || selection.expectedValue > acc.expectedValue) ? selection : acc),
        null
      );
      market.expectedValue = best ? best.expectedValue : null;
    }
  }
  return evaluation;
}
