import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const SCRIPT = path.resolve("scripts/ingest-teams.mjs");

function run(args, { withKey = false } = {}) {
  const env = { ...process.env };
  delete env.API_FOOTBALL_KEY;
  if (withKey) env.API_FOOTBALL_KEY = "clave-de-prueba-no-real";
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env, timeout: 15000 });
}

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "axiom-teams-"));
}

test("--dry-run planea Everton y Manchester City sin clave y sin red", () => {
  const dir = tempDir();
  try {
    const result = run(["--teams", "50,52", "--league", "39", "--season", "2025", "--dry-run", "--data-dir", dir]);

    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.mode, "dry-run");
    assert.deepEqual(output.teams, [50, 52]);
    assert.equal(output.leagueId, 39);
    assert.equal(output.season, 2025);
    assert.equal(output.maxRequests, 25);
    assert.equal(output.estimatedRequests, 42);
    assert.equal(output.withinBudget, false, "20 partidos por equipo no caben en 25 solicitudes");
    assert.equal(output.steps.length, 2);
    assert.equal(output.steps[0].requests, 21);
    assert.match(output.note, /no consume API-Football/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--per-team 10 cabe en 25 solicitudes y lo declara antes de gastar", () => {
  const dir = tempDir();
  try {
    const result = run([
      "--teams", "50,52",
      "--league", "39",
      "--season", "2025",
      "--per-team", "10",
      "--max-requests", "25",
      "--dry-run",
      "--data-dir", dir
    ]);
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.estimatedRequests, 22);
    assert.equal(output.withinBudget, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sin clave el modo real no hace ninguna solicitud", () => {
  const dir = tempDir();
  try {
    const result = run(["--teams", "50,52", "--league", "39", "--season", "2025", "--data-dir", dir]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /API_FOOTBALL_KEY/);
    assert.equal(result.stdout.trim(), "", "no imprime nada antes de tener clave");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("la ayuda documenta la clave sin exponer ningún valor", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /API_FOOTBALL_KEY/);
  assert.doesNotMatch(help.stdout, /x-apisports-key:\s*\S{8,}/);
});

test("rechaza escribir dentro del repositorio", () => {
  const result = run(["--teams", "50", "--league", "39", "--season", "2025", "--dry-run", "--data-dir", "data"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fuera del repositorio/);
});
