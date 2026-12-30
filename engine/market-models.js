/**
 * AXIOM FOOTBALL — Modelos estadísticos por familia de mercado.
 *
 * Regla: no se aplica Poisson de goles a corners, tarjetas o tiros. Cada
 * familia estima su propia distribución a partir de sus propios datos:
 *
 *   - Conteos con sobredispersión (corners, tarjetas, faltas): binomial
 *     negativa estimada por momentos; Poisson solo si la varianza no supera
 *     la media de forma significativa.
 *   - Conteos simples: Poisson cuando la muestra es pequeña o la dispersión
 *     no es estimable, siempre marcando la incertidumbre.
 *
 * Ninguna función inventa valores: si faltan datos devuelve `null` y el
 * llamador debe marcar el mercado como insuficiente.
 */

export const MIN_MARKET_SAMPLE = 8;

export function poissonPmf(k, lambda) {
  if (k < 0 || lambda < 0) return 0;
  if (lambda === 0) return k === 0 ? 1 : 0;
  let logP = -lambda + k * Math.log(lambda);
  for (let i = 2; i <= k; i += 1) logP -= Math.log(i);
  return Math.exp(logP);
}

export function poissonDistribution(lambda, maxK = 25) {
  const pmf = [];
  let cumulative = 0;
  for (let k = 0; k <= maxK; k += 1) {
    const p = poissonPmf(k, lambda);
    pmf.push(p);
    cumulative += p;
  }
  if (cumulative > 0) {
    for (let k = 0; k < pmf.length; k += 1) pmf[k] /= cumulative;
  }
  return pmf;
}

function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number));
}

function logGamma(z) {
  const coefficients = [
    676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  let x = 0.99999999999980993;
  const zz = z - 1;
  for (let i = 0; i < coefficients.length; i += 1) {
    x += coefficients[i] / (zz + i + 1);
  }
  const t = zz + coefficients.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
}

export function negativeBinomialPmf(k, mean, dispersion) {
  if (k < 0 || mean <= 0 || dispersion <= 0) return k === 0 ? 1 : 0;
  const p = dispersion / (dispersion + mean);
  const logP = logGamma(k + dispersion) - logGamma(dispersion) - logGamma(k + 1);
  return Math.exp(logP + dispersion * Math.log(p) + k * Math.log(1 - p));
}

export function negativeBinomialDistribution(mean, dispersion, maxK = 40) {
  const pmf = [];
  let cumulative = 0;
  for (let k = 0; k <= maxK; k += 1) {
    const p = negativeBinomialPmf(k, mean, dispersion);
    pmf.push(p);
    cumulative += p;
  }
  if (cumulative > 0) {
    for (let k = 0; k < pmf.length; k += 1) pmf[k] /= cumulative;
  }
  return pmf;
}

export function sampleMean(values) {
  const list = Array.isArray(values) ? values.filter((value) => Number.isFinite(value)) : [];
  if (list.length === 0) return null;
  return list.reduce((acc, value) => acc + value, 0) / list.length;
}

export function sampleVariance(values) {
  const list = Array.isArray(values) ? values.filter((value) => Number.isFinite(value)) : [];
  if (list.length < 2) return null;
  const mean = sampleMean(list);
  return list.reduce((acc, value) => acc + (value - mean) ** 2, 0) / (list.length - 1);
}

/**
 * Ajusta una binomial negativa por momentos. Si la varianza no supera la
 * media, devuelve `{ type: "POISSON" }`.
 */
export function fitCountDistribution(values, { maxK = 40, minDispersion = 0.5 } = {}) {
  const list = Array.isArray(values) ? values.filter((value) => Number.isFinite(value)) : [];
  const mean = sampleMean(list);
  const variance = sampleVariance(list);

  if (mean === null || mean <= 0) {
    return { type: "NONE", mean: mean ?? null, pmf: null, dispersion: null, variance };
  }
  if (variance !== null && variance > mean * 1.05 && list.length >= MIN_MARKET_SAMPLE) {
    const dispersion = Math.max(minDispersion, (mean * mean) / Math.max(1e-9, variance - mean));
    return {
      type: "NEGATIVE_BINOMIAL",
      mean,
      variance,
      dispersion,
      pmf: negativeBinomialDistribution(mean, dispersion, maxK)
    };
  }
  return { type: "POISSON", mean, variance, dispersion: null, pmf: poissonDistribution(mean, maxK) };
}

/** Probabilidades over/under. Con línea entera hay `push` (devolución). */
export function overUnder(pmf, line) {
  if (!Array.isArray(pmf) || !Number.isFinite(line)) return null;
  let over = 0;
  let under = 0;
  let push = 0;
  for (let k = 0; k < pmf.length; k += 1) {
    if (k > line) over += pmf[k];
    else if (k < line) under += pmf[k];
    else push += pmf[k];
  }
  const decisive = over + under;
  if (decisive <= 0) return { over: 0, under: 0, push: 1 };
  return { over, under, push };
}

/** Distribución de la diferencia (local - visitante) como mapa desplazado. */
export function differenceDistribution(pmfHome, pmfAway) {
  if (!Array.isArray(pmfHome) || !Array.isArray(pmfAway)) return null;
  const size = pmfHome.length + pmfAway.length - 1;
  const offset = pmfAway.length - 1;
  const pmf = new Array(size).fill(0);
  for (let h = 0; h < pmfHome.length; h += 1) {
    for (let a = 0; a < pmfAway.length; a += 1) {
      pmf[h - a + offset] += pmfHome[h] * pmfAway[a];
    }
  }
  return { pmf, offset };
}

/** Handicap aplicado al local: gana si `home + line > away`. */
export function handicapProbabilities(pmfHome, pmfAway, line) {
  const diff = differenceDistribution(pmfHome, pmfAway);
  if (!diff) return null;
  let home = 0;
  let away = 0;
  let push = 0;
  for (let index = 0; index < diff.pmf.length; index += 1) {
    const value = index - diff.offset + line;
    if (value > 0) home += diff.pmf[index];
    else if (value < 0) away += diff.pmf[index];
    else push += diff.pmf[index];
  }
  return { home, away, push };
}

/** 1X2 a partir de dos distribuciones de conteo (corners, tiros, etc.). */
export function threeWayFromCounts(pmfHome, pmfAway) {
  const diff = differenceDistribution(pmfHome, pmfAway);
  if (!diff) return null;
  let home = 0;
  let draw = 0;
  let away = 0;
  for (let index = 0; index < diff.pmf.length; index += 1) {
    const value = index - diff.offset;
    if (value > 0) home += diff.pmf[index];
    else if (value < 0) away += diff.pmf[index];
    else draw += diff.pmf[index];
  }
  return { home, draw, away };
}

/**
 * Cuota justa con devolución. Si la línea es entera, la parte de la
 * probabilidad que se devuelve no se paga: la cuota justa es
 * `(1 - push) / p_ganar`, no `1 / p_ganar`.
 */
export function fairOdds(probability, push = 0) {
  if (!Number.isFinite(probability) || probability <= 0) return null;
  const refund = clamp01(push);
  if (refund >= 1) return null;
  return (1 - refund) / probability;
}

/**
 * Valor esperado por unidad apostada: `p_ganar × cuota − (1 − push)`.
 * La devolución no gana ni pierde, así que se descuenta del coste.
 */
export function expectedValue(probability, odds, push = 0) {
  if (!Number.isFinite(probability) || probability <= 0) return null;
  if (!Number.isFinite(odds) || odds <= 1) return null;
  return probability * odds - (1 - clamp01(push));
}

/** Peso exponencial por antigüedad (vida media en días). */
export function recencyWeight(dateMs, referenceMs, halfLifeDays = 365) {
  if (!Number.isFinite(dateMs) || !Number.isFinite(referenceMs)) return 0;
  const days = Math.max(0, (referenceMs - dateMs) / 86400000);
  return Math.pow(0.5, days / halfLifeDays);
}

/** Media ponderada con contracción hacia la media previa. */
export function shrinkMean({ values, weights, prior, strength = 4 }) {
  const pairs = (values || [])
    .map((value, index) => ({ value, weight: weights?.[index] ?? 1 }))
    .filter((pair) => Number.isFinite(pair.value) && pair.weight > 0);
  if (pairs.length === 0) return { mean: null, weightSum: 0, matches: 0 };
  const weightSum = pairs.reduce((acc, pair) => acc + pair.weight, 0);
  const weighted = pairs.reduce((acc, pair) => acc + pair.value * pair.weight, 0);
  const mean = (weighted + strength * (Number.isFinite(prior) ? prior : 0)) / (weightSum + strength);
  return { mean, weightSum, matches: pairs.length };
}

/**
 * Tasas por equipo de un campo estadístico: a favor y en contra, con peso por
 * antigüedad. Solo usa partidos con el dato presente.
 */
export function teamStatRates(records, { teamId, field, beforeDate, halfLifeDays = 365, prior = null, strength = 4, extract = null } = {}) {
  const referenceMs = new Date(beforeDate).getTime();
  if (!Number.isFinite(referenceMs)) return { forMean: null, againstMean: null, matches: 0, weightSum: 0 };

  const forValues = [];
  const forWeights = [];
  const againstValues = [];
  const againstWeights = [];

  for (const record of Array.isArray(records) ? records : []) {
    const dateMs = new Date(record?.date).getTime();
    if (!Number.isFinite(dateMs) || dateMs >= referenceMs) continue;

    const isHome = String(record.homeTeamId) === String(teamId);
    const isAway = String(record.awayTeamId) === String(teamId);
    if (!isHome && !isAway) continue;

    const own = extract ? extract(record?.stats, isHome ? "home" : "away") : record?.stats?.[isHome ? "home" : "away"]?.[field];
    const rival = extract ? extract(record?.stats, isHome ? "away" : "home") : record?.stats?.[isHome ? "away" : "home"]?.[field];
    if (!Number.isFinite(own)) continue;

    const weight = recencyWeight(dateMs, referenceMs, halfLifeDays);
    forValues.push(own);
    forWeights.push(weight);
    if (Number.isFinite(rival)) {
      againstValues.push(rival);
      againstWeights.push(weight);
    }
  }

  const forRate = shrinkMean({ values: forValues, weights: forWeights, prior, strength });
  const againstRate = shrinkMean({ values: againstValues, weights: againstWeights, prior, strength });

  return {
    forMean: forRate.mean,
    againstMean: againstRate.mean,
    matches: forRate.matches,
    weightSum: forRate.weightSum
  };
}

/** Nivel de confianza explícito y conservador. */
export function confidenceFor({ matches = 0, dispersion = null, coverage = 1 } = {}) {
  const reasons = [];
  let score = 0;

  if (matches >= 50) score += 0.6;
  else if (matches >= 20) score += 0.4;
  else if (matches >= MIN_MARKET_SAMPLE) score += 0.2;
  else reasons.push(`Muestra insuficiente: ${matches} partidos con el dato (mínimo ${MIN_MARKET_SAMPLE}).`);

  if (dispersion !== null) {
    score += 0.2;
    reasons.push("Sobredispersión estimada con la muestra disponible.");
  } else {
    reasons.push("Sin evidencia de sobredispersión: se usa Poisson con incertidumbre alta.");
  }

  if (coverage >= 0.9) score += 0.2;
  else if (coverage >= 0.6) score += 0.1;
  else reasons.push(`Cobertura del dato baja: ${Math.round(coverage * 100)}%.`);

  score = Math.max(0, Math.min(1, score));
  if (matches >= MIN_MARKET_SAMPLE && matches < 50) {
    reasons.push(`Muestra de ${matches} partidos: la confianza no puede ser ALTA por debajo de 50.`);
  }
  const level = matches < MIN_MARKET_SAMPLE
    ? "INSUFICIENTE"
    : matches < 50
      ? score >= 0.55 ? "MEDIA" : "BAJA"
      : score >= 0.8 ? "ALTA" : score >= 0.55 ? "MEDIA" : "BAJA";

  return { level, score: Number(score.toFixed(2)), reasons };
}


/* ------------------------------------------------------------------ *
 * Liquidación de tarjetas
 *
 * Cada casa cuenta amarillas y rojas a su manera. AXIOM no elige por ti:
 * el perfil se declara y se aplica igual en el modelo, en el total por
 * equipo y en la validación, para no mezclar reglas.
 * ------------------------------------------------------------------ */

export const CARD_SETTLEMENT_PROFILES = Object.freeze({
  STANDARD: Object.freeze({ id: "STANDARD", label: "Amarilla 1 · roja 1", yellow: 1, red: 1 }),
  RED_DOUBLE: Object.freeze({ id: "RED_DOUBLE", label: "Amarilla 1 · roja 2", yellow: 1, red: 2 }),
  YELLOW_ONLY: Object.freeze({ id: "YELLOW_ONLY", label: "Solo amarillas", yellow: 1, red: 0 })
});

/** Devuelve el perfil pedido o el estándar, sin inventar reglas nuevas. */
export function resolveCardSettlement(id) {
  const key = String(id ?? "").toUpperCase();
  return CARD_SETTLEMENT_PROFILES[key] || CARD_SETTLEMENT_PROFILES.STANDARD;
}

/**
 * Tarjetas liquidadas de un equipo. Devuelve `null` si no hay amarillas
 * registradas; una roja ausente se asume 0 y el mercado lo declara.
 */
export function settleCards(teamStats, profile = CARD_SETTLEMENT_PROFILES.STANDARD) {
  const yellow = teamStats?.yellowCards;
  if (!Number.isFinite(yellow)) return null;
  const red = Number.isFinite(teamStats?.redCards) ? teamStats.redCards : 0;
  return yellow * profile.yellow + red * profile.red;
}
