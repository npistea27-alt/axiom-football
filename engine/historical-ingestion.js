/**
 * AXIOM FOOTBALL — Ingesta de datos historicos.
 *
 * Disenada con `fetch` inyectable para pruebas 100% offline, control estricto
 * de cuota (budget o ledger), paginacion, normalizacion (solo goles finales),
 * deteccion de duplicados, checkpoints persistentes y reanudacion.
 *
 * Este modulo no se ejecuta solo: ninguna llamada sale sin que el llamador
 * aporte `fetchFn`, `apiKey` y presupuesto.
 */

import { validateHistoricalDataset, FINISHED_STATUSES } from "./validate-historical-data.js";
import { canSpend, spend } from "./budget-ledger.js";

export const FREE_PLAN_PROVISIONAL_SEASONS = [2022, 2023, 2024];

export const INTERRUPT_REASONS = Object.freeze({
  QUOTA_EXHAUSTED: "QUOTA_EXHAUSTED",
  API_ERROR: "API_ERROR",
  RATE_LIMITED: "RATE_LIMITED",
  NO_COVERAGE: "NO_COVERAGE",
  SEASON_MISMATCH: "SEASON_MISMATCH"
});

export function createQuotaBudget(dailyLimit = 100, used = 0) {
  return {
    dailyLimit,
    used,
    canSpend(n = 1) {
      return this.used + n <= this.dailyLimit;
    },
    spend(n = 1) {
      if (!this.canSpend(n)) {
        throw new Error(`Cuota diaria agotada (${this.used}/${this.dailyLimit}).`);
      }
      this.used += n;
    },
    remaining() {
      return Math.max(0, this.dailyLimit - this.used);
    }
  };
}

/**
 * Normaliza un fixture de API-Football v3 al esquema comun de AXIOM FOOTBALL.
 * Los goles finales salen exclusivamente de `goals.home` / `goals.away`; el
 * marcador al descanso se guarda aparte (`homeGoalsHT` / `awayGoalsHT`) y solo
 * lo usan los mercados de mitad.
 */
export function normalizeApiFixture(item, { leagueId, season, fetchedAt = new Date().toISOString(), dataSource = "REAL" } = {}) {
  if (!item || typeof item !== "object") return null;
  return {
    fixtureId: item.fixture?.id ?? null,
    leagueId: leagueId ?? item.league?.id ?? null,
    season: season ?? item.league?.season ?? null,
    date: item.fixture?.date ?? null,
    status: item.fixture?.status?.short ?? null,
    homeTeamId: item.teams?.home?.id ?? null,
    homeTeamName: item.teams?.home?.name ?? "",
    awayTeamId: item.teams?.away?.id ?? null,
    awayTeamName: item.teams?.away?.name ?? "",
    homeGoals: item.goals?.home ?? null,
    awayGoals: item.goals?.away ?? null,
    homeGoalsHT: item.score?.halftime?.home ?? null,
    awayGoalsHT: item.score?.halftime?.away ?? null,
    // API-Football publica fecha y hora reales del kickoff.
    kickoffPrecision: "time",
    dataSource,
    fetchedAt
  };
}

function quotaExhausted({ budget, ledger }) {
  if (budget && !budget.canSpend(1)) return true;
  if (ledger && !canSpend(ledger, 1)) return true;
  return false;
}

function chargeRequest({ budget, ledger, url, page }) {
  if (budget) budget.spend(1);
  if (!ledger) return ledger;
  return spend(ledger, { url, page });
}

/**
 * Descubre temporadas disponibles para una liga sin asumir acceso completo.
 */
export async function discoverLeagueSeasons(leagueId, { fetchFn, apiKey, budget = null, ledger = null } = {}) {
  if (!apiKey) {
    throw new Error("API_FOOTBALL_KEY no configurada.");
  }
  if (quotaExhausted({ budget, ledger })) {
    throw new Error("Cuota diaria insuficiente para descubrir temporadas.");
  }

  const url = `https://v3.football.api-sports.io/leagues?id=${encodeURIComponent(leagueId)}`;
  const nextLedger = chargeRequest({ budget, ledger, url, page: null });

  const resp = await fetchFn(url, { headers: { "x-apisports-key": apiKey } });
  if (!resp.ok) {
    return { leagueId, seasons: [], errors: { status: resp.status }, ledger: nextLedger };
  }
  const body = await resp.json();

  if (body.errors && Object.keys(body.errors).length > 0) {
    return { leagueId, seasons: [], errors: body.errors, ledger: nextLedger };
  }

  const seasons = (body.response?.[0]?.seasons || []).map((s) => ({
    year: s.year,
    start: s.start,
    end: s.end,
    current: Boolean(s.current),
    provisionalFreePlanAccess: FREE_PLAN_PROVISIONAL_SEASONS.includes(s.year),
    coverage: s.coverage || {}
  }));

  return { leagueId, seasons, errors: null, ledger: nextLedger };
}

/**
 * Descarga una temporada historica con paginacion, checkpoint persistente y
 * ledger de presupuesto. Reanuda desde `checkpoint` o desde `checkpointStore`.
 */
export async function fetchHistoricalSeason({
  leagueId,
  season,
  fetchFn,
  apiKey,
  budget = null,
  ledger = null,
  checkpoint = null,
  checkpointStore = null,
  checkpointKey = null,
  onPage = null,
  fetchedAt = new Date().toISOString()
} = {}) {
  if (!apiKey) {
    throw new Error("API_FOOTBALL_KEY no configurada.");
  }
  if (typeof fetchFn !== "function") {
    throw new Error("fetchFn es obligatorio para la ingesta.");
  }

  const store = checkpointStore && checkpointKey ? checkpointStore : null;
  const restored = checkpoint || (store ? await store.load(checkpointKey) : null);
  const state = restored
    ? {
        nextPage: restored.nextPage || 1,
        totalPages: restored.totalPages || null,
        rawRecords: [...(restored.rawRecords || [])],
        requestsUsed: restored.requestsUsed || 0
      }
    : { nextPage: 1, totalPages: null, rawRecords: [], requestsUsed: 0 };

  const persist = async () => {
    if (store) await store.save(checkpointKey, state);
  };

  let currentLedger = ledger;
  let pagesFetched = 0;

  const interrupt = async (reason, extra = {}) => {
    await persist();
    return {
      completed: false,
      interruptedReason: reason,
      pagesFetched,
      requestsUsed: state.requestsUsed,
      checkpoint: state,
      ledger: currentLedger,
      validated: validateHistoricalDataset(state.rawRecords),
      ...extra
    };
  };

  while (state.totalPages === null || state.nextPage <= state.totalPages) {
    if (quotaExhausted({ budget, ledger: currentLedger })) {
      return interrupt(INTERRUPT_REASONS.QUOTA_EXHAUSTED);
    }

    const url = `https://v3.football.api-sports.io/fixtures?league=${encodeURIComponent(leagueId)}&season=${encodeURIComponent(season)}&page=${state.nextPage}`;
    currentLedger = chargeRequest({ budget, ledger: currentLedger, url, page: state.nextPage });
    state.requestsUsed += 1;

    const resp = await fetchFn(url, { headers: { "x-apisports-key": apiKey } });
    if (resp.status === 429) {
      return interrupt(INTERRUPT_REASONS.RATE_LIMITED, { status: 429 });
    }
    if (!resp.ok) {
      return interrupt(INTERRUPT_REASONS.API_ERROR, { status: resp.status });
    }

    const body = await resp.json();
    if (body.errors && Object.keys(body.errors).length > 0) {
      return interrupt(INTERRUPT_REASONS.API_ERROR, { errors: body.errors });
    }

    const items = Array.isArray(body.response) ? body.response : [];

    if (items.length > 0) {
      const apiSeason = items[0]?.league?.season;
      if (apiSeason != null && Number(apiSeason) !== Number(season)) {
        return interrupt(INTERRUPT_REASONS.SEASON_MISMATCH, { apiSeason, requestedSeason: Number(season) });
      }
    }

    if (items.length === 0 && state.nextPage === 1 && Number(body.results) === 0) {
      return interrupt(INTERRUPT_REASONS.NO_COVERAGE);
    }

    const paging = body.paging || { current: state.nextPage, total: 1 };
    state.totalPages = Number(paging.total) || 1;

    for (const item of items) {
      const normalized = normalizeApiFixture(item, { leagueId, season, fetchedAt });
      if (normalized && FINISHED_STATUSES.has(String(normalized.status || "").toUpperCase())) {
        state.rawRecords.push(normalized);
      }
    }

    pagesFetched += 1;
    state.nextPage += 1;
    await persist();
    if (typeof onPage === "function") {
      await onPage({ page: state.nextPage - 1, totalPages: state.totalPages, records: state.rawRecords.length });
    }
  }

  const validated = validateHistoricalDataset(state.rawRecords);
  const seasonIncomplete = validated.summary.incompleteCount > 0 || validated.summary.realCount === 0;

  return {
    completed: true,
    pagesFetched,
    requestsUsed: state.requestsUsed,
    seasonIncomplete,
    checkpoint: state,
    ledger: currentLedger,
    validated
  };
}
