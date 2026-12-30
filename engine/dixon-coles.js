/**
 * AXIOM FOOTBALL — Motor Predictivo Profesional Dixon-Coles.
 *
 * Incluye:
 * - Modelado de ataque/defensa con decaimiento temporal, ventaja local/visitante y calidad de rival.
 * - Derivación coherente de 1X2, Over/Under (0.5, 1.5, 2.5, 3.5), BTTS y marcadores exactos desde la matriz.
 * - Evaluación de calidad de muestra, incertidumbre, advertencias y controles automáticos de coherencia.
 * - Mantiene `recommendation: "SIN APUESTA"` cuando no hay cuotas verificadas.
 */

export const MIN_SAMPLE_MATCHES = 8;
export const DEFAULT_MAX_GOALS = 10;
export const DEFAULT_HALF_LIFE_DAYS = 90;

export function dixonColesTau(homeGoals, awayGoals, lambda, mu, rho) {
  if (homeGoals === 0 && awayGoals === 0) return Math.max(0, 1 - lambda * mu * rho);
  if (homeGoals === 1 && awayGoals === 0) return Math.max(0, 1 + mu * rho);
  if (homeGoals === 0 && awayGoals === 1) return Math.max(0, 1 + lambda * rho);
  if (homeGoals === 1 && awayGoals === 1) return Math.max(0, 1 - rho);
  return 1;
}

function factorial(n) {
  let result = 1;
  for (let i = 2; i <= n; i += 1) result *= i;
  return result;
}

function poissonPmf(k, lambda) {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / factorial(k);
}

export function computeWeightedRates(matches, referenceDateMs, halfLifeDays = DEFAULT_HALF_LIFE_DAYS) {
  const valid = (Array.isArray(matches) ? matches : []).filter(
    (m) =>
      m &&
      Number.isFinite(m.goalsFor) &&
      m.goalsFor >= 0 &&
      Number.isFinite(m.goalsAgainst) &&
      m.goalsAgainst >= 0
  );

  if (valid.length === 0) {
    return { count: 0, weightedFor: 0, weightedAgainst: 0, avgAgeDays: null, stabilityStdDev: null };
  }

  const xi = Math.LN2 / Math.max(1, halfLifeDays);
  let totalWeight = 0;
  let sumFor = 0;
  let sumAgainst = 0;
  let ageSum = 0;
  const diffs = [];

  for (const match of valid) {
    const matchMs = match.date ? new Date(match.date).getTime() : referenceDateMs;
    const daysAgo = Number.isFinite(matchMs)
      ? Math.max(0, (referenceDateMs - matchMs) / (1000 * 60 * 60 * 24))
      : 0;
    const oppQuality = Number.isFinite(match.opponentStrength) && match.opponentStrength > 0
      ? match.opponentStrength
      : 1.0;
    const weight = Math.exp(-xi * daysAgo);

    totalWeight += weight;
    sumFor += weight * (match.goalsFor * oppQuality);
    sumAgainst += weight * (match.goalsAgainst / oppQuality);
    ageSum += daysAgo;
    diffs.push(match.goalsFor - match.goalsAgainst);
  }

  const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const variance = diffs.reduce((a, b) => a + Math.pow(b - meanDiff, 2), 0) / diffs.length;

  return {
    count: valid.length,
    weightedFor: totalWeight > 0 ? sumFor / totalWeight : 0,
    weightedAgainst: totalWeight > 0 ? sumAgainst / totalWeight : 0,
    avgAgeDays: Number((ageSum / valid.length).toFixed(1)),
    stabilityStdDev: Number(Math.sqrt(variance).toFixed(3))
  };
}

export function verifyProbabilityCoherence(p) {
  if (!p || typeof p !== "object") return { coherent: false, errors: ["Probabilidades nulas"] };
  const errors = [];
  const keys = [
    "homeWin", "draw", "awayWin",
    "over05", "under05", "over15", "under15",
    "over25", "under25", "over35", "under35",
    "bttsYes", "bttsNo"
  ];
  for (const k of keys) {
    if (!Number.isFinite(p[k]) || p[k] < 0 || p[k] > 1 + 1e-6) {
      errors.push(`Probabilidad inválida en ${k}: ${p[k]}`);
    }
  }
  const checkSum = (label, sum) => {
    if (Math.abs(sum - 1.0) > 1e-5) errors.push(`Suma ${label} != 1.0 (${sum})`);
  };
  checkSum("1X2", p.homeWin + p.draw + p.awayWin);
  checkSum("OU0.5", p.over05 + p.under05);
  checkSum("OU1.5", p.over15 + p.under15);
  checkSum("OU2.5", p.over25 + p.under25);
  checkSum("OU3.5", p.over35 + p.under35);
  checkSum("BTTS", p.bttsYes + p.bttsNo);

  return { coherent: errors.length === 0, errors };
}

export function predictMatchDixonColes({
  homeMatches,
  awayMatches,
  leagueAvgGoalsPerTeam = 1.35,
  homeAdvantage = 1.12,
  rho = -0.08,
  referenceDate = new Date().toISOString(),
  maxGoals = DEFAULT_MAX_GOALS
}) {
  const refMs = new Date(referenceDate).getTime();
  const safeRefMs = Number.isFinite(refMs) ? refMs : Date.now();

  const homeRates = computeWeightedRates(homeMatches, safeRefMs);
  const awayRates = computeWeightedRates(awayMatches, safeRefMs);

  if (homeRates.count < MIN_SAMPLE_MATCHES || awayRates.count < MIN_SAMPLE_MATCHES) {
    return {
      status: "SIN_APUESTA",
      reason: `Muestra insuficiente (mínimo ${MIN_SAMPLE_MATCHES} partidos por equipo; actual: local=${homeRates.count}, visitante=${awayRates.count}).`,
      sampleSize: { home: homeRates.count, away: awayRates.count },
      expectedGoals: null,
      probabilities: null,
      topExactScores: [],
      quality: {
        sampleQuality: "INSUFFICIENT",
        uncertainty: 1.0,
        reliability: "LOW",
        warnings: ["Muestra insuficiente (< 8 partidos por equipo)."]
      },
      recommendation: "SIN APUESTA"
    };
  }

  const baseAvg = Number.isFinite(leagueAvgGoalsPerTeam) && leagueAvgGoalsPerTeam > 0
    ? leagueAvgGoalsPerTeam
    : 1.35;

  const homeAttack = Math.max(0.2, homeRates.weightedFor / baseAvg);
  const homeDefense = Math.max(0.2, homeRates.weightedAgainst / baseAvg);
  const awayAttack = Math.max(0.2, awayRates.weightedFor / baseAvg);
  const awayDefense = Math.max(0.2, awayRates.weightedAgainst / baseAvg);

  const lambda = Math.max(0.05, Math.min(6.0, baseAvg * homeAttack * awayDefense * homeAdvantage));
  const mu = Math.max(0.05, Math.min(6.0, baseAvg * awayAttack * homeDefense));

  let totalMass = 0;
  const rawMatrix = [];
  for (let i = 0; i <= maxGoals; i += 1) {
    const row = [];
    const pHome = poissonPmf(i, lambda);
    for (let j = 0; j <= maxGoals; j += 1) {
      const cell = pHome * poissonPmf(j, mu) * dixonColesTau(i, j, lambda, mu, rho);
      row.push(cell);
      totalMass += cell;
    }
    rawMatrix.push(row);
  }

  let homeWin = 0, draw = 0, awayWin = 0;
  let over05 = 0, over15 = 0, over25 = 0, over35 = 0, over45 = 0;
  let bttsYes = 0;
  const exactScores = [];
  const matrix = [];

  for (let i = 0; i <= maxGoals; i += 1) {
    const row = [];
    for (let j = 0; j <= maxGoals; j += 1) {
      const prob = rawMatrix[i][j] / totalMass;
      row.push(prob);
      if (i > j) homeWin += prob;
      else if (i === j) draw += prob;
      else awayWin += prob;

      const total = i + j;
      if (total >= 1) over05 += prob;
      if (total >= 2) over15 += prob;
      if (total >= 3) over25 += prob;
      if (total >= 4) over35 += prob;
      if (total >= 5) over45 += prob;
      if (i >= 1 && j >= 1) bttsYes += prob;

      exactScores.push({ score: `${i}-${j}`, homeGoals: i, awayGoals: j, probability: Number(prob.toFixed(5)) });
    }
    matrix.push(row);
  }

  exactScores.sort((a, b) => b.probability - a.probability);

  const probabilities = {
    homeWin,
    draw,
    awayWin,
    over05,
    under05: 1 - over05,
    over15,
    under15: 1 - over15,
    over25,
    under25: 1 - over25,
    over35,
    under35: 1 - over35,
    over45,
    under45: 1 - over45,
    bttsYes,
    bttsNo: 1 - bttsYes
  };

  const coherence = verifyProbabilityCoherence(probabilities);
  const minSample = Math.min(homeRates.count, awayRates.count);
  const warnings = [];
  if (minSample < 12) warnings.push("Muestra moderada (< 12 partidos); mayor incertidumbre.");
  if (!coherence.coherent) warnings.push(...coherence.errors);

  const sampleQuality = minSample >= 20 ? "HIGH" : minSample >= 12 ? "MEDIUM" : "LOW";
  const uncertainty = Number(Math.min(0.95, 1 / Math.sqrt(minSample)).toFixed(3));

  return {
    status: coherence.coherent ? "OK" : "SIN_APUESTA",
    reason: coherence.coherent
      ? "Cálculo Dixon-Coles completado; pendiente calibración con cuotas reales."
      : `Error de coherencia: ${coherence.errors.join("; ")}`,
    sampleSize: { home: homeRates.count, away: awayRates.count },
    teamModel: {
      home: { attack: Number(homeAttack.toFixed(3)), defense: Number(homeDefense.toFixed(3)), stabilityStdDev: homeRates.stabilityStdDev },
      away: { attack: Number(awayAttack.toFixed(3)), defense: Number(awayDefense.toFixed(3)), stabilityStdDev: awayRates.stabilityStdDev }
    },
    expectedGoals: { home: Number(lambda.toFixed(4)), away: Number(mu.toFixed(4)) },
    probabilities,
    matrix,
    maxGoals,
    topExactScores: exactScores.slice(0, 5),
    quality: {
      sampleQuality,
      avgAgeDays: { home: homeRates.avgAgeDays, away: awayRates.avgAgeDays },
      uncertainty,
      reliability: sampleQuality === "HIGH" ? "GOOD" : "MODERATE",
      warnings
    },
    recommendation: "SIN APUESTA"
  };
}

/**
 * Agrega la matriz de marcadores. `win` y `push` reciben los goles de cada
 * equipo; una celda que cumple `push` se contabiliza como devolución.
 */
export function aggregateMatrix(matrix, { win = null, push = null } = {}) {
  let pWin = 0;
  let pPush = 0;
  for (let home = 0; home < matrix.length; home += 1) {
    for (let away = 0; away < matrix[home].length; away += 1) {
      const probability = matrix[home][away];
      if (!probability) continue;
      if (push && push(home, away)) pPush += probability;
      else if (!win || win(home, away)) pWin += probability;
    }
  }
  return { win: pWin, push: pPush, lose: Math.max(0, 1 - pWin - pPush) };
}

/** Hándicap aplicado al local (`line` se suma a los goles del local). */
export function handicapFromMatrix(matrix, line) {
  return aggregateMatrix(matrix, {
    win: (home, away) => home - away + line > 0,
    push: (home, away) => home - away + line === 0
  });
}

/** Total de goles por encima de `line` (líneas .5 no devuelven). */
export function totalFromMatrix(matrix, line) {
  return aggregateMatrix(matrix, {
    win: (home, away) => home + away > line,
    push: (home, away) => home + away === line
  });
}

/** Goles de un equipo por encima de `line`. */
export function teamGoalsFromMatrix(matrix, side, line) {
  return aggregateMatrix(matrix, {
    win: (home, away) => (side === "home" ? home : away) > line,
    push: (home, away) => (side === "home" ? home : away) === line
  });
}
