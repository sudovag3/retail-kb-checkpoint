const get = id => document.getElementById(id);
const ui = {
  corpus: get("corpus"), role: get("role"), examples: get("examples"), question: get("question"),
  form: get("search-form"), engine: get("engine-status"), answer: get("answer"),
  search: get("search-screen"), source: get("source-screen"), error: get("error-screen"),
  sourceTitle: get("source-title"), sourceContext: get("source-context"), sourceBody: get("source-body"),
  errorTitle: get("error-title"), errorQuery: get("error-query"), errorMessage: get("error-message"),
  haiku: get("haiku-mode"), haikuStatus: get("haiku-status"), haikuSwitch: get("haiku-switch"),
  back: get("back-to-results"), edit: get("edit-query"), retry: get("retry"),
};
const submit = ui.form.querySelector("[type=submit]");
const markdown = window.markdownit?.({ html: false, breaks: true });
if (markdown) {
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content || "");
}
const receiving = "Что делать при недостче на приёмке?";
const inventory = "Как провести полную инвентаризацию?";
const complaint = "Что указать в шаблоне жалобы?";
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
    ["Шаблон жалобы", complaint],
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
let worker, nextId = 0, action = 0, conversation = 0, lastQuestion = "", retryAction, haikuEndpoint;
const configurationURL = new URL("./haiku-config.json", import.meta.url);
configurationURL.search = new URL(import.meta.url).search;
const haikuConfig = fetch(configurationURL, {cache: "no-store"})
  .then(async response => {
    if (!response.ok) return;
    const config = await response.json();
    const url = new URL(config.endpoint);
    if (url.protocol !== "https:" && url.hostname !== "127.0.0.1") return;
    haikuEndpoint = url;
  }).catch(() => {}).finally(updateHaikuControl);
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
  submit.textContent = value ? "Обрабатываем…" : "Отправить";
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

function updateHaikuControl() {
  const demo = ui.corpus.value === "demo";
  ui.haikuSwitch.hidden = !demo;
  ui.haikuStatus.hidden = !demo;
  ui.haikuStatus.textContent = haikuEndpoint
    ? "Haiku получает вопрос и найденные учебные выдержки."
    : "Haiku подключается к серверу. Поиск по учебным документам доступен.";
}

async function generate(question, hits, role) {
  await haikuConfig;
  if (!haikuEndpoint) {
    return { ...hits, generation_notice: "Сервер Haiku пока не подключён. Ниже — найденные выдержки." };
  }
  try {
    const response = await fetch(haikuEndpoint, {
      method: "POST",
      headers: {"Content-Type":"application/json"},
      body: JSON.stringify({
        role, question,
        sources: hits.sources.map(({id,start,end}) => ({id,start,end})),
      }),
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json();
    if (result.status === "generated") return { ...hits, ...result };
    return { ...hits, generation_notice: result.message || "Haiku не вернул ответ. Ниже — найденные выдержки." };
  } catch {
    return { ...hits, generation_notice: "Не удалось получить ответ Haiku. Ниже — найденные выдержки." };
  }
}

function appendTurn(question) {
  const turn = node("div", "", "chat-turn");
  turn.append(node("p", question, "chat-question"));
  turn.setAttribute("aria-busy", "true");
  ui.answer.append(turn);
  return turn;
}

function renderResults(turn, result) {
  const container = node("article", "", "result");
  const heading = {clarify: "Нужно уточнение", generated: "Ответ Claude Haiku", no_answer: "Ответ не найден"}[result.status] || "Найденные разделы";
  container.append(node("h2", heading, "result-heading"));
  const body = node("div", "", "result-body");
  container.append(body);

  if (result.generation_notice) body.append(node("p", result.generation_notice, "generation-notice"));
  if (result.status === "clarify" || result.status === "no_answer") {
    body.append(node("p", result.message));
    for (const choice of result.choices || []) {
      const item = button(choice, "secondary", () => find(choice));
      item.style.marginInlineEnd = ".6rem";
      body.append(item);
    }
  } else {
    if (result.scope) body.append(node("p", "Контекст · " + result.scope, "source-meta"));
    if (result.answer_items?.length) {
      const points = node("ul", "", "haiku-points");
      for (const point of result.answer_items) {
        const item = node("li", point.text + " ");
        const source = result.sources[point.source_index];
        if (source) {
          const citation = button("[" + (point.source_index + 1) + "]", "citation", () => openSource(source));
          citation.title = point.quote;
          item.append(citation);
        }
        points.append(item);
      }
      body.append(points);
    }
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
    if (result.followups?.length) {
      const followups = node("div", "", "followups");
      followups.append(node("h3", "Продолжить диалог"));
      const row = node("div", "", "followup-row");
      const retained = {conversation, role: ui.role.value, sources: result.sources};
      for (const question of result.followups) row.append(button(question, "secondary", () => find(question, false, retained)));
      followups.append(row);
      body.append(followups);
    }
    if (Number.isFinite(result.elapsed_ms)) body.append(node("p", "Поиск · " + ruNumber.format(result.elapsed_ms) + " мс", "search-timing"));
  }
  turn.append(container);
  turn.setAttribute("aria-busy", "false");
}

async function find(question, autoOpenSource = false, retained = null) {
  if (typeof question !== "string" || !question.trim() || submit.disabled) return;
  question = question.trim();
  const ticket = ++action;
  lastQuestion = question;
  ui.question.value = "";
  screen("search", false);
  busy(true);
  const turn = appendTurn(question);
  const inputs = {
    kind: "search", question, role: ui.role.value, dataset: ui.corpus.value, conversation,
    mode: ui.form.ownerDocument.querySelector('input[name="mode"]:checked').value,
  };
  const wantsHaiku = inputs.dataset === "demo" && ui.haiku.checked && !autoOpenSource;
  try {
    const followup = wantsHaiku && retained?.conversation === conversation && retained.role === ui.role.value;
    const hits = followup ? {status:"evidence",sources:retained.sources} : await request(inputs);
    if (ticket !== action) return;
    if (inputs.dataset === "demo") ui.engine.textContent = "Поиск по учебным документам готов";
    if (hits.status === "no_answer") {
      const basis = inputs.dataset === "pilot" ? "В тестовой выборке" : "В документах этой роли";
      const message = basis + " не нашлось подходящей инструкции. Уточните операцию или попробуйте другой запрос.";
      renderResults(turn, {status:"no_answer", message});
      showError("Ответ не найден", message);
      return;
    }
    const result = wantsHaiku && hits.status === "evidence" ? await generate(question, hits, inputs.role) : hits;
    if (ticket !== action) return;
    renderResults(turn, result);
    if (autoOpenSource && result.sources?.length) await openSource(result.sources[0]);
    else turn.scrollIntoView({ block: "nearest" });
  } catch {
    if (ticket === action) {
      renderResults(turn, {status:"no_answer", message:"Поиск не успел загрузиться."});
      showError("Поиск недоступен", "Поиск не успел загрузиться. Можно повторить запрос или вернуться к списку примеров.", () => find(question, autoOpenSource, retained));
    }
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
  ui.question.value = lastQuestion;
  ui.question.focus();
  ui.question.select();
});
ui.retry.addEventListener("click", () => retryAction?.());
function prepareSelectedCorpus() {
  const dataset = ui.corpus.value;
  const pilot = dataset === "pilot";
  updateHaikuControl();
  get("search-title").textContent = pilot ? "Нагрузочный поиск" : "Чат по инструкциям";
  get("chat-intro").textContent = pilot ? "Проверьте поиск на открытой выборке из 622 документов." : "Задайте вопрос или продолжите диалог о найденной инструкции.";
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
else if (preset === "haiku") { ui.role.value = "public"; setExamples(); find(complaint); }
