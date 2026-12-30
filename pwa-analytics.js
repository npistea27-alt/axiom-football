/**
 * AXIOM FOOTBALL — Componentes reutilizables de Análisis y Panel de Calidad para la PWA.
 *
 * Diseñado para integrarse de forma segura sin reconstruir la PWA ni exponer
 * recomendaciones no validadas en producción.
 */

import { MODEL_STATUS_LABEL, officialModelStatus } from "./engine/model-validation.js";

export const DATA_ORIGIN_BADGES = {
  REAL: { label: "DATOS REALES", tone: "ok" },
  SYNTHETIC: { label: "DATOS SINTÉTICOS", tone: "warn" },
  ESTIMATED: { label: "DATOS ESTIMADOS", tone: "info" },
  UNAVAILABLE: { label: "DATOS NO DISPONIBLES", tone: "muted" }
};

export const UI_STATES = {
  LOADING: "Cargando análisis...",
  AVAILABLE: "Disponible",
  ERROR: "Error al consultar datos",
  INCOMPLETE: "Datos incompletos",
  NO_PREDICTION: "Sin predicción (SIN APUESTA)",
  OFFLINE: "Sin conexión"
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderMatchAnalysisCard(analysis, uiState = "AVAILABLE") {
  if (uiState === "LOADING") return `<div class="axiom-card axiom-state-loading">${UI_STATES.LOADING}</div>`;
  if (uiState === "OFFLINE") return `<div class="axiom-card axiom-state-offline">${UI_STATES.OFFLINE}</div>`;
  if (uiState === "ERROR") return `<div class="axiom-card axiom-state-error">${UI_STATES.ERROR}</div>`;
  if (!analysis || analysis.abstained || analysis.status !== "OK") {
    const reason = analysis?.conclusion || UI_STATES.NO_PREDICTION;
    return `<div class="axiom-card axiom-state-nopred"><strong>SIN APUESTA</strong><p>${escapeHtml(reason)}</p></div>`;
  }

  const p = analysis.prediction.probabilities;
  const xg = analysis.prediction.expectedGoals;
  const q = analysis.prediction.quality;

  return `
    <article class="axiom-card axiom-match-analysis">
      <header>
        <h3>${escapeHtml(analysis.match)}</h3>
        <span class="axiom-badge">${escapeHtml(q.sampleQuality)} (n=${analysis.prediction.sampleSize.home}/${analysis.prediction.sampleSize.away})</span>
      </header>
      <div class="axiom-xg">xG esperados: <strong>${xg.home}</strong> — <strong>${xg.away}</strong></div>
      <div class="axiom-probs">
        <span>1: ${(p.homeWin * 100).toFixed(1)}%</span>
        <span>X: ${(p.draw * 100).toFixed(1)}%</span>
        <span>2: ${(p.awayWin * 100).toFixed(1)}%</span>
      </div>
      <div class="axiom-markets">
        <span>O2.5: ${(p.over25 * 100).toFixed(1)}%</span>
        <span>BTTS Sí: ${(p.bttsYes * 100).toFixed(1)}%</span>
      </div>
      <p class="axiom-conclusion">${escapeHtml(analysis.conclusion)}</p>
    </article>
  `.trim();
}

export function renderModelQualityPanel(metrics = {}) {
  const origin = DATA_ORIGIN_BADGES[metrics.dataOrigin || "UNAVAILABLE"] || DATA_ORIGIN_BADGES.UNAVAILABLE;
  // El estado se recalcula aquí: ni `modelStatus` ni `isModelValidated` del
  // llamante pueden activar la etiqueta de validación. Solo una huella
  // presente en APPROVED_PROTOCOL_RUNS lo consigue.
  const official = officialModelStatus(metrics.protocolRunChecksum ?? null);
  const validatedBadge = official.isModelValidated
    ? { label: MODEL_STATUS_LABEL.VALIDATED, tone: "ok" }
    : { label: MODEL_STATUS_LABEL.NOT_VALIDATED, tone: "warn" };
  return `
    <section class="axiom-card axiom-quality-panel">
      <header>
        <h3>Panel de Calidad del Modelo</h3>
        <div class="axiom-badges">
          <span class="axiom-badge axiom-badge-${origin.tone}">${origin.label}</span>
          <span class="axiom-badge axiom-badge-${validatedBadge.tone}">${validatedBadge.label}</span>
        </div>
      </header>
      <ul>
        <li>Partidos históricos reales: <strong>${metrics.realMatches ?? 0}</strong></li>
        <li>Ligas cubiertas: <strong>${metrics.leaguesCovered ?? 0} / 9</strong></li>
        <li>Registros incompletos: <strong>${metrics.incompleteCount ?? 0}</strong></li>
        <li>Brier Score (1X2): <strong>${metrics.brier1X2 ?? "N/D"}</strong></li>
        <li>Log-Loss (1X2): <strong>${metrics.logLoss1X2 ?? "N/D"}</strong></li>
        <li>Muestras evaluadas: <strong>${metrics.evaluated ?? 0}</strong></li>
        <li>Versión de dataset: <strong>${escapeHtml(metrics.datasetVersion || "0.0.0-empty")}</strong></li>
        <li>Cuotas verificables: <strong>${escapeHtml(metrics.oddsStatus || "No conectadas")}</strong></li>
      </ul>
    </section>
  `.trim();
}
