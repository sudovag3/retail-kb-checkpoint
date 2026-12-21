const get = id => document.getElementById(id);
const ui = {
  corpus: get("corpus"), role: get("role"), examples: get("examples"), question: get("question"),
  form: get("search-form"), engine: get("engine-status"), answer: get("answer"),
  search: get("search-screen"), source: get("source-screen"), error: get("error-screen"),
  sourceTitle: get("source-title"), sourceContext: get("source-context"), sourceBody: get("source-body"),
  errorTitle: get("error-title"), errorQuery: get("error-query"), errorMessage: get("error-message"),
  back: get("back-to-results"), edit: get("edit-query"), retry: get("retry"),
};
const submit = ui.form.querySelector("[type=submit]");
const markdown = window.markdownit?.({ html: false, breaks: true });
if (markdown) {
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content || "");
}
const receiving = "Что делать при недостче на приёмке?";
const inventory = "Как провести полную инвентаризацию?";
const noMatch = "Как оформить командировку на Марс?";
const finance = "Что входит в отчёт о полугодовой доходности?";
const scenarios = {
  employee: [
    ["Недостача при приёмке", receiving],
    ["Инвентаризация без уточнения", inventory],
    ["Подготовка магазина к инвентаризации", "Как подготовить магазин к полной инвентаризации?"],
    ["Карточка выдачи СИЗ", "Как заполнить карточку выдачи СИЗ?"],
    ["Проверка упаковки ФРОВ", "Что проверить на упаковке при приёмке ФРОВ?"],
    ["Чек-лист инвентаризации на РЦ", "Где найти чек-лист подготовки к инвентаризации на РЦ?"],
  ],
  public: [
    ["Шаблон жалобы", "Что указать в шаблоне жалобы?"],
    ["Какие данные нужны для жалобы", "Что указать в жалобе на обслуживание?"],
    ["Отчёт для руководителя · проверка доступа", finance],
  ],
  manager: [
    ["Отчёт о доходности", finance],
    ["Заявка на ремонт стеллажа", "Как оформить заявку на ремонт стеллажа в Перми?"],
    ["Регистрация инцидента на РЦ", "Кто регистрирует инцидент и создаёт заявку на РЦ?"],
    ["Недостача при приёмке", receiving],
    ["Чек-лист инвентаризации на РЦ", "Где найти чек-лист подготовки к инвентаризации на РЦ?"],
  ],
};
const pilotScenarios = [
  ["Недостача при приёмке", receiving],
  ["Полная инвентаризация", "Полная инвентаризация товаров"],
  ["Маркировка и этикетки", "Проверка маркировки при приёмке"],
  ["Возврат товара", "Оформление возврата товара"],
  ["Списание", "Списание товаров"],
];
const ruNumber = new Intl.NumberFormat("ru-RU");
let worker, nextId = 0, action = 0, conversation = 0, lastQuestion = "", retryAction;
const pending = new Map();

function node(tag, text, css = "") {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (css) element.className = css;
  return element;
}

function button(text, css, click) {
  const item = node("button", text, css);
  item.type = "button";
  item.addEventListener("click", click);
  return item;
}

function screen(name, focus = true) {
  for (const current of ["search", "source", "error"]) ui[current].hidden = current !== name;
  if (focus) {
    ui[name].querySelector("h1").focus({ preventScroll: true });
    ui[name].scrollIntoView({ block: "nearest" });
  }
}

function failWorker(instance) {
  if (worker !== instance) return;
  worker.terminate();
  worker = undefined;
  for (const job of pending.values()) {
    clearTimeout(job.timer);
    job.reject(new Error("Не удалось запустить поиск"));
  }
  pending.clear();
}

function request(input) {
  if (!worker) {
    const workerURL = new URL("./search-worker.js", import.meta.url);
    workerURL.search = new URL(import.meta.url).search;
    const instance = new Worker(workerURL, { type: "module" });
    worker = instance;
    instance.addEventListener("error", () => failWorker(instance));
    instance.addEventListener("message", ({ data }) => {
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      clearTimeout(job.timer);
      if (data.error) {
        job.reject(new Error("Поиск недоступен"));
        failWorker(instance);
      } else {
        job.resolve(data.result);
      }
    });
  }
  const instance = worker;
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => failWorker(instance), 45000);
    pending.set(id, { resolve, reject, timer });
    instance.postMessage({ ...input, id });
  });
}

function busy(value) {
  submit.disabled = value;
  submit.textContent = value ? "Ищем…" : "Найти в инструкциях";
  ui.form.setAttribute("aria-busy", String(value));
}

function showError(title, detail, retry) {
  ui.errorTitle.textContent = title;
  ui.errorQuery.textContent = lastQuestion;
  ui.errorQuery.hidden = !lastQuestion;
  ui.errorMessage.textContent = detail;
  retryAction = retry;
  ui.retry.hidden = !retry;
  screen("error");
}

function demoQuestion(label, question, isError = false) {
  const item = button(label, "example", () => find(question));
  item.dataset.error = String(isError);
  return item;
}

function setExamples() {
  const items = ui.corpus.value === "pilot" ? pilotScenarios : scenarios[ui.role.value];
  const count = items.length + 1;
  get("example-count").textContent = String(count);
  ui.examples.replaceChildren(
    ...items.map(([label, question]) => demoQuestion(label, question)),
    demoQuestion("Запрос без ответа", noMatch, true),
  );
}

function setMarkdown(element, value) {
  if (markdown) element.innerHTML = markdown.render(value);
  else element.textContent = value;
}

function renderResults(question, result) {
  const container = node("article", "", "result");
  const heading = result.status === "clarify" ? "Нужно уточнение" : "Найденные разделы";
  container.append(node("h2", heading, "result-heading"));
  const body = node("div", "", "result-body");
  container.append(body);

  if (result.status === "clarify") {
    body.append(node("p", result.message));
    for (const choice of result.choices) {
      const item = button(choice, "secondary", () => find(choice));
      item.style.marginInlineEnd = ".6rem";
      body.append(item);
    }
  } else {
    if (result.scope) body.append(node("p", "Контекст · " + result.scope, "source-meta"));
    const list = node("div", "", "source-list");
    for (const source of result.sources || []) {
      const entry = node("section", "", "source-result");
      entry.append(node("h3", source.section));
      entry.append(node("p", source.title + " · строки " + source.start + "–" + source.end, "source-meta"));
      const excerpt = node("div", "", "excerpt");
      setMarkdown(excerpt, source.excerpt);
      entry.append(excerpt, button("Открыть инструкцию", "secondary", () => openSource(source)));
      list.append(entry);
    }
    body.append(list);
    if (Number.isFinite(result.elapsed_ms)) body.append(node("p", "Поиск · " + ruNumber.format(result.elapsed_ms) + " мс", "search-timing"));
  }
  ui.answer.replaceChildren(node("p", question, "query"), container);
}

async function find(question, autoOpenSource = false) {
  if (typeof question !== "string" || !question.trim()) return;
  question = question.trim();
  const ticket = ++action;
  lastQuestion = question;
  ui.question.value = question;
  ui.answer.replaceChildren();
  screen("search", false);
  busy(true);
  const inputs = {
    kind: "search", question, role: ui.role.value, dataset: ui.corpus.value, conversation,
    mode: ui.form.ownerDocument.querySelector('input[name="mode"]:checked').value,
  };
  try {
    const result = await request(inputs);
    if (ticket !== action) return;
    if (inputs.dataset === "demo") ui.engine.textContent = "Поиск по учебным документам готов";
    if (result.status === "no_answer") {
      const basis = inputs.dataset === "pilot" ? "В тестовой выборке" : "В документах этой роли";
      showError("Ответ не найден", basis + " не нашлось подходящей инструкции. Уточните операцию или попробуйте другой запрос.");
      return;
    }
    renderResults(question, result);
    if (autoOpenSource && result.sources?.length) await openSource(result.sources[0]);
    else ui.answer.scrollIntoView({ block: "nearest" });
  } catch {
    if (ticket === action) showError("Поиск недоступен", "Поиск не успел загрузиться. Можно повторить запрос или вернуться к списку примеров.", () => find(question, autoOpenSource));
  } finally {
    if (ticket === action) busy(false);
  }
}

async function openSource(source) {
  const ticket = action;
  try {
    const result = await request({ kind: "source", role: ui.role.value, dataset: ui.corpus.value, source: source.id });
    if (ticket !== action) return;
    if (result.status !== "document") {
      showError("Инструкция недоступна", "Откройте результаты и выберите другой документ.");
      return;
    }
    ui.sourceTitle.textContent = result.title;
    ui.sourceContext.textContent = "Подсвечены строки " + source.start + "–" + source.end + ", найденные по вашему запросу.";
    const lines = result.lines.map((line, index) => {
      const number = index + 1;
      const header = /^#{1,6}\s+/u;
      const row = node("div", "", "doc-line");
      if (source.start <= number && source.end >= number) row.classList.add("active");
      if (header.test(line)) row.classList.add("heading");
      row.append(node("span", String(number), "doc-number"), node("span", line.replace(header, "")));
      return row;
    });
    ui.sourceBody.replaceChildren(...lines);
    screen("source");
  } catch {
    if (ticket === action) showError("Инструкция не загрузилась", "Повторите попытку или задайте другой вопрос.", () => openSource(source));
  }
}

ui.form.addEventListener("submit", event => {
  event.preventDefault();
  find(ui.question.value);
});
function resetSearch() {
  action++;
  conversation++;
  lastQuestion = "";
  ui.question.value = "";
  ui.answer.replaceChildren();
  setExamples();
  busy(false);
  screen("search", false);
}
ui.role.addEventListener("change", resetSearch);
ui.back.addEventListener("click", () => screen("search"));
ui.edit.addEventListener("click", () => {
  screen("search", false);
  ui.question.focus();
  ui.question.select();
});
ui.retry.addEventListener("click", () => retryAction?.());
function prepareSelectedCorpus() {
  const dataset = ui.corpus.value;
  const pilot = dataset === "pilot";
  ui.role.disabled = pilot;
  get("role-help").textContent = pilot
    ? "В нагрузочном режиме поиск идёт по всей открытой выборке."
    : "От роли зависит, какие учебные документы появятся в выдаче.";
  get("archive-link").hidden = !pilot;
  ui.engine.textContent = pilot ? "Загружаем 622 документа и строим индекс…" : "Готовим поиск по учебным документам…";
  request({ kind: "ready", dataset }).then(result => {
    if (ui.corpus.value !== dataset) return;
    ui.engine.textContent = pilot
      ? `${ruNumber.format(result.documents)} документа · ${ruNumber.format(result.fragments)} фрагментов · индекс ${ruNumber.format(result.index_ms)} мс`
      : "Поиск по учебным документам готов";
    if (pilot) {
      ui.engine.dataset.indexMs = result.index_ms;
      ui.engine.dataset.archiveMs = result.archive_ms;
      ui.engine.dataset.fragments = result.fragments;
    }
  }).catch(() => {
    if (ui.corpus.value === dataset) ui.engine.textContent = "Нажмите «Найти в инструкциях», чтобы повторить загрузку";
  });
}

ui.corpus.addEventListener("change", () => {
  resetSearch();
  prepareSelectedCorpus();
});
const params = new URL(location.href).searchParams;
if (params.get("dataset") === "pilot") ui.corpus.value = "pilot";
setExamples();
prepareSelectedCorpus();

const preset = params.get("demo");
if (preset === "source") find(receiving, true);
else if (preset === "result") find(receiving);
else if (preset === "error") find(noMatch);
