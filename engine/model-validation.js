/**
 * AXIOM FOOTBALL — Criterios Objetivos de Validación Científica.
 *
 * Un modelo NO se considera validado solo porque pasen sus tests unitarios.
 * Debe evaluarse sobre datos históricos REALES (walk-forward out-of-sample)
 * y superar umbrales objetivos de calidad y un benchmark sencillo.
 */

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

export function evaluateModelValidationStatus(metrics = {}, thresholds = VALIDATION_THRESHOLDS) {
  const reasons = [];

  if (metrics.dataOrigin !== "REAL") {
    reasons.push("Origen de datos no es REAL (prohibido validar con datos sintéticos o ausentes).");
  }

  if (metrics.provenanceVerified === false) {
    reasons.push(
      "Procedencia no verificada: el archivo se declara real, pero AXIOM no puede certificar su autenticidad."
    );
  }

  const realMatches = Number(metrics.realMatches ?? 0);
  if (!Number.isFinite(realMatches) || realMatches < thresholds.minRealMatches) {
    reasons.push(`Muestra histórica insuficiente: ${realMatches} / ${thresholds.minRealMatches} partidos reales.`);
  }

  const evaluated = Number(metrics.evaluated ?? 0);
  if (!Number.isFinite(evaluated) || evaluated < thresholds.minEvaluatedPredictions) {
    reasons.push(`Predicciones evaluadas fuera de muestra insuficientes: ${evaluated} / ${thresholds.minEvaluatedPredictions}.`);
  }

  const leaguesCovered = Number(metrics.leaguesCovered ?? 0);
  if (!Number.isFinite(leaguesCovered) || leaguesCovered < thresholds.minLeaguesCovered) {
    reasons.push(`Cobertura de ligas insuficiente: ${leaguesCovered} / ${thresholds.minLeaguesCovered}.`);
  }

  const brier = Number(metrics.brier1X2);
  if (!Number.isFinite(brier)) {
    reasons.push("Brier Score (1X2) no disponible.");
  } else {
    if (brier > thresholds.maxBrier1X2) {
      reasons.push(`Brier Score (1X2) ${brier} supera el máximo permitido (${thresholds.maxBrier1X2}).`);
    }
    if (brier >= thresholds.uniformBenchmarkBrier1X2) {
      reasons.push(`Brier Score (1X2) ${brier} no mejora el benchmark uniforme (${thresholds.uniformBenchmarkBrier1X2}).`);
    }
  }

  const logLoss = Number(metrics.logLoss1X2);
  if (!Number.isFinite(logLoss)) {
    reasons.push("Log-Loss (1X2) no disponible.");
  } else {
    if (logLoss > thresholds.maxLogLoss1X2) {
      reasons.push(`Log-Loss (1X2) ${logLoss} supera el máximo permitido (${thresholds.maxLogLoss1X2}).`);
    }
    if (logLoss >= thresholds.uniformBenchmarkLogLoss1X2) {
      reasons.push(`Log-Loss (1X2) ${logLoss} no mejora el benchmark uniforme (${thresholds.uniformBenchmarkLogLoss1X2}).`);
    }
  }

  const isValidated = reasons.length === 0;
  return {
    isModelValidated: isValidated,
    label: isValidated ? "MODELO VALIDADO" : "MODELO NO VALIDADO",
    reasons,
    thresholds
  };
}
