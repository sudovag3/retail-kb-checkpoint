import { loadPyodide } from "./runtime/pyodide.mjs";

const moduleNames = ["index.py", "assistant.py", "generation.py", "browser_bridge.py"];

const engine = (async () => {
  const scripts = Promise.all(moduleNames.map(async name => {
    const sourceURL = new URL("python/" + name, import.meta.url);
    sourceURL.search = new URL(import.meta.url).search;
    const response = await fetch(sourceURL);
    if (!response.ok) throw new Error("Не удалось загрузить поиск");
    return [name, await response.text()];
  }));
  const python = await loadPyodide({ indexURL: new URL("runtime/", import.meta.url).href });
  for (const [name, source] of await scripts) python.FS.writeFile(name, source);
  python.runPython("from browser_bridge import dispatch");
  return python;
})();

let archiveReady;

function loadArchive(python) {
  archiveReady ??= (async () => {
    const start = performance.now();
    const url = new URL("data/pilot-622.zip", import.meta.url);
    url.search = new URL(import.meta.url).search;
    const response = await fetch(url);
    if (!response.ok) throw new Error("Не удалось загрузить тестовую выборку");
    python.FS.writeFile("pilot-622.zip", new Uint8Array(await response.arrayBuffer()));
    return Math.round(performance.now() - start);
  })();
  return archiveReady;
}

self.addEventListener("message", async ({ data: request }) => {
  try {
    const python = await engine;
    const archiveMs = request.dataset === "pilot" ? await loadArchive(python) : undefined;
    python.globals.set("request_json", JSON.stringify(request));
    const result = JSON.parse(python.runPython("dispatch(request_json)"));
    if (archiveMs !== undefined && request.kind === "ready") result.archive_ms = archiveMs;
    self.postMessage({ id: request.id, result });
  } catch {
    self.postMessage({ id: request.id, error: true });
  }
});
