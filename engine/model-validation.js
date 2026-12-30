/**
 * AXIOM FOOTBALL — Estado oficial del modelo y diagnóstico de umbrales.
 *
 * Regla única: el estado oficial es NO_VALIDADO. Solo una aprobación humana
 * registrada en `APPROVED_PROTOCOL_RUNS` puede cambiarlo, y esa lista se edita
 * a mano tras revisar una ejecución del protocolo
 * (`docs/BACKTEST_VALIDATION_PROTOCOL.md`).
 *
 * Ningún umbral, ningún backtest y ningún dato del navegador activa la
 * validación: los umbrales solo describen si merece la pena pedir revisión.
 */

export const MODEL_STATUS = Object.freeze({
  VALIDATED: "VALIDADO_POR_PROTOCOLO",
  NOT_VALIDATED: "NO_VALIDADO"
});

export const MODEL_STATUS_LABEL = Object.freeze({
  VALIDATED: "MODELO VALIDADO",
  NOT_VALIDATED: "MODELO NO VALIDADO"
});

/**
 * Huellas de ejecuciones aprobadas del protocolo. Vacía por diseño: añadir una
 * entrada exige revisión humana del informe, de los controles anti-fuga y del
 * bloque de prueba no utilizado.
 */
export const APPROVED_PROTOCOL_RUNS = Object.freeze([]);

export const VALIDATION_SOURCES = Object.freeze({
  LEGACY_BACKTEST: "LEGACY_BACKTEST",
  WALK_FORWARD: "WALK_FORWARD",
  UNKNOWN: "UNKNOWN"
});

export const VALIDATION_THRESHOLDS = Object.freeze({
  minRealMatches: 300,
  minEvaluatedPredictions: 150,
  minLeaguesCovered: 1,
  maxBrier1X2: 0.62,
  maxLogLoss1X2: 1.05,
  // Benchmark uniforme 1X2 (p = 1/3 cada resultado) -> Brier = 2/3 ≈ 0.6667, LogLoss = ln(3) ≈ 1.0986
  uniformBenchmarkBrier1X2: 0.6667,
  uniformBenchmarkLogLoss1X2: 1.0986
});

export const PROTOCOL_REQUIREMENTS = Object.freeze([
  "Ejecución walk-forward con bloques temporales y criterios fijados antes de ver el test.",
  "Comparación pareada contra baselines calculados solo con partidos anteriores.",
  "Intervalo de confianza del delta frente al baseline, no una cifra agregada.",
  "Revisión humana registrada en APPROVED_PROTOCOL_RUNS."
]);

const LEGACY_REASON =
  "El backtest interno del navegador (engine/backtest.js) es un diagnóstico: no aplica los bloques temporales del protocolo y no puede cambiar el estado oficial.";

/** Estado oficial. Solo una huella aprobada a mano puede devolver VALIDADO. */
export function officialModelStatus(protocolRunChecksum = null) {
  const approved =
    typeof protocolRunChecksum === "string" &&
    protocolRunChecksum.length > 0 &&
    APPROVED_PROTOCOL_RUNS.includes(protocolRunChecksum);
  return {
    status: approved ? MODEL_STATUS.VALIDATED : MODEL_STATUS.NOT_VALIDATED,
    label: approved ? MODEL_STATUS_LABEL.VALIDATED : MODEL_STATUS_LABEL.NOT_VALIDATED,
    isModelValidated: approved,
    approvedRun: approved ? protocolRunChecksum : null
  };
}

function hasNumber(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

/**
 * Diagnóstico del estado del modelo.
 *
 * Nunca activa la validación. Devuelve los motivos por los que el protocolo no
 * se cumple y si los umbrales numéricos se superarían, que es solo información
 * para decidir si conviene abrir una revisión.
 */
export function evaluateModelValidationStatus(metrics = {}, thresholds = VALIDATION_THRESHOLDS) {
  const reasons = [];
  const source = metrics.fromLegacyBacktest
    ? VALIDATION_SOURCES.LEGACY_BACKTEST
    : metrics.source === VALIDATION_SOURCES.WALK_FORWARD
      ? VALIDATION_SOURCES.WALK_FORWARD
      : VALIDATION_SOURCES.UNKNOWN;

  if (source === VALIDATION_SOURCES.LEGACY_BACKTEST) reasons.push(LEGACY_REASON);

  if (metrics.dataOrigin !== "REAL") {
    reasons.push("Origen de datos no es REAL (prohibido validar con datos sintéticos o ausentes).");
  }

  if (metrics.provenanceVerified === false) {
    reasons.push(
      "Procedencia no verificada: el archivo se declara real, pero AXIOM no puede certificar su autenticidad."
    );
  }

  const realMatches = Number(metrics.realMatches ?? 0);
  const enoughMatches = Number.isFinite(realMatches) && realMatches >= thresholds.minRealMatches;
  if (!enoughMatches) {
    reasons.push(`Muestra histórica insuficiente: ${realMatches} / ${thresholds.minRealMatches} partidos reales.`);
  }

  const evaluated = Number(metrics.evaluated ?? 0);
  const enoughEvaluated = Number.isFinite(evaluated) && evaluated >= thresholds.minEvaluatedPredictions;
  if (!enoughEvaluated) {
    reasons.push(
      `Predicciones evaluadas fuera de muestra insuficientes: ${evaluated} / ${thresholds.minEvaluatedPredictions}.`
    );
  }

  const leaguesCovered = Number(metrics.leaguesCovered ?? 0);
  const enoughLeagues = Number.isFinite(leaguesCovered) && leaguesCovered >= thresholds.minLeaguesCovered;
  if (!enoughLeagues) {
    reasons.push(`Cobertura de ligas insuficiente: ${leaguesCovered} / ${thresholds.minLeaguesCovered}.`);
  }

  const brier = Number(metrics.brier1X2);
  let brierOk = false;
  if (!hasNumber(metrics.brier1X2)) {
    reasons.push("Brier Score (1X2) no disponible.");
  } else {
    brierOk = brier < thresholds.maxBrier1X2 && brier < thresholds.uniformBenchmarkBrier1X2;
    if (brier > thresholds.maxBrier1X2) {
      reasons.push(`Brier Score (1X2) ${brier} supera el máximo permitido (${thresholds.maxBrier1X2}).`);
    }
    if (brier >= thresholds.uniformBenchmarkBrier1X2) {
      reasons.push(`Brier Score (1X2) ${brier} no mejora el benchmark uniforme (${thresholds.uniformBenchmarkBrier1X2}).`);
    }
  }

  const logLoss = Number(metrics.logLoss1X2);
  let logLossOk = false;
  if (!hasNumber(metrics.logLoss1X2)) {
    reasons.push("Log-Loss (1X2) no disponible.");
  } else {
    logLossOk = logLoss < thresholds.maxLogLoss1X2 && logLoss < thresholds.uniformBenchmarkLogLoss1X2;
    if (logLoss > thresholds.maxLogLoss1X2) {
      reasons.push(`Log-Loss (1X2) ${logLoss} supera el máximo permitido (${thresholds.maxLogLoss1X2}).`);
    }
    if (logLoss >= thresholds.uniformBenchmarkLogLoss1X2) {
      reasons.push(`Log-Loss (1X2) ${logLoss} no mejora el benchmark uniforme (${thresholds.uniformBenchmarkLogLoss1X2}).`);
    }
  }

  const thresholdsMet =
    metrics.dataOrigin === "REAL" &&
    metrics.provenanceVerified !== false &&
    enoughMatches &&
    enoughEvaluated &&
    enoughLeagues &&
    brierOk &&
    logLossOk;

  const official = officialModelStatus(metrics.protocolRunChecksum ?? null);

  return {
    ...official,
    source,
    reasons,
    thresholdsMet,
    canRequestReview: thresholdsMet && source !== VALIDATION_SOURCES.LEGACY_BACKTEST,
    protocolRequirements: PROTOCOL_REQUIREMENTS,
    thresholds,
    note:
      "Los umbrales numéricos no validan el modelo. Cualquier cambio de estado exige una ejecución del protocolo revisada y registrada en APPROVED_PROTOCOL_RUNS."
  };
}
