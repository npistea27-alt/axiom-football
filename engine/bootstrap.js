/**
 * Arranque del motor de análisis.
 *
 * La carga está controlada: si un módulo no se descarga, la aplicación sigue
 * navegable pero publica el fallo en `AXIOM_ENGINE_STATE` y en el evento
 * `axiom:engine-failed`, para que la interfaz avise y ofrezca reintentar.
 * Un módulo estático rechazado no llega ni a consola: por eso la carga es
 * dinámica y cada módulo se importa por separado.
 */

export const ENGINE_BOOT_VERSION = 1;

export const ENGINE_MODULES = [
  { specifier: "./match-analysis.js", label: "análisis de partido" },
  { specifier: "./manual-model.js", label: "modelo manual" },
  { specifier: "../pwa-analytics.js", label: "paneles de analítica" },
  { specifier: "./historical-store.js", label: "histórico de partidos" },
  { specifier: "./historical-ingestion.js", label: "ingesta histórica" },
  { specifier: "./validate-historical-data.js", label: "validación de históricos" },
  { specifier: "./manual-import.js", label: "importación manual" },
  { specifier: "./market-catalog.js", label: "catálogo de mercados" },
  { specifier: "./market-models.js", label: "modelos de mercado" },
  { specifier: "./match-report.js", label: "informe de partido" },
  { specifier: "./report-export.js", label: "exportación de informes" },
  { specifier: "./report-request.js", label: "petición de informe" },
  { specifier: "./report-log.js", label: "registro de informes" },
  { specifier: "./time-zone.js", label: "zonas horarias" },
  { specifier: "./family-validation.js", label: "validación por familias" },
  { specifier: "./dataset-store.js", label: "almacén de datos" },
  { specifier: "./backtest.js", label: "backtest" },
  { specifier: "./model-validation.js", label: "estado del modelo" },
  { specifier: "./dixon-coles.js", label: "muestra mínima" },
  { specifier: "./dashboard-metrics.js", label: "métricas del panel" },
  { specifier: "./odds-comparison.js", label: "comparador de cuotas" },
  { specifier: "./team-strength.js", label: "fuerza de equipos" },
  { specifier: "./team-resolver.js", label: "resolución de equipos" },
  { specifier: "./historical-browser.js", label: "navegador de históricos" }
];

const MODULE_LABELS = new Map(ENGINE_MODULES.map((entry) => [entry.specifier, entry.label]));

/**
 * El mensaje del navegador incluye la URL completa. Se reduce al módulo y a un
 * motivo corto: sin rutas absolutas, sin parámetros de consulta y sin stack.
 */
export function describeEngineError(reason, specifier = "") {
  const raw = typeof reason === "string" ? reason : reason?.message ?? "";
  const text = String(raw);
  if (/failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i.test(text)) {
    return "No se pudo descargar el módulo";
  }
  if (/unexpected token|syntaxerror/i.test(text)) {
    return "El módulo tiene un error de sintaxis";
  }
  if (/does not provide an export|not provide an export named/i.test(text)) {
    return "El módulo no exporta lo que la interfaz espera";
  }
  const clean = text.replace(/https?:\/\/[^\s"']+/gi, "…").replace(/\s+/g, " ").trim();
  if (!clean) return `No se pudo cargar ${specifier || "el módulo"}`;
  return clean.slice(0, 160);
}

function emit(target, type, detail) {
  if (typeof target?.dispatchEvent !== "function") return;
  const event = typeof CustomEvent === "function"
    ? new CustomEvent(type, { detail })
    : { type, detail };
  target.dispatchEvent(event);
}

function publish(target, state) {
  target.AXIOM_ENGINE_STATE = state;
  const type = state.status === "ready"
    ? "axiom:engine-ready"
    : state.status === "failed"
      ? "axiom:engine-failed"
      : "axiom:engine-loading";
  emit(target, type, state);
  if (state.status === "ready") {
    // Eventos heredados: la interfaz ya los escuchaba antes del arranque controlado.
    emit(target, "axiom:analytics-ready", state);
    emit(target, "axiom:history-ready", state);
  }
}

const defaultImporter = (specifier) => import(specifier);

function namespaces(loaded) {
  const at = (specifier) => loaded.get(specifier) ?? {};
  const analysis = at("./match-analysis.js");
  const manual = at("./manual-model.js");
  const panels = at("../pwa-analytics.js");
  const history = at("./historical-store.js");
  const ingestion = at("./historical-ingestion.js");
  const validation = at("./validate-historical-data.js");
  const importer = at("./manual-import.js");
  const catalog = at("./market-catalog.js");
  const models = at("./market-models.js");
  const report = at("./match-report.js");
  const exportReport = at("./report-export.js");
  const request = at("./report-request.js");
  const log = at("./report-log.js");
  const time = at("./time-zone.js");
  const families = at("./family-validation.js");
  const store = at("./dataset-store.js");
  const backtest = at("./backtest.js");
  const modelStatus = at("./model-validation.js");
  const dixon = at("./dixon-coles.js");
  const dashboard = at("./dashboard-metrics.js");
  const odds = at("./odds-comparison.js");
  const strength = at("./team-strength.js");
  const teams = at("./team-resolver.js");
  const browser = at("./historical-browser.js");

  return {
    AXIOM_ANALYTICS: {
      analyzeMatch: analysis.analyzeMatch,
      runManualAnalysis: manual.runManualAnalysis,
      renderMatchAnalysisCard: panels.renderMatchAnalysisCard,
      renderModelQualityPanel: panels.renderModelQualityPanel,
      MIN_SAMPLE_MATCHES: dixon.MIN_SAMPLE_MATCHES,
      summarizeDashboardMetrics: dashboard.summarizeDashboardMetrics,
      parseOddsLines: odds.parseOddsLines,
      compareOdds: odds.compareOdds,
      computeTeamRatings: strength.computeTeamRatings,
      attachOpponentStrength: strength.attachOpponentStrength
    },
    AXIOM_HISTORY: {
      getMatchHistoryInputs: history.getMatchHistoryInputs,
      normalizeApiFixture: ingestion.normalizeApiFixture,
      validateHistoricalDataset: validation.validateHistoricalDataset
    },
    AXIOM_IMPORT: {
      applyImport: importer.applyImport,
      applyStatsImport: importer.applyStatsImport,
      buildImportManifests: importer.buildImportManifests,
      buildImportPreview: importer.buildImportPreview,
      buildStatsPreview: importer.buildStatsPreview,
      summarizeProvenance: importer.summarizeProvenance,
      createBrowserDatasetStore: store.createBrowserDatasetStore
    },
    AXIOM_TEAMS: {
      matchQueryTokens: teams.matchQueryTokens,
      normalizeTeamText: teams.normalizeTeamText,
      resolveTeam: teams.resolveTeam,
      teamIndex: teams.teamIndex,
      tokenize: teams.tokenize
    },
    AXIOM_HISTORICAL_BROWSER: {
      buildRows: browser.buildRows,
      filterMatches: browser.filterMatches,
      matchState: browser.matchState,
      sortMatches: browser.sortMatches,
      stateLabel: browser.stateLabel,
      summarize: browser.summarize,
      toRow: browser.toRow
    },
    AXIOM_MARKETS: {
      DEFAULT_LINES: catalog.DEFAULT_LINES,
      MARKET_FAMILIES: catalog.MARKET_FAMILIES,
      CARD_SETTLEMENT_PROFILES: models.CARD_SETTLEMENT_PROFILES,
      applyOdds: catalog.applyOdds,
      evaluateMarkets: catalog.evaluateMarkets,
      validateFamily: families.validateFamily,
      expectedValue: models.expectedValue,
      fairOdds: models.fairOdds
    },
    AXIOM_REPORT: {
      buildMatchReport: report.buildMatchReport,
      DATA_ORIGIN_LABELS: report.DATA_ORIGIN_LABELS,
      MODEL_STATUS: report.MODEL_STATUS
    },
    AXIOM_REPORT_EXPORT: {
      RETROSPECTIVE_LABEL: exportReport.RETROSPECTIVE_LABEL,
      reportScopeLabel: exportReport.reportScopeLabel,
      reportToMarkdown: exportReport.reportToMarkdown,
      retrospectiveSummary: exportReport.retrospectiveSummary
    },
    AXIOM_REPORT_REQUEST: {
      kickoffPartsInZone: request.kickoffPartsInZone,
      localFixtureCandidates: request.localFixtureCandidates,
      reportRequestProblems: request.reportRequestProblems,
      summarizeReportProblems: request.summarizeReportProblems
    },
    AXIOM_REPORT_LOG: {
      appendSnapshot: log.appendSnapshot,
      snapshotFromReport: log.snapshotFromReport,
      summarizeSnapshots: log.summarizeSnapshots
    },
    AXIOM_TIME: {
      DEFAULT_TIME_ZONE: time.DEFAULT_TIME_ZONE,
      TIME_ZONES: time.TIME_ZONES,
      describeInstant: time.describeInstant,
      zonedDateTimeToUtc: time.zonedDateTimeToUtc
    },
    AXIOM_LEAGUES: {
      LEAGUE_NAMES: validation.LEAGUE_NAMES,
      SUPPORTED_LEAGUES: validation.SUPPORTED_LEAGUES,
      leagueLabel: validation.leagueLabel
    },
    AXIOM_VALIDATION: {
      runWalkForwardBacktest: backtest.runWalkForwardBacktest,
      evaluateModelValidationStatus: modelStatus.evaluateModelValidationStatus
    }
  };
}

function loadingState(attempts) {
  return {
    status: "loading",
    attempts,
    slow: false,
    failures: [],
    version: ENGINE_BOOT_VERSION,
    startedAt: new Date().toISOString(),
    finishedAt: null
  };
}

/**
 * Carga todos los módulos y publica el resultado. Es idempotente: se puede
 * llamar otra vez tras un fallo sin tocar datos del usuario (solo redefine
 * espacios de nombres en memoria).
 */
export async function bootEngine({
  importer = defaultImporter,
  target = typeof window !== "undefined" ? window : globalThis,
  retry = 0,
  attempts = 1,
  timeoutMs = 15000,
  now = () => new Date().toISOString()
} = {}) {
  const state = loadingState(attempts);
  state.retry = retry;
  state.startedAt = now();
  publish(target, state);

  const suffix = retry > 0 ? `?retry=${retry}` : "";
  const settled = Promise.allSettled(
    ENGINE_MODULES.map((entry) => importer(`${entry.specifier}${suffix}`))
  );

  let timedOut = false;
  let timer = null;
  const results = await Promise.race([
    settled,
    new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve(null);
      }, timeoutMs);
    })
  ]);
  if (timer) clearTimeout(timer);

  if (timedOut) {
    // Sigue cargando: no es un error, pero tampoco está listo.
    state.slow = true;
    publish(target, { ...state, status: "loading" });
    settled.then((late) => finish(late));
    return { ...state, status: "loading" };
  }

  return finish(results);

  function finish(settledResults) {
    const loaded = new Map();
    const failures = [];
    settledResults.forEach((result, index) => {
      const entry = ENGINE_MODULES[index];
      if (result.status === "fulfilled") {
        loaded.set(entry.specifier, result.value);
      } else {
        failures.push({
          module: entry.specifier,
          label: MODULE_LABELS.get(entry.specifier) ?? "módulo",
          reason: describeEngineError(result.reason, entry.specifier)
        });
      }
    });

    if (failures.length > 0) {
      const failed = {
        ...state,
        status: "failed",
        slow: false,
        failures,
        finishedAt: now()
      };
      publish(target, failed);
      return failed;
    }

    Object.assign(target, namespaces(loaded));
    const ready = {
      ...state,
      status: "ready",
      slow: false,
      failures: [],
      finishedAt: now()
    };
    publish(target, ready);
    return ready;
  }
}
