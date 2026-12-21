"""Loopback demo of role-scoped knowledge-base answers."""

import argparse
from dataclasses import dataclass
from getpass import getpass
from html import escape
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from os import environ
from pathlib import Path
import re
from time import perf_counter
from urllib.parse import parse_qs, urlsplit

from generation import ClaudeClient, generate_demo_answer
from index import ROLES, RoleIndex, load_catalog, normalized


HERE = Path(__file__).resolve().parent
MISSING = "В доступных материалах подтверждённый ответ не найден. Попробуйте уточнить процесс или объект."
SITE_LABELS = {"store": "магазин", "dc": "распределительный центр"}
REGION_LABELS = {"volga-north": "Волга-Север", "perm": "Пермь"}


@dataclass
class Context:
    question: str
    site: str = ""
    region: str = ""
    waiting: bool = False
    topic: str = ""
    followups: tuple = ()
    followup_sources: tuple = ()


def scope(question):
    text = normalized(question)
    sites = set()
    if re.search(r"\bмагазин\w*\b", text):
        sites.add("store")
    if re.search(r"\bрц\b|\bраспределительн\w+ центр\w*\b|\bна складе\b", text):
        sites.add("dc")
    region = ""
    if re.search(r"волга[\s\-–—]+север", text):
        region = "volga-north"
    if re.search(r"\bперм[ьи]\b", text):
        region = "perm"
        sites.add("dc")
    return sites, region


def is_inventory(question):
    return bool(re.search(r"инвент[ао]ризац|инветаризац|инвентарзиац|инвентарзац", normalized(question)))


def detect_topic(question):
    text = normalized(question)
    if is_inventory(text):
        return "inventory"
    if re.search(r"\bпри[её]м\w*|\bнедостач\w*|\bпересорт\w*", text):
        return "receiving"
    if re.search(r"\bсиз\b", text):
        return "ppe"
    if re.search(r"\bстеллаж\w*", text):
        return "rack"
    return ""


def without_scope(question):
    return re.sub(
        r"\b(?:распределительн\w+\s+центр\w*|магазин\w*|на складе|рц|волга[\s\-–—]+север|перм[ьи])\b",
        " ", normalized(question)
    )


class Assistant:
    def __init__(self, documents, generator=None):
        self.indexes = {role: RoleIndex(documents, role) for role in ROLES}
        self.generator = generator

    def answer(self, role, question, previous=None, fuzzy=True, generate=False):
        index = self.indexes[role]
        sites, region = scope(question)
        site = next(iter(sites)) if len(sites) == 1 else ""
        topic = detect_topic(question)
        conversational = re.match(r"^\s*а\s", normalized(question))
        current = Context(question, site, region)
        if previous and previous.waiting and not topic and site:
            core = without_scope(question).strip(" .?!,–—-")
            if core in ("", "в", "на", "это в", "это на"):
                current = Context(previous.question, site, region)
                topic = "inventory"
        elif previous and conversational and previous.topic == "inventory" and not topic:
            current = Context(question, site or previous.site, region or (previous.region if not site else ""))
            topic = "inventory"
        available_sites = {
            value for doc in index.documents.values()
            if doc["grant"]["topic"] == topic for value in doc["grant"]["sites"]
        }
        if topic == "inventory" and len(available_sites) > 1 and not current.site:
            current.waiting = True
            current.topic = topic
            return {
                "status": "clarify",
                "message": "Уточните, пожалуйста, где проходит инвентаризация: в магазине или в распределительном центре (РЦ)?",
                "sources": [],
                "choices": ["В магазине", "На РЦ"],
            }, current

        lookup = without_scope(current.question) if (current.site or current.region) else current.question
        if conversational and topic == "inventory" and re.search(r"фикс\w+ результ", normalized(lookup)):
            lookup = "фиксация результатов"
        if generate and previous and question in previous.followups:
            sources = [source for source in previous.followup_sources if source["id"] in index.documents]
        else:
            sources = index.search(lookup, fuzzy=fuzzy, site=current.site, region=current.region, topic=topic)
        if not sources:
            return {"status": "no_answer", "message": MISSING, "sources": []}, None

        context_label = ", ".join(filter(None, (SITE_LABELS.get(current.site), REGION_LABELS.get(current.region))))
        current.topic = topic
        response = {
            "status": "evidence",
            "message": "В доступной базе найдены фрагменты по Вашему вопросу.",
            "scope": context_label,
            "sources": sources,
        }
        if generate:
            response = generate_demo_answer(response, current.question, self.generator)
            current.followups = tuple(response.get("followups", ()))
            if current.followups:
                current.followup_sources = tuple(response["sources"])
        return response, current


class DemoHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def send_content(self, data, kind, code=200):
        if isinstance(data, str):
            data = data.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", kind + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def json(self, data, code=200):
        self.send_content(json.dumps(data, ensure_ascii=False), "application/json", code)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/":
            page = (HERE / "demo.html").read_bytes()
            if self.server.assistant.generator is not None:
                page = page.replace(b'data-claude="off"', b'data-claude="on"', 1)
            return self.send_content(page, "text/html")
        if url.path == "/assets/markdown-it.min.js":
            return self.send_content((HERE / "vendor" / "markdown-it.min.js").read_bytes(), "text/javascript")
        if not url.path.startswith("/source/"):
            return self.send_error(404)
        parts = url.path.split("/")
        if len(parts) != 4 or parts[2] not in self.server.assistant.indexes:
            return self.send_error(404)
        _, _, role, key = parts
        doc = self.server.assistant.indexes[role].documents.get(key)
        if doc is None:
            return self.send_error(404)
        query = parse_qs(url.query)
        try:
            start = int(query.get("start", ["1"])[0])
            end = int(query.get("end", [str(start)])[0])
        except ValueError:
            return self.send_error(400)
        lines = "\n".join(
            f'<span id="L{i}"{" class=focus" if start <= i <= end else ""}>'
            f'<small>{i:>4}</small>  {escape(line)}</span>'
            for i, line in enumerate(doc["lines"], 1)
        )
        self.send_content(
            '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Источник</title>'
            '<style>body{margin:2rem auto;max-width:1060px;padding:0 1rem;font:16px system-ui;'
            'background:#f8faf9;color:#142d27}small{color:#61756d}pre{white-space:pre-wrap;'
            'overflow-wrap:anywhere;line-height:1.55}span{display:block;scroll-margin-top:1rem}'
            '.focus{background:#e2f1e8}</style>'
            f'<h1>{escape(doc["title"])}</h1><p>Локальная Markdown-выгрузка</p><pre>{lines}</pre></html>',
            "text/html",
        )

    def do_POST(self):
        if self.path != "/api/search":
            return self.send_error(404)
        try:
            count = int(self.headers.get("Content-Length", "0"))
            if not 0 < count <= 40000:
                raise ValueError
            data = json.loads(self.rfile.read(count))
            role, question, session = data["role"], data["question"], data["session"]
            if not all(isinstance(value, str) for value in (role, question, session)):
                raise ValueError
            if role not in ROLES or not question.strip() or len(question) > 5000:
                raise ValueError
            if not re.fullmatch(r"[a-zA-Z0-9-]{1,64}", session):
                raise ValueError
            mode = data.get("mode", "trigrams")
            generate = data.get("generate", False)
            if mode not in ("trigrams", "baseline") or not isinstance(generate, bool):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            return self.json({"message": "Введите запрос длиной от 1 до 5000 символов и выберите учебную роль."}, 400)
        start = perf_counter()
        key = (role, session)
        previous = self.server.sessions.pop(key, None)
        response, context = self.server.assistant.answer(
            role, question.strip(), previous, fuzzy=mode == "trigrams", generate=generate
        )
        if context:
            if len(self.server.sessions) >= 256:
                self.server.sessions.pop(next(iter(self.server.sessions)))
            self.server.sessions[key] = context
        for source in response["sources"]:
            first, last = source["start"], source["end"]
            source["link"] = f"/source/{role}/{source['id']}?start={first}&end={last}#L{first}"
        response["elapsed_ms"] = round((perf_counter() - start) * 1000, 1)
        self.json(response)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path.home() / "Downloads" / "Dataset")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--audit", action="store_true", help="Print catalog statistics and exit.")
    parser.add_argument("--claude", action="store_true", help="Enable generation on synthetic sources only.")
    options = parser.parse_args()
    documents, stats = load_catalog(options.dataset)
    if options.audit:
        print(json.dumps(stats, ensure_ascii=False, indent=2))
        return
    generator = None
    if options.claude:
        key = (environ.get("PROXY_API_KEY") or getpass("Ключ ProxyAPI (ввод скрыт): ")).strip()
        if not key:
            parser.error("Для режима Claude нужен ключ ProxyAPI.")
        generator = ClaudeClient(key)
    with HTTPServer(("127.0.0.1", options.port), DemoHandler) as server:
        server.assistant = Assistant(documents, generator)
        server.sessions = {}
        print(f"Демо открыто на http://127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
