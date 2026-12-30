/**
 * AXIOM FOOTBALL — Ledger de presupuesto diario de API-Football.
 *
 * Registra cada solicitud con fecha, URL y pagina. El ledger se puede persistir
 * con cualquier almacen de checkpoints. Nunca se gasta mas que el limite y el
 * contador se reinicia al cambiar el dia UTC.
 */

export const DEFAULT_DAILY_LIMIT = 100;

export function utcDayKey(now = new Date()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function createLedger({ dailyLimit = DEFAULT_DAILY_LIMIT, day = utcDayKey(), entries = [] } = {}) {
  if (!Number.isInteger(dailyLimit) || dailyLimit <= 0) {
    throw new Error("dailyLimit invalido.");
  }
  const list = Array.isArray(entries) ? entries : [];
  return {
    day,
    dailyLimit,
    entries: list.map((entry) => ({
      at: entry.at ?? null,
      url: entry.url ?? null,
      page: entry.page ?? null,
      cost: Number.isFinite(entry.cost) ? entry.cost : 1
    }))
  };
}

export function ledgerUsed(ledger) {
  return (ledger?.entries || []).reduce((acc, entry) => acc + (Number.isFinite(entry.cost) ? entry.cost : 1), 0);
}

export function canSpend(ledger, cost = 1) {
  if (!ledger) return false;
  return ledgerUsed(ledger) + cost <= ledger.dailyLimit;
}

/** Devuelve un ledger nuevo; no muta el anterior. Lanza si no hay presupuesto. */
export function spend(ledger, { url = null, page = null, at = new Date().toISOString(), cost = 1 } = {}) {
  if (!ledger) throw new Error("Ledger ausente.");
  if (!canSpend(ledger, cost)) {
    throw new Error(`Cuota diaria agotada (${ledgerUsed(ledger)}/${ledger.dailyLimit}).`);
  }
  return {
    ...ledger,
    entries: [...ledger.entries, { at, url, page, cost }]
  };
}

export function summarizeLedger(ledger) {
  if (!ledger) {
    return { day: null, dailyLimit: 0, used: 0, remaining: 0, percentUsed: 0, requests: 0, exhausted: true };
  }
  const used = ledgerUsed(ledger);
  const remaining = Math.max(0, ledger.dailyLimit - used);
  return {
    day: ledger.day,
    dailyLimit: ledger.dailyLimit,
    used,
    remaining,
    percentUsed: Number(((used / ledger.dailyLimit) * 100).toFixed(1)),
    requests: ledger.entries.length,
    exhausted: remaining === 0
  };
}

/** Reinicia el ledger cuando cambia el dia UTC; conserva el limite. */
export function rollover(ledger, now = new Date()) {
  if (!ledger) return createLedger({ day: utcDayKey(now) });
  const today = utcDayKey(now);
  if (ledger.day === today) return ledger;
  return createLedger({ dailyLimit: ledger.dailyLimit, day: today });
}

export function assertLedger(ledger) {
  if (!ledger || !Array.isArray(ledger.entries) || !Number.isInteger(ledger.dailyLimit)) {
    throw new Error("Ledger invalido.");
  }
  return ledger;
}
