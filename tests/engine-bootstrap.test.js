import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bootEngine, describeEngineError, ENGINE_MODULES } from "../engine/bootstrap.js";

const html = readFileSync("index.html", "utf8");
const app = readFileSync("app.js", "utf8");

function fakeTarget() {
  const events = [];
  return { events, dispatchEvent: (event) => events.push(event.type) };
}

// `then` debe quedar indefinido: un Proxy que lo devuelve se comporta como
// thenable y la promesa nunca se resolvería.
const fakeModule = () => new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : () => String(key)) });
const resolveAll = () => Promise.resolve(fakeModule());

test("la carga correcta publica el estado y los espacios de nombres", async () => {
  const target = fakeTarget();
  const state = await bootEngine({ importer: resolveAll, target });

  assert.equal(state.status, "ready");
  assert.equal(target.AXIOM_ENGINE_STATE.status, "ready");
  assert.equal(target.AXIOM_ANALYTICS.analyzeMatch(), "analyzeMatch");
  assert.equal(target.AXIOM_REPORT.buildMatchReport(), "buildMatchReport");
  assert.ok(target.events.includes("axiom:engine-loading"), "debe anunciar la carga");
  assert.ok(target.events.includes("axiom:engine-ready"), "debe anunciar el éxito");
  assert.ok(!target.events.includes("axiom:engine-failed"));
});

test("un módulo que no se descarga se publica como fallo, sin exponer nada a medias", async () => {
  const target = fakeTarget();
  const importer = (specifier) => (specifier.startsWith("./match-report.js")
    ? Promise.reject(new Error(`Failed to fetch dynamically imported module: http://localhost/engine/match-report.js?token=secreto`))
    : Promise.resolve({}));

  const state = await bootEngine({ importer, target });

  assert.equal(state.status, "failed");
  assert.equal(state.failures.length, 1);
  assert.equal(state.failures[0].module, "./match-report.js");
  assert.equal(state.failures[0].reason, "No se pudo descargar el módulo");
  assert.doesNotMatch(JSON.stringify(state.failures), /secreto|http:\/\//, "sin URL ni credenciales");
  assert.equal(target.AXIOM_ANALYTICS, undefined, "no se publica un motor incompleto");
  assert.ok(target.events.includes("axiom:engine-failed"));
  assert.ok(!target.events.includes("axiom:engine-ready"));
});

test("el reintento recupera la carga y marca el número de intento", async () => {
  const target = fakeTarget();
  const urls = [];
  let failFirst = true;
  const importer = (specifier) => {
    urls.push(specifier);
    if (specifier.includes("?retry=1")) return resolveAll();
    return failFirst ? Promise.reject(new Error("Failed to fetch dynamically imported module")) : resolveAll();
  };

  const first = await bootEngine({ importer, target });
  assert.equal(first.status, "failed");
  failFirst = false;

  const second = await bootEngine({ importer, target, retry: 1, attempts: 2 });
  assert.equal(second.status, "ready");
  assert.equal(second.attempts, 2);
  assert.ok(urls.some((url) => url.endsWith("?retry=1")), "el reintento debe evitar el módulo fallido en caché");
  assert.equal(target.AXIOM_ENGINE_STATE.status, "ready");
});

test("mientras carga no se declara ningún fallo", async () => {
  const target = fakeTarget();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const importer = () => gate.then(() => ({}));
  const pending = bootEngine({ importer, target, timeoutMs: 5000 });

  assert.equal(target.AXIOM_ENGINE_STATE.status, "loading");
  assert.ok(target.events.includes("axiom:engine-loading"));
  assert.ok(!target.events.includes("axiom:engine-failed"), "cargando no es un error");

  release();
  const state = await pending;
  assert.equal(state.status, "ready");
});

test("una carga que se pasa de tiempo se informa como lenta, no como fallo", async () => {
  const target = fakeTarget();
  const state = await bootEngine({ importer: () => new Promise(() => {}), target, timeoutMs: 10 });

  assert.equal(state.status, "loading");
  assert.equal(state.slow, true);
  assert.ok(!target.events.includes("axiom:engine-failed"));
});

test("el diagnóstico técnico no incluye direcciones ni parámetros", () => {
  assert.equal(
    describeEngineError("Failed to fetch dynamically imported module: http://x/engine/a.js?v=1"),
    "No se pudo descargar el módulo"
  );
  assert.equal(describeEngineError("Unexpected token '<'"), "El módulo tiene un error de sintaxis");
  const generic = describeEngineError("Fallo en http://localhost:12001/engine/a.js?key=abc");
  assert.doesNotMatch(generic, /http:|key=abc/);
  assert.ok(generic.length <= 160);
});

test("todos los módulos del arranque existen en disco", () => {
  assert.ok(ENGINE_MODULES.length >= 20, "se esperaba el cierre transitivo del motor");
  for (const entry of ENGINE_MODULES) {
    assert.ok(readFileSync(new URL(`../engine/${entry.specifier}`, import.meta.url)), entry.specifier);
  }
});

test("la interfaz avisa, diagnostica y permite reintentar", () => {
  assert.match(html, /id="engine-notice"/);
  assert.match(html, /import\("\.\/engine\/bootstrap\.js"\)/);
  assert.match(app, /axiom:engine-failed/);
  assert.match(app, /axiom:engine-ready/);
  assert.match(app, /data-engine-retry/);
  assert.match(app, /window\.AXIOM_ENGINE_RETRY\s*=\s*retryEngineLoad/);
  assert.match(app, /engine\/bootstrap\.js\?retry=/);
});
