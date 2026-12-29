/**
 * AXIOM FOOTBALL — Motor de Valor y Decisión.
 *
 * Compara probabilidades propias con cuotas verificables.
 * Nunca inventa cuotas ni recomienda apuestas por probabilidad alta sin EV positivo.
 */

export const VALUE_DECISIONS = {
  VALUE_BET: "APUESTA CON VALOR",
  NO_VALUE: "SIN VALOR DETECTABLE",
  NO_BET: "SIN APUESTA",
  INSUFFICIENT_DATA: "DATOS INSUFICIENTES",
  ODDS_UNAVAILABLE: "CUOTA NO DISPONIBLE"
};

export function computeBookmakerOverround(oddsArray) {
  const valid = (Array.isArray(oddsArray) ? oddsArray : []).filter((o) => Number.isFinite(o) && o > 1.0);
  if (valid.length < 2) return null;
  const impliedSum = valid.reduce((acc, o) => acc + 1 / o, 0);
  return Number((impliedSum - 1).toFixed(4));
}

/**
 * Cuota mínima que cumple exactamente `EV >= minEvThreshold`.
 * Despejando de `p * cuota - (1 - push) >= t`: `cuota >= (1 + t - push) / p`.
 * Es informativa: la decisión la sigue tomando `evaluateMarketValue`.
 */
export function minimumOddsForEv({ modelProbability, push = 0, minEvThreshold = 0.05 }) {
  if (!Number.isFinite(modelProbability) || modelProbability <= 0 || modelProbability >= 1) return null;
  if (!Number.isFinite(minEvThreshold)) return null;
  const refund = Number.isFinite(push) ? Math.min(1, Math.max(0, push)) : 0;
  const odds = (1 + minEvThreshold - refund) / modelProbability;
  return Number.isFinite(odds) && odds > 1 ? Number(odds.toFixed(3)) : null;
}

/**
 * Valor de una selección frente a una cuota. `push` es la probabilidad de
 * devolución (0 en 1X2 y en líneas .5): se descuenta del coste y de la cuota
 * justa, igual que en `engine/market-models.js`.
 */
export function evaluateMarketValue({
  modelProbability,
  decimalOdds,
  sampleQuality = "LOW",
  uncertainty = 0.5,
  minEvThreshold = 0.05,
  isValidated = false,
  push = 0
}) {
  if (!Number.isFinite(modelProbability) || modelProbability <= 0 || modelProbability >= 1) {
    return {
      decision: VALUE_DECISIONS.INSUFFICIENT_DATA,
      impliedProbability: null,
      fairOdds: null,
      edge: null,
      expectedValue: null,
      uncertainty
    };
  }

  const refund = Number.isFinite(push) ? Math.min(1, Math.max(0, push)) : 0;
  if (refund >= 1) {
    return {
      decision: VALUE_DECISIONS.INSUFFICIENT_DATA,
      impliedProbability: null,
      fairOdds: null,
      edge: null,
      expectedValue: null,
      uncertainty
    };
  }
  const fairOddsValue = (1 - refund) / modelProbability;

  if (!Number.isFinite(decimalOdds) || decimalOdds <= 1.0) {
    return {
      decision: VALUE_DECISIONS.ODDS_UNAVAILABLE,
      impliedProbability: null,
      fairOdds: Number(fairOddsValue.toFixed(3)),
      edge: null,
      expectedValue: null,
      uncertainty
    };
  }

  const impliedProbability = 1 / decimalOdds;
  const fairOdds = fairOddsValue;
  const edge = modelProbability - impliedProbability;
  const expectedValue = modelProbability * decimalOdds - (1 - refund);

  let decision = VALUE_DECISIONS.NO_VALUE;
  if (!isValidated || sampleQuality === "INSUFFICIENT") {
    decision = VALUE_DECISIONS.NO_BET;
  } else if (expectedValue >= minEvThreshold && sampleQuality !== "LOW") {
    decision = VALUE_DECISIONS.VALUE_BET;
  }

  return {
    decision,
    impliedProbability: Number(impliedProbability.toFixed(4)),
    fairOdds: Number(fairOdds.toFixed(3)),
    edge: Number(edge.toFixed(4)),
    expectedValue: Number(expectedValue.toFixed(4)),
    uncertainty
  };
}
