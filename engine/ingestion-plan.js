/**
 * AXIOM FOOTBALL — Planificador de ingesta con presupuesto diario.
 *
 * API-Football limita las solicitudes diarias del plan gratuito. Este modulo
 * decide que temporadas descargar hoy, en que orden y cuales quedan diferidas,
 * sin realizar ninguna llamada externa ni inventar datos.
 */

export const DEFAULT_DAILY_LIMIT = 100;
export const DEFAULT_REQUESTS_PER_SEASON = 20;
export const MIN_SEASON = 2000;
export const MAX_SEASON = 2100;

export function planKey(leagueId, season) {
  return `${Number(leagueId)}:${Number(season)}`;
}

function normalizeIds(values, label, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const list = (Array.isArray(values) ? values : []).map(Number);
  for (const value of list) {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${label} invalido: ${value}`);
    }
  }
  return [...new Set(list)];
}

export function summarizeQuota({ dailyLimit = DEFAULT_DAILY_LIMIT, used = 0, requestsPerSeason = DEFAULT_REQUESTS_PER_SEASON } = {}) {
  if (!Number.isInteger(dailyLimit) || dailyLimit <= 0) throw new Error("dailyLimit invalido.");
  if (!Number.isFinite(used) || used < 0) throw new Error("used invalido.");
  if (!Number.isInteger(requestsPerSeason) || requestsPerSeason <= 0) {
    throw new Error("requestsPerSeason invalido.");
  }
  const remaining = Math.max(0, dailyLimit - Math.min(used, dailyLimit));
  return {
    dailyLimit,
    used: Math.min(used, dailyLimit),
    remaining,
    percentUsed: Number(((Math.min(used, dailyLimit) / dailyLimit) * 100).toFixed(1)),
    seasonsPossible: Math.floor(remaining / requestsPerSeason),
    requestsPerSeason
  };
}

/**
 * Construye el plan del dia. `stored` contiene claves `liga:temporada` ya
 * descargadas; `priority` ordena las ligas (el resto va despues).
 */
export function buildIngestionPlan({
  leagues,
  seasons,
  stored = [],
  priority = [],
  dailyLimit = DEFAULT_DAILY_LIMIT,
  used = 0,
  requestsPerSeason = DEFAULT_REQUESTS_PER_SEASON
} = {}) {
  const leagueIds = normalizeIds(leagues, "leagueId");
  const seasonIds = normalizeIds(seasons, "season", { min: MIN_SEASON, max: MAX_SEASON });
  const priorityIds = normalizeIds(priority, "priority");

  if (leagueIds.length === 0 || seasonIds.length === 0) {
    return {
      steps: [],
      deferred: [],
      estimatedRequests: 0,
      quota: summarizeQuota({ dailyLimit, used, requestsPerSeason }),
      skippedStored: 0,
      totalTasks: 0
    };
  }

  const storedKeys = new Set(
    (Array.isArray(stored) ? stored : [])
      .map((entry) => (typeof entry === "string" ? entry : entry ? planKey(entry.leagueId, entry.season) : null))
      .filter(Boolean)
  );

  const order = [...leagueIds].sort((a, b) => {
    const ia = priorityIds.indexOf(a);
    const ib = priorityIds.indexOf(b);
    if (ia === -1 && ib === -1) return a - b;
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  const tasks = [];
  for (const leagueId of order) {
    for (const season of [...seasonIds].sort((a, b) => b - a)) {
      tasks.push({ leagueId, season, key: planKey(leagueId, season) });
    }
  }

  let remaining = Math.max(0, dailyLimit - Math.min(used, dailyLimit));
  const steps = [];
  const deferred = [];
  let skippedStored = 0;

  for (const task of tasks) {
    if (storedKeys.has(task.key)) {
      skippedStored += 1;
      continue;
    }
    if (remaining >= requestsPerSeason) {
      steps.push({ ...task, estimatedRequests: requestsPerSeason });
      remaining -= requestsPerSeason;
    } else {
      deferred.push({ ...task, reason: "PRESUPUESTO", estimatedRequests: requestsPerSeason });
    }
  }

  return {
    steps,
    deferred,
    estimatedRequests: steps.reduce((acc, step) => acc + step.estimatedRequests, 0),
    quota: summarizeQuota({ dailyLimit, used, requestsPerSeason }),
    skippedStored,
    totalTasks: tasks.length
  };
}

export function nextStep(plan) {
  return plan && Array.isArray(plan.steps) && plan.steps.length > 0 ? plan.steps[0] : null;
}

/** Marca un paso como completado y descuenta el presupuesto consumido. */
export function completeStep(plan, step, { requestsUsed = null } = {}) {
  if (!plan || !step) throw new Error("Plan o paso invalido.");
  const usedNow = Number.isFinite(requestsUsed) ? requestsUsed : step.estimatedRequests;
  const steps = plan.steps.filter((item) => item.key !== step.key);
  const deferred = plan.deferred.filter((item) => item.key !== step.key);

  return {
    steps,
    deferred,
    estimatedRequests: steps.reduce((acc, item) => acc + item.estimatedRequests, 0),
    quota: summarizeQuota({
      dailyLimit: plan.quota.dailyLimit,
      used: plan.quota.used + usedNow,
      requestsPerSeason: plan.quota.requestsPerSeason
    }),
    skippedStored: plan.skippedStored + 1,
    totalTasks: plan.totalTasks
  };
}
