"""Markdown catalog and per-role full-text search for the local demo."""

from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from hashlib import sha256
from pathlib import Path
import re
import sqlite3
import unicodedata


ROLES = ("public", "employee", "manager")
STAFF = ("employee", "manager")
HEADING = re.compile(r"^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$")
FIELDS = {
    "code": ("код документа", "номер документа", "документ №"),
    "version": ("версия", "версия документа", "номер версии"),
    "effective_date": (
        "дата вступления в силу", "дата введения", "дата введения в действие",
    ),
    "declared_status": ("статус", "статус документа"),
    "declared_owner": (
        "владелец документа", "ответственный за актуализацию",
        "ответственный за содержание", "ответственный департамент",
    ),
    "topic_label": ("тема", "категория"),
}
STOP = set("""
а без бы был быть в взять во вы где для до его если за и из или их как какая
какие какой когда кто ли мне можно на надо найти нам намедни нужно о об
один он от по под пожалуйста при про с сама сколько со так там то у
чего чем что чтобы это я делать сделать можете скажите подскажите
""".split())


@dataclass(frozen=True)
class DemoGrant:
    prefix: str
    roles: tuple[str, ...]
    topic: str
    sites: tuple[str, ...] = ()
    region: str = ""


# Editable teaching grants. A title/role mention never authorizes access.
GRANTS = ()

PUBLIC_TEXT = """# Учебная памятка о демонстрации

Этот материал создан для прототипа и доступен всем трём учебным ролям.

## Для чего нужна демоверсия

Демоверсия показывает, как искать фрагменты базы знаний и открывать источник.
Переключатель ролей показывает разницу между учебными правами доступа.
"""

COMPLAINT_TEXT = """# Учебный шаблон жалобы покупателя

## Шаблон жалобы

Тема: жалоба на обслуживание или покупку.
Укажите магазин, дату, обстоятельства и желаемый результат обращения.
При наличии приложите сведения о покупке. В демо используйте вымышленные данные.
"""

FINANCE_TEXT = """# Учебный отчёт о полугодовой доходности

## Состав отчёта о полугодовой доходности

Шаблон финансового отчёта включает период, выручку, операционные расходы и
маржу по подразделениям. Здесь показана примерная структура без показателей компании.
"""

DEMO_FIXTURES = (
    ("demo", "Учебная памятка", PUBLIC_TEXT, ROLES, "demo"),
    ("complaint", "Учебный шаблон жалобы", COMPLAINT_TEXT, ROLES, "complaint"),
    ("finance", "Учебный отчёт о полугодовой доходности", FINANCE_TEXT, ("manager",), "finance"),
)
DEMO_SOURCE_IDS = frozenset(fixture[0] for fixture in DEMO_FIXTURES)


def normalized(text):
    return unicodedata.normalize("NFC", text).casefold().replace("ё", "е")


def words(text):
    return re.findall(r"[^\W_]+", normalized(text))


def query_words(text):
    return list(dict.fromkeys(word for word in words(text) if word not in STOP and len(word) >= 2))[:24]


def trigrams(word):
    padded = f"  {word} "
    return {padded[pos:pos + 3] for pos in range(len(padded) - 2)}


def distance_at_most_one(a, b):
    if abs(len(a) - len(b)) > 1:
        return False
    if len(a) > len(b):
        a, b = b, a
    pos = next((i for i, char in enumerate(a) if char != b[i]), len(a))
    if len(a) < len(b):
        return a[pos:] == b[pos + 1:]
    return a[pos + 1:] == b[pos + 1:] or (
        a[pos:pos + 2] == b[pos:pos + 2][::-1] and a[pos + 2:] == b[pos + 2:]
    )


def parse_document(document_id, filename, text, grant):
    lines = text.splitlines()
    title = next((line[2:].strip() for line in lines if line.startswith("# ")), Path(filename).stem)
    header = "\n".join(lines[:22])
    metadata = {}
    for key, labels in FIELDS.items():
        labels = "|".join(re.escape(label) for label in labels)
        m = re.search(rf"^\s*(?:[-*]\s+)?\*\*(?:{labels}):\*\*\s*([^\n]+)", header, re.I | re.M)
        metadata[key] = m[1].strip() if m else None

    sections = []
    stack = []
    start = 0

    def save(end):
        body_start, body_end = start, end
        while body_start < body_end and not lines[body_start].strip():
            body_start += 1
        while body_end > body_start and not lines[body_end - 1].strip():
            body_end -= 1
        if body_start == body_end:
            return

        path = " › ".join(name for depth, name in stack if depth > 1) or "Введение"
        split_at = body_start
        for line_num in range(body_start, body_end):
            if line_num - split_at > 28 and not lines[line_num].strip():
                sections.append((path, split_at + 1, line_num, "\n".join(lines[split_at:line_num])))
                split_at = line_num + 1
        if split_at < body_end:
            sections.append((path, split_at + 1, body_end, "\n".join(lines[split_at:body_end])))

    fence = None
    for pos, line in enumerate(lines):
        fence_match = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if fence_match:
            marker, suffix = fence_match.groups()
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence) and not suffix.strip():
                fence = None
            continue
        heading = HEADING.match(line) if fence is None else None
        if heading:
            save(pos)
            level = len(heading[1])
            stack = [(depth, name) for depth, name in stack if depth < level]
            stack.append((level, heading[2]))
            start = pos + 1
    save(len(lines))
    return {
        "id": document_id, "file": filename, "title": title, "metadata": metadata,
        "grant": asdict(grant) if grant else None, "lines": lines, "sections": sections,
    }


def load_catalog(root):
    paths = sorted(root.rglob("*.md"))
    if not paths:
        raise ValueError(f"В папке {root} нет файлов Markdown")
    matched = Counter()
    hashes = Counter()
    documents = {}
    for path in paths:
        filename = unicodedata.normalize("NFC", path.relative_to(root).as_posix())
        text = path.read_text(encoding="utf-8-sig")
        hashes[sha256(text.encode()).hexdigest()] += 1
        grants = [grant for grant in GRANTS if normalized(path.name).startswith(normalized(grant.prefix))]
        if len(grants) > 1:
            raise ValueError(f"Несколько учебных разрешений для {filename}")
        grant = grants[0] if grants else None
        if grant:
            matched[grant.prefix] += 1
        document_id = sha256(filename.encode()).hexdigest()[:16]
        documents[document_id] = parse_document(document_id, filename, text, grant)

    bad = [grant.prefix for grant in GRANTS if matched[grant.prefix] != 1]
    if bad:
        raise ValueError("Для этих учебных правил нужен ровно один файл: " + ", ".join(bad))
    stats = {
        "files": len(documents),
        "bytes": sum(path.stat().st_size for path in paths),
        "empty": sum(not doc["sections"] for doc in documents.values()),
        "exact_duplicates": sum(count - 1 for count in hashes.values()),
        "chunks": sum(len(doc["sections"]) for doc in documents.values()),
        "metadata_coverage": {
            key: sum(bool(doc["metadata"][key]) for doc in documents.values()) for key in FIELDS
        },
        "granted_real_documents": sum(bool(doc["grant"]) for doc in documents.values()),
    }
    for key, title, text, roles, topic in DEMO_FIXTURES:
        documents[key] = parse_document(key, title + ".md", text, DemoGrant("", roles, topic))
    return documents, stats


class RoleIndex:
    def __init__(self, documents, role):
        self.documents = {
            key: document for key, document in documents.items()
            if document["grant"] and role in document["grant"]["roles"]
        }
        self.connection = sqlite3.connect(":memory:")
        self.connection.execute(
            "CREATE VIRTUAL TABLE fragments USING fts5(title, section, body, tokenize='unicode61')"
        )
        self.fragments = {}
        self.vocab = set()
        for key, doc in self.documents.items():
            for section, start, end, body in doc["sections"]:
                indexed = tuple(" ".join(words(value)) for value in (doc["title"], section, body))
                row = self.connection.execute("INSERT INTO fragments VALUES (?, ?, ?)", indexed)
                tokens = tuple(set(value.split()) for value in indexed)
                for value in tokens:
                    self.vocab.update(value)
                self.fragments[row.lastrowid] = (key, section, start, end, body, tokens)
        self.trigram_vocab = defaultdict(set)
        self.word_trigrams = {}
        for word in self.vocab:
            if len(word) >= 4 and word.isalpha():
                self.word_trigrams[word] = trigrams(word)
                for gram in self.word_trigrams[word]:
                    self.trigram_vocab[gram].add(word)

    def variants(self, word, fuzzy):
        exact = [word] if word in self.vocab else []
        if not fuzzy or len(word) < 4 or not word.isalpha():
            return exact
        grams = trigrams(word)
        candidates = Counter(candidate for gram in grams for candidate in self.trigram_vocab[gram])
        ranked = []
        for candidate, shared in candidates.items():
            if candidate == word:
                continue
            similarity = 2 * shared / (len(grams) + len(self.word_trigrams[candidate]))
            common = 0
            for left, right in zip(word, candidate):
                if left != right:
                    break
                common += 1
            related = common >= max(4, max(len(word), len(candidate)) - 3)
            typo = not exact and distance_at_most_one(word, candidate)
            if similarity >= .46 and (related or typo):
                ranked.append((similarity, candidate))
        return exact + [candidate for _, candidate in sorted(ranked, key=lambda x: (-x[0], x[1]))[:5]]

    def search(self, question, fuzzy=True, site="", region="", topic="", limit=3):
        terms = query_words(question)
        options = [self.variants(term, fuzzy) for term in terms]
        expression = " OR ".join(f'"{term}"' for term in sorted({v for group in options for v in group}))
        if not expression:
            return []
        rows = self.connection.execute(
            "SELECT rowid, bm25(fragments, 3.0, 5.0, 1.0) FROM fragments WHERE fragments MATCH ?",
            (expression,),
        )
        scored = []
        need = min(len(terms), max(1 if len(terms) == 1 else 2, (2 * len(terms) + 2) // 3))
        for row, bm25 in rows:
            key, section, start, end, body, tokens = self.fragments[row]
            grant = self.documents[key]["grant"]
            if topic and grant["topic"] != topic:
                continue
            if site and grant["sites"] and site not in grant["sites"]:
                continue
            if grant["region"] and region != grant["region"]:
                continue
            title, headings, content = tokens
            if "полную" in terms and "выборочная" in title:
                continue
            matches = [
                max((1.0 if word == variant else .78 for variant in variants if variant in content or variant in headings), default=0.0)
                for word, variants in zip(terms, options)
            ]
            if sum(bool(match) for match in matches) < need:
                continue
            heading_matches = sum(bool(set(variants) & headings) for variants in options)
            title_matches = sum(bool(set(variants) & title) for variants in options)
            score = sum(matches) + .35 * heading_matches + .22 * title_matches - .12 * bm25
            if "провести" in terms and {"пересчет", "пошаговый"} & headings:
                score += .8
            scored.append((score, row, {
                "id": key, "title": self.documents[key]["title"], "section": section,
                "start": start, "end": end, "excerpt": body,
                "metadata": self.documents[key]["metadata"],
            }))
        return [item for _, _, item in sorted(scored, key=lambda entry: (-entry[0], entry[1]))[:limit]]
