import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_TIME_ZONE, TIME_ZONES, describeInstant, isValidTimeZone, zoneOffsetMs, zonedDateTimeToUtc } from "../engine/time-zone.js";

test("convierte hora local de la zona a UTC", () => {
  assert.equal(zonedDateTimeToUtc({ date: "2026-12-29", time: "20:00", timeZone: "Europe/London" }), "2026-12-29T20:00:00.000Z");
  assert.equal(zonedDateTimeToUtc({ date: "2026-12-29", time: "15:00", timeZone: "America/Bogota" }), "2026-12-29T20:00:00.000Z");
  assert.equal(zonedDateTimeToUtc({ date: "2026-12-29", time: "20:00", timeZone: "UTC" }), "2026-12-29T20:00:00.000Z");
  assert.equal(zonedDateTimeToUtc({ date: "2026-12-29", time: "12:00", timeZone: "America/Los_Angeles" }), "2026-12-29T20:00:00.000Z");
});

test("respeta el horario de verano", () => {
  assert.equal(zonedDateTimeToUtc({ date: "2026-07-01", time: "20:00", timeZone: "Europe/London" }), "2026-07-01T19:00:00.000Z");
  assert.equal(zoneOffsetMs(Date.UTC(2026, 0, 15), "Europe/London"), 0);
  assert.equal(zoneOffsetMs(Date.UTC(2026, 6, 15), "Europe/London"), 3600000);
});

test("rechaza zonas, fechas y horas inválidas", () => {
  assert.equal(isValidTimeZone("Marte/Olympus"), false);
  assert.equal(isValidTimeZone("Europe/London"), true);
  assert.equal(zonedDateTimeToUtc({ date: "2026-12-29", time: "20:00", timeZone: "Marte/Olympus" }), null);
  assert.equal(zonedDateTimeToUtc({ date: "", time: "20:00", timeZone: "UTC" }), null);
  assert.equal(zonedDateTimeToUtc({ date: "2026-12-29", time: "25:00", timeZone: "UTC" }), null);
  assert.equal(zonedDateTimeToUtc({ date: "29/12/2026", time: "20:00", timeZone: "UTC" }), null);
});

test("describe el instante en su zona y en UTC", () => {
  const described = describeInstant("2026-12-29T20:00:00.000Z", "Europe/London");
  assert.match(described.zoneLabel, /Europe\/London/);
  assert.match(described.zoneLabel, /20:00/);
  assert.equal(described.utcLabel, "2026-12-29 20:00 UTC");
  assert.equal(described.iso, "2026-12-29T20:00:00.000Z");
  assert.equal(describeInstant("no-es-fecha", "Europe/London"), null);
});

test("la zona por defecto existe en el catálogo", () => {
  assert.ok(TIME_ZONES.some((zone) => zone.id === DEFAULT_TIME_ZONE));
  for (const zone of TIME_ZONES) {
    assert.equal(isValidTimeZone(zone.id), true, `${zone.id} debe ser una zona IANA válida`);
  }
});
