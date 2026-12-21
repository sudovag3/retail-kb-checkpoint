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

self.addEventListener("message", async ({ data: request }) => {
  try {
    const python = await engine;
    python.globals.set("request_json", JSON.stringify(request));
    const result = JSON.parse(python.runPython("dispatch(request_json)"));
    self.postMessage({ id: request.id, result });
  } catch {
    self.postMessage({ id: request.id, error: true });
  }
});
