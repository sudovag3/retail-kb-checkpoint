"""Run the existing role-based search against fictional teaching documents."""

import json
from time import perf_counter

from assistant import Assistant
from index import DEMO_FIXTURES, ROLES, STAFF, DemoGrant, parse_document


STOREFRONT_FIXTURES = (
    (
        "receiving", "Приёмка поставки в магазине", STAFF, "receiving", ("store",),
        """# Приёмка поставки в магазине

## Недостача при приёмке

Если при приёмке фактическое количество товара меньше количества по накладной, оформите акт о расхождении.

1. Сверьте код и название позиции с накладной.
2. Укажите в акте количество по накладной и фактическое количество.
3. Передайте акт старшему смены и оставьте спорную позицию на проверке.

## Что проверить на упаковке при приёмке ФРОВ

Осмотрите упаковку свежих фруктов и овощей (ФРОВ) на повреждения. Проверьте маркировку, название товара и совпадение штрихкода с накладной. Если этикетка повреждена, отложите товар до проверки.
""",
    ),
    (
        "stocktake-store", "Инвентаризация в магазине", STAFF, "inventory", ("store",),
        """# Инвентаризация в магазине

## Подготовка магазина к полной инвентаризации

Чтобы подготовить магазин к полной инвентаризации, проверьте список зон и назначьте ответственных. Завершите приёмку открытых поставок и приготовьте листы пересчёта.

## Как провести полную инвентаризацию в магазине

1. Разделите торговый зал и подсобное помещение на зоны.
2. Пересчитайте все позиции в каждой зоне и внесите количество в лист пересчёта.
3. Перепроверьте позиции, по которым количество расходится с учётным. Передайте итог старшему смены.

## Фиксация результатов

Внесите в лист пересчёта код, фактическое количество и номер зоны. Если сотрудник провёл повторный пересчёт, используйте подтверждённое количество.
""",
    ),
    (
        "stocktake-dc", "Инвентаризация на распределительном центре", STAFF, "inventory", ("dc",),
        """# Инвентаризация на распределительном центре

## Чек-лист подготовки к инвентаризации на РЦ

1. Отметьте складские ячейки, включённые в пересчёт.
2. Проверьте сканеры и назначьте сотрудников по зонам.
3. Подготовьте список незавершённых перемещений.

## Как провести полную инвентаризацию на РЦ

1. Получите список складских ячеек на пересчёт.
2. Сканируйте ячейку и код каждой позиции, затем внесите фактическое количество.
3. Передайте расхождения координатору и пересчитайте спорные ячейки по его заданию.

## Фиксация результатов

Зафиксируйте номер складской ячейки, код позиции и подтверждённое количество. Запишите отдельно причины расхождений, если они установлены.
""",
    ),
    (
        "ppe-card", "Карточка выдачи СИЗ", STAFF, "ppe", ("store", "dc"),
        """# Карточка выдачи СИЗ

## Как заполнить карточку выдачи СИЗ

Укажите должность сотрудника, вид выданного средства защиты, размер, количество и дату выдачи. При получении сотрудник подтверждает выдачу подписью.
""",
    ),
    (
        "rack-repair", "Заявка на ремонт стеллажа в Перми", ("manager",), "rack", ("dc",),
        """# Учебная инструкция по ремонту складского оборудования

## Как оформить заявку на ремонт стеллажа в Перми

В заявке на ремонт стеллажа укажите его номер и место на складе, опишите дефект и приложите фотографию. Передайте заявку ответственному за складское оборудование.
""",
    ),
    (
        "dc-incident", "Регистрация инцидента на РЦ", ("manager",), "incident", ("dc",),
        """# Учебный порядок регистрации инцидента на РЦ

## Кто регистрирует инцидент и создаёт заявку

Руководитель смены регистрирует инцидент в журнале и создаёт заявку. В заявке указывает дату, место, краткое описание и принятые меры.
""",
    ),
)

documents = {
    key: parse_document(key, title + ".md", body, DemoGrant("", roles, topic))
    for key, title, body, roles, topic in DEMO_FIXTURES
}
for key, title, roles, topic, sites, body in STOREFRONT_FIXTURES:
    region = "perm" if key == "rack-repair" else ""
    documents[key] = parse_document(key, title + ".md", body, DemoGrant("", roles, topic, sites, region))

assistant = Assistant(documents)
conversation = None
context = None


def dispatch(payload):
    global conversation, context

    request = json.loads(payload)
    if request["kind"] == "ready":
        return json.dumps({"status": "ready", "documents": len(documents)})

    role = request.get("role")
    if role not in ROLES:
        raise ValueError("Unknown demo role")

    if request["kind"] == "source":
        source = assistant.indexes[role].documents.get(request.get("source"))
        if source is None:
            return json.dumps({"status": "unavailable"})
        return json.dumps({
            "status": "document",
            "title": source["title"],
            "lines": source["lines"],
        }, ensure_ascii=False)

    question = request.get("question", "")
    if request["kind"] != "search" or not isinstance(question, str) or not 0 < len(question.strip()) <= 5000:
        raise ValueError("Invalid search request")

    key = (role, request.get("conversation"))
    if key != conversation:
        conversation, context = key, None
    start = perf_counter()
    answer, context = assistant.answer(
        role, question.strip(), previous=context, fuzzy=request.get("mode") != "baseline"
    )
    answer["elapsed_ms"] = round((perf_counter() - start) * 1000, 1)
    return json.dumps(answer, ensure_ascii=False)
