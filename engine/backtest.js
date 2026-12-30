/**
 * AXIOM FOOTBALL — Infraestructura de Backtesting Walk-Forward (Fase 3).
 *
 * Evalúa Dixon-Coles contra Poisson independiente (rho = 0) y contra tres
 * referencias ingenuas (uniforme, tasas históricas de la liga y tasa de victoria
 * local) de forma estrictamente cronológica, sin filtración de información
 * futura. Añade RPS, ECE, cortes por bloques temporales y auditoría de orden.
 */

import { predictMatchDixonColes } from "./dixon-coles.js";
import {
  calibrationBins,
  expectedCalibrationError,
  rankedProbabilityScore
} from "./metrics.js";

const EPS = 1e-12;

function clampProb(p) {
  return Math.max(EPS, Math.min(1 - EPS, p));
}

function getSampleBucket(minCount) {
  if (minCount >= 20) return "20+";
  if (minCount >= 12) return "12-19";
  return "8-11";
}

function createMetricAccumulator() {
  return {
    evaluated: 0,
    brier1X2Sum: 0,
    rps1X2Sum: 0,
    logLoss1X2Sum: 0,
    brierOU25Sum: 0,
    logLossOU25Sum: 0,
    brierBttsSum: 0,
    logLossBttsSum: 0,
    calibrationPairs1X2: []
  };
}

function updateAccumulator(acc, probs, homeGoals, awayGoals) {
  const actual1X2 = homeGoals > awayGoals ? [1, 0, 0] : homeGoals === awayGoals ? [0, 1, 0] : [0, 0, 1];
  const pred1X2 = [probs.homeWin, probs.draw, probs.awayWin];

  const brier1X2 =
    Math.pow(pred1X2[0] - actual1X2[0], 2) +
    Math.pow(pred1X2[1] - actual1X2[1], 2) +
    Math.pow(pred1X2[2] - actual1X2[2], 2);
  const actualIdx = actual1X2.indexOf(1);
  const logLoss1X2 = -Math.log(clampProb(pred1X2[actualIdx]));
  const rps1X2 = rankedProbabilityScore(pred1X2, actualIdx);

  const isOver25 = homeGoals + awayGoals >= 3 ? 1 : 0;
  const brierOU25 = Math.pow(probs.over25 - isOver25, 2);
  const logLossOU25 = -(
    isOver25 * Math.log(clampProb(probs.over25)) +
    (1 - isOver25) * Math.log(clampProb(probs.under25))
  );

  const isBtts = homeGoals >= 1 && awayGoals >= 1 ? 1 : 0;
  const brierBtts = Math.pow(probs.bttsYes - isBtts, 2);
  const logLossBtts = -(
    isBtts * Math.log(clampProb(probs.bttsYes)) +
    (1 - isBtts) * Math.log(clampProb(probs.bttsNo))
  );

  acc.evaluated += 1;
  acc.brier1X2Sum += brier1X2;
  acc.rps1X2Sum += rps1X2;
  acc.logLoss1X2Sum += logLoss1X2;
  acc.brierOU25Sum += brierOU25;
  acc.logLossOU25Sum += logLossOU25;
  acc.brierBttsSum += brierBtts;
  acc.logLossBttsSum += logLossBtts;

  for (let k = 0; k < 3; k += 1) {
    acc.calibrationPairs1X2.push({ p: pred1X2[k], y: actual1X2[k] });
  }
}

function finalizeAccumulator(acc) {
  if (acc.evaluated === 0) {
    return {
      evaluated: 0,
      brier1X2: null,
      rps1X2: null,
      logLoss1X2: null,
      brierOU25: null,
      logLossOU25: null,
      brierBtts: null,
      logLossBtts: null,
      ece1X2: null,
      calibration1X2: []
    };
  }

  const bins = calibrationBins(acc.calibrationPairs1X2, 5);

  return {
    evaluated: acc.evaluated,
    brier1X2: Number((acc.brier1X2Sum / acc.evaluated).toFixed(5)),
    rps1X2: Number((acc.rps1X2Sum / acc.evaluated).toFixed(5)),
    logLoss1X2: Number((acc.logLoss1X2Sum / acc.evaluated).toFixed(5)),
    brierOU25: Number((acc.brierOU25Sum / acc.evaluated).toFixed(5)),
    logLossOU25: Number((acc.logLossOU25Sum / acc.evaluated).toFixed(5)),
    brierBtts: Number((acc.brierBttsSum / acc.evaluated).toFixed(5)),
    logLossBtts: Number((acc.logLossBttsSum / acc.evaluated).toFixed(5)),
    ece1X2: Number(expectedCalibrationError(bins).toFixed(5)),
    calibration1X2: bins.map((b) => ({
      range: b.range,
      count: b.count,
      avgPredicted: b.avgPredicted == null ? null : Number(b.avgPredicted.toFixed(4)),
      observedRate: b.observedRate == null ? null : Number(b.observedRate.toFixed(4))
    }))
  };
}

/** Tasas 1X2 con suavizado de Laplace a partir de los partidos ya vistos. */
/** Frecuencias de goles con suavizado de Laplace a partir de partidos ya vistos. */
function smoothedGoalRates(stats) {
  const total = stats?.matches ?? 0;
  const k = 1;
  return {
    matches: total,
    over25: ((stats?.over25 ?? 0) + k) / (total + 2 * k),
    btts: ((stats?.btts ?? 0) + k) / (total + 2 * k)
  };
}

function smoothedRates(stats) {
  const total = stats.home + stats.draw + stats.away;
  const k = 1;
  return {
    homeWin: (stats.home + k) / (total + 3 * k),
    draw: (stats.draw + k) / (total + 3 * k),
    awayWin: (stats.away + k) / (total + 3 * k)
  };
}

/**
 * Probabilidades de referencia de Over 2.5 y BTTS. Nunca salen del modelo:
 * `uniform` usa 0.5 y el resto la frecuencia histórica de la liga con partidos
 * anteriores al evaluado.
 */
export function binaryBaselineProbabilities(kind, goalRates) {
  if (kind === "uniform" || !goalRates) return { over25: 0.5, bttsYes: 0.5 };
  return { over25: goalRates.over25, bttsYes: goalRates.btts };
}

export function baselineProbabilities(kind, rates) {
  if (kind === "uniform" || !rates) {
    return { homeWin: 1 / 3, draw: 1 / 3, awayWin: 1 / 3 };
  }
  if (kind === "homeRate") {
    return { homeWin: rates.homeWin, draw: (1 - rates.homeWin) / 2, awayWin: (1 - rates.homeWin) / 2 };
  }
  return { homeWin: rates.homeWin, draw: rates.draw, awayWin: rates.awayWin };
}

/**
 * Auditoría de integridad temporal del conjunto de entrada.
 * No modifica los datos: solo informa de riesgos de fuga o de orden.
 */
export function auditTemporalIntegrity(matches) {
  const list = Array.isArray(matches) ? matches : [];
  const issues = { missingDate: 0, invalidDate: 0, outOfOrder: 0, sameDayTeamConflicts: 0, duplicateIds: 0 };
  const seenIds = new Set();
  let previousMs = -Infinity;
  const teamDays = new Set();

  for (const match of list) {
    if (!match || match.date == null) {
      issues.missingDate += 1;
      continue;
    }
    const ms = new Date(match.date).getTime();
    if (!Number.isFinite(ms)) {
      issues.invalidDate += 1;
      continue;
    }
    if (ms < previousMs) issues.outOfOrder += 1;
    previousMs = Math.max(previousMs, ms);

    if (match.fixtureId != null) {
      const key = String(match.fixtureId);
      if (seenIds.has(key)) issues.duplicateIds += 1;
      seenIds.add(key);
    }

    const day = new Date(ms).toISOString().slice(0, 10);
    for (const teamId of [match.homeTeamId, match.awayTeamId]) {
      if (teamId == null) continue;
      const key = `${String(teamId)}@${day}`;
      if (teamDays.has(key)) issues.sameDayTeamConflicts += 1;
      teamDays.add(key);
    }
  }

  // Los choques de calendario son un aviso de calidad de datos, no una fuga
  // temporal: un equipo con dos partidos el mismo día no revela el futuro.
  return {
    ok:
      issues.missingDate === 0 &&
      issues.invalidDate === 0 &&
      issues.outOfOrder === 0 &&
      issues.duplicateIds === 0,
    issues,
    records: list.length
  };
}

/**
 * Diagnóstico interno cronológico sobre un arreglo de partidos.
 *
 * No es el protocolo de `docs/BACKTEST_VALIDATION_PROTOCOL.md`: no usa bloques
 * temporales fijos ni criterios pre-registrados, así que su resultado nunca
 * cambia el estado oficial del modelo (siempre NO_VALIDADO).
 */
export function runWalkForwardBacktest(matches, options = {}) {
  const {
    rho = -0.08,
    homeAdvantage = 1.12,
    leagueAvgGoalsPerTeam = 1.35,
    foldCount = 4,
    collectRows = false
  } = options;

  const list = Array.isArray(matches) ? matches : [];
  const dataBreakdown = { real: 0, synthetic: 0, incomplete: 0 };
  const validChronological = [];

  for (const m of list) {
    const ms = m?.date ? new Date(m.date).getTime() : NaN;
    const valid =
      m &&
      Number.isFinite(ms) &&
      m.homeTeamId != null &&
      m.awayTeamId != null &&
      Number.isFinite(m.homeGoals) &&
      m.homeGoals >= 0 &&
      Number.isFinite(m.awayGoals) &&
      m.awayGoals >= 0;

    if (!valid) {
      dataBreakdown.incomplete += 1;
      continue;
    }

    if (m.dataSource === "REAL") dataBreakdown.real += 1;
    else dataBreakdown.synthetic += 1;

    validChronological.push({ ...m, _ms: ms });
  }

  validChronological.sort((a, b) => a._ms - b._ms);

  const teamHistory = new Map();
  const leagueStats = new Map();
  const leagueGoals = new Map();
  const dcGlobal = createMetricAccumulator();
  const poissonGlobal = createMetricAccumulator();
  const baselineGlobal = {
    uniform: createMetricAccumulator(),
    league: createMetricAccumulator(),
    homeRate: createMetricAccumulator()
  };
  const byLeague = new Map();
  const bySampleBucket = new Map();

  const folds = Array.from({ length: Math.max(1, foldCount) }, (_, index) => ({
    index,
    from: null,
    to: null,
    dixonColes: createMetricAccumulator(),
    leagueBaseline: createMetricAccumulator()
  }));
  const foldSize = validChronological.length / folds.length;

  let skippedInsufficientSample = 0;
  const rows = [];

  for (let position = 0; position < validChronological.length; position += 1) {
    const match = validChronological[position];
    const homeHist = teamHistory.get(match.homeTeamId) || [];
    const awayHist = teamHistory.get(match.awayTeamId) || [];

    const dcPred = predictMatchDixonColes({
      homeMatches: homeHist,
      awayMatches: awayHist,
      leagueAvgGoalsPerTeam,
      homeAdvantage,
      rho,
      referenceDate: match.date
    });

    const poissonPred = predictMatchDixonColes({
      homeMatches: homeHist,
      awayMatches: awayHist,
      leagueAvgGoalsPerTeam,
      homeAdvantage,
      rho: 0,
      referenceDate: match.date
    });

    const leagueKey = String(match.leagueId ?? "unknown");
    if (!leagueStats.has(leagueKey)) leagueStats.set(leagueKey, { home: 0, draw: 0, away: 0 });
    if (!leagueGoals.has(leagueKey)) leagueGoals.set(leagueKey, { matches: 0, over25: 0, btts: 0 });
    const rates = smoothedRates(leagueStats.get(leagueKey));
    const goalRates = smoothedGoalRates(leagueGoals.get(leagueKey));

    const foldIndex = Math.min(folds.length - 1, Math.floor(position / (foldSize || 1)));
    const fold = folds[foldIndex];
    if (fold.from == null) fold.from = match.date;
    fold.to = match.date;

    if (dcPred.status === "OK" && poissonPred.status === "OK") {
      updateAccumulator(dcGlobal, dcPred.probabilities, match.homeGoals, match.awayGoals);
      updateAccumulator(poissonGlobal, poissonPred.probabilities, match.homeGoals, match.awayGoals);
      updateAccumulator(fold.dixonColes, dcPred.probabilities, match.homeGoals, match.awayGoals);

      if (collectRows) {
        rows.push({
          date: match.date,
          leagueId: match.leagueId ?? null,
          homeTeamId: match.homeTeamId,
          awayTeamId: match.awayTeamId,
          leagueMatchesBefore: goalRates.matches,
          modelOver25: dcPred.probabilities.over25,
          modelBttsYes: dcPred.probabilities.bttsYes,
          baselineOver25: goalRates.over25,
          baselineBttsYes: goalRates.btts,
          uniformOver25: 0.5
        });
      }

      for (const kind of ["uniform", "league", "homeRate"]) {
        const probs = baselineProbabilities(kind, rates);
        const binary = binaryBaselineProbabilities(kind, goalRates);
        const baseline = {
          homeWin: probs.homeWin,
          draw: probs.draw,
          awayWin: probs.awayWin,
          over25: binary.over25,
          under25: 1 - binary.over25,
          bttsYes: binary.bttsYes,
          bttsNo: 1 - binary.bttsYes
        };
        updateAccumulator(baselineGlobal[kind], baseline, match.homeGoals, match.awayGoals);
        if (kind === "league") updateAccumulator(fold.leagueBaseline, baseline, match.homeGoals, match.awayGoals);
      }

      if (!byLeague.has(leagueKey)) {
        byLeague.set(leagueKey, { dixonColes: createMetricAccumulator(), poisson: createMetricAccumulator() });
      }
      updateAccumulator(byLeague.get(leagueKey).dixonColes, dcPred.probabilities, match.homeGoals, match.awayGoals);
      updateAccumulator(byLeague.get(leagueKey).poisson, poissonPred.probabilities, match.homeGoals, match.awayGoals);

      const minSample = Math.min(dcPred.sampleSize.home, dcPred.sampleSize.away);
      const bucket = getSampleBucket(minSample);
      if (!bySampleBucket.has(bucket)) {
        bySampleBucket.set(bucket, { dixonColes: createMetricAccumulator(), poisson: createMetricAccumulator() });
      }
      updateAccumulator(bySampleBucket.get(bucket).dixonColes, dcPred.probabilities, match.homeGoals, match.awayGoals);
      updateAccumulator(bySampleBucket.get(bucket).poisson, poissonPred.probabilities, match.homeGoals, match.awayGoals);
    } else {
      skippedInsufficientSample += 1;
    }

    // Actualizar histórico DESPUÉS de predecir (cero filtración futura)
    if (!teamHistory.has(match.homeTeamId)) teamHistory.set(match.homeTeamId, []);
    if (!teamHistory.has(match.awayTeamId)) teamHistory.set(match.awayTeamId, []);

    teamHistory.get(match.homeTeamId).push({
      date: match.date,
      goalsFor: match.homeGoals,
      goalsAgainst: match.awayGoals
    });
    teamHistory.get(match.awayTeamId).push({
      date: match.date,
      goalsFor: match.awayGoals,
      goalsAgainst: match.homeGoals
    });

    const stats = leagueStats.get(leagueKey);
    if (match.homeGoals > match.awayGoals) stats.home += 1;
    else if (match.homeGoals === match.awayGoals) stats.draw += 1;
    else stats.away += 1;

    const goals = leagueGoals.get(leagueKey);
    goals.matches += 1;
    if (match.homeGoals + match.awayGoals >= 3) goals.over25 += 1;
    if (match.homeGoals >= 1 && match.awayGoals >= 1) goals.btts += 1;
  }

  return {
    source: "LEGACY_BACKTEST",
    canChangeModelStatus: false,
    rows: collectRows ? rows : [],
    dataBreakdown,
    skippedInsufficientSample,
    leakage: auditTemporalIntegrity(list),
    dixonColes: finalizeAccumulator(dcGlobal),
    poissonBaseline: finalizeAccumulator(poissonGlobal),
    baselines: {
      uniform: finalizeAccumulator(baselineGlobal.uniform),
      league: finalizeAccumulator(baselineGlobal.league),
      homeRate: finalizeAccumulator(baselineGlobal.homeRate)
    },
    folds: folds
      .filter((fold) => fold.dixonColes.evaluated > 0)
      .map((fold) => ({
        index: fold.index,
        from: fold.from,
        to: fold.to,
        dixonColes: finalizeAccumulator(fold.dixonColes),
        leagueBaseline: finalizeAccumulator(fold.leagueBaseline)
      })),
    byLeague: Object.fromEntries(
      [...byLeague.entries()].map(([k, v]) => [
        k,
        { dixonColes: finalizeAccumulator(v.dixonColes), poissonBaseline: finalizeAccumulator(v.poisson) }
      ])
    ),
    bySampleBucket: Object.fromEntries(
      [...bySampleBucket.entries()].map(([k, v]) => [
        k,
        { dixonColes: finalizeAccumulator(v.dixonColes), poissonBaseline: finalizeAccumulator(v.poisson) }
      ])
    )
  };
}

/**
 * Compara Dixon-Coles con cada referencia por Brier, RPS y log-loss.
 * Un delta negativo significa mejora del modelo frente a la referencia.
 */
export function compareWithBaselines(backtest) {
  const model = backtest?.dixonColes;
  if (!model || model.evaluated === 0) return { evaluated: 0, comparisons: [] };

  const comparisons = Object.entries(backtest.baselines || {}).map(([kind, baseline]) => ({
    baseline: kind,
    brierDelta: Number((model.brier1X2 - baseline.brier1X2).toFixed(5)),
    rpsDelta: Number((model.rps1X2 - baseline.rps1X2).toFixed(5)),
    logLossDelta: Number((model.logLoss1X2 - baseline.logLoss1X2).toFixed(5)),
    improvesBrier: model.brier1X2 < baseline.brier1X2,
    improvesRps: model.rps1X2 < baseline.rps1X2
  }));

  return {
    evaluated: model.evaluated,
    model: { brier1X2: model.brier1X2, rps1X2: model.rps1X2, logLoss1X2: model.logLoss1X2 },
    comparisons
  };
}

/**
 * Evalúa sensibilidad de rho y homeAdvantage sobre el mismo conjunto de partidos.
 */
export function runSensitivityAnalysis(matches, rhoValues = [-0.12, -0.08, -0.04, 0], homeAdvantages = [1.05, 1.12, 1.2]) {
  const results = [];
  for (const rho of rhoValues) {
    for (const homeAdvantage of homeAdvantages) {
      const res = runWalkForwardBacktest(matches, { rho, homeAdvantage });
      results.push({
        rho,
        homeAdvantage,
        evaluated: res.dixonColes.evaluated,
        brier1X2: res.dixonColes.brier1X2,
        rps1X2: res.dixonColes.rps1X2,
        logLoss1X2: res.dixonColes.logLoss1X2
      });
    }
  }
  return results;
}
