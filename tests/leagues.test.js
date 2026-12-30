import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { LEAGUE_NAMES, leagueLabel } from "../engine/leagues.js";
import {
  LEAGUE_NAMES as REEXPORTED_NAMES,
  leagueLabel as reexportedLabel
} from "../engine/validate-historical-data.js";

test("el mapa de competiciones etiqueta la liga 78 como Bundesliga", () => {
  assert.equal(leagueLabel(78), "Bundesliga");
  assert.equal(leagueLabel(140), "LaLiga");
  assert.equal(leagueLabel("39"), "Premier League");
});

test("una competición desconocida no inventa nombre", () => {
  assert.equal(leagueLabel(9999), "Liga 9999");
  assert.equal(leagueLabel(0), "Sin competición");
  assert.equal(leagueLabel(null), "Sin competición");
});

test("la validación reexporta el mismo mapa, sin copiarlo", () => {
  assert.equal(REEXPORTED_NAMES, LEAGUE_NAMES, "debe ser el mismo objeto, no una copia");
  assert.equal(reexportedLabel, leagueLabel);
});

test("el módulo de competiciones no depende de nada más", () => {
  const source = readFileSync("engine/leagues.js", "utf8");
  assert.doesNotMatch(source, /^\s*import\s/m, "sin importaciones: se puede cargar aislado");
});

test("la interfaz usa el módulo compartido en vez de duplicar el mapa", () => {
  const app = readFileSync("app.js", "utf8");
  assert.doesNotMatch(app, /2:\s*"Champions League"/, "el mapa no se duplica en app.js");
  assert.match(app, /engine\/leagues\.js/, "app.js carga los nombres de competición");
});
