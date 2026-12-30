import test from "node:test";
import assert from "node:assert/strict";

import {
  canSpend,
  createLedger,
  ledgerUsed,
  rollover,
  spend,
  summarizeLedger,
  utcDayKey
} from "../engine/budget-ledger.js";

test("el ledger empieza vacío y respeta el límite", () => {
  const ledger = createLedger({ dailyLimit: 3, day: "2026-12-29" });
  assert.equal(ledgerUsed(ledger), 0);
  assert.equal(canSpend(ledger, 3), true);
  assert.equal(canSpend(ledger, 4), false);

  const after = spend(ledger, { url: "https://x/1", page: 1 });
  assert.equal(ledgerUsed(after), 1);
  assert.equal(ledgerUsed(ledger), 0, "spend no muta el ledger original");
});

test("gastar por encima del límite lanza y no registra la entrada", () => {
  const ledger = createLedger({ dailyLimit: 1, day: "2026-12-29" });
  const full = spend(ledger, { page: 1 });
  assert.throws(() => spend(full, { page: 2 }), /agotada/);
  assert.equal(ledgerUsed(full), 1);
});

test("el resumen refleja uso, restante y agotamiento", () => {
  let ledger = createLedger({ dailyLimit: 4, day: "2026-12-29" });
  ledger = spend(ledger, { page: 1 });
  ledger = spend(ledger, { page: 2 });

  const summary = summarizeLedger(ledger);
  assert.equal(summary.used, 2);
  assert.equal(summary.remaining, 2);
  assert.equal(summary.percentUsed, 50);
  assert.equal(summary.requests, 2);
  assert.equal(summary.exhausted, false);

  assert.equal(summarizeLedger(null).exhausted, true);
});

test("el contador se reinicia al cambiar el día UTC", () => {
  const ledger = spend(createLedger({ dailyLimit: 2, day: "2026-12-28" }), { page: 1 });

  const sameDay = rollover(ledger, new Date("2026-12-28T23:00:00.000Z"));
  assert.equal(ledgerUsed(sameDay), 1);

  const nextDay = rollover(ledger, new Date("2026-12-29T00:00:01.000Z"));
  assert.equal(ledgerUsed(nextDay), 0);
  assert.equal(nextDay.day, "2026-12-29");
  assert.equal(nextDay.dailyLimit, 2);
});

test("utcDayKey usa el día UTC", () => {
  assert.equal(utcDayKey(new Date("2026-12-29T23:59:59.000Z")), "2026-12-29");
  assert.equal(utcDayKey(new Date("2026-12-30T00:00:00.000Z")), "2026-12-30");
});

test("un límite inválido se rechaza", () => {
  assert.throws(() => createLedger({ dailyLimit: 0 }), /dailyLimit/);
  assert.throws(() => createLedger({ dailyLimit: 1.5 }), /dailyLimit/);
});
