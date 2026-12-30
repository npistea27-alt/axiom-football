/**
 * Comprobacion sintactica de todos los modulos del repositorio.
 * Ejecuta `node --check` por archivo: no importa modulos, no ejecuta codigo
 * del proyecto y no realiza ninguna llamada de red.
 */
import { readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = [".", "engine", "scripts", "tests", "tests/helpers", "backtest", "backtest/lib"];

function collect(dir) {
  const absolute = path.join(ROOT, dir);
  let entries = [];
  try {
    entries = readdirSync(absolute);
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.endsWith(".js") || name.endsWith(".mjs"))
    .map((name) => path.join(absolute, name))
    .filter((file) => statSync(file).isFile());
}

const files = [...new Set(TARGETS.flatMap(collect))].sort();
let failures = 0;

for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    failures += 1;
    console.error(`FALLO ${path.relative(ROOT, file)}`);
    console.error((result.stderr || "").trim());
  }
}

if (failures > 0) {
  console.error(`${failures} archivo(s) con errores de sintaxis.`);
  process.exit(1);
}

console.log(`Sintaxis OK: ${files.length} archivos.`);
