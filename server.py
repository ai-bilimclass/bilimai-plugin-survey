"""Serve the questionnaire and collect responses in a private JSON file."""
import argparse
import csv
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sqlite3
from tempfile import NamedTemporaryFile
from threading import Lock
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
COLUMNS = {
    "name": "Аты-жөні", "region": "Өңірі және елді мекені", "school": "Мектебі",
    "subject": "Пәні", "grade": "Сыныбы", "language": "Оқыту тілі",
    "experience": "Еңбек өтілі (жыл)", "students": "Оқушы саны", "age": "Жасы",
    "mastery": "Педагогикалық шеберлік деңгейі / Уровень педагогического мастерства",
    "q1": "1. Платформаны қашаннан бері қолданып жүрсіз?",
    "q2": "2. Ұстаз плагинімен қандай оқу материалдарын дайындайсыз?",
    "q3": "3. Дайын нәтижені өз сыныбыңызға қалай бейімдедіңіз?",
    "q4": "4. Қандай өзгеріс байқадыңыз?",
    "q5": "5. Әріптесіңізге не айтар едіңіз?",
    "english": "6. Ағылшын тілі деңгейі", "share": "6. Тәжірибемен бөлісу",
    "tools": "7. Қолданатын құралдар", "tasks": "7. Codex/Work тапсырмалары",
    "products": "7. Жасап көрген өнімдер", "project": "7. Жоба мысалы",
}
REQUIRED = {"name", "region", "school", "subject", "q1", "q2", "q3", "q4", "q5", "english", "share"}
OPTIONS = {
    "tools": {"ChatGPT чаты", "Codex", "Work"},
    "products": {"Сайт немесе веб-бет", "Білім беру платформасы немесе басқа платформа",
                 "Чат-бот немесе ЖИ көмекшісі", "Веб-қосымша немесе сервис",
                 "Басқа ЖИ өнімі", "Әзірге аталғандардың ешқайсысын жасап көрмедім"},
}
LIMITS = {"experience": 80, "students": 99999, "age": 120}
LEVELS = {"A1", "A2", "B1", "B2", "C1", "C2", "Деңгейімді білмеймін"}


def normalized_answers(data):
    if not isinstance(data, dict) or not REQUIRED <= data.keys() or not data.keys() <= COLUMNS.keys():
        raise ValueError("Invalid fields")
    row = []
    for key in COLUMNS:
        value = data.get(key, [] if key in OPTIONS else "")
        if key in OPTIONS:
            if not isinstance(value, list) or len(value) > len(OPTIONS[key]):
                raise ValueError("Invalid options")
            if any(not isinstance(item, str) or item not in OPTIONS[key] for item in value):
                raise ValueError("Invalid option")
            if len(set(value)) != len(value) or (
                key == "products" and len(value) > 1
                and "Әзірге аталғандардың ешқайсысын жасап көрмедім" in value
            ):
                raise ValueError("Conflicting options")
            row.append(value)
            continue
        if not isinstance(value, str) or len(value) > 6000:
            raise ValueError("Invalid text")
        value = value.strip()
        if key in REQUIRED and not value:
            raise ValueError("Missing required field")
        if key in LIMITS and value and (
            not re.fullmatch(r"[0-9]{1,5}", value) or int(value) > LIMITS[key]
        ):
            raise ValueError("Invalid number")
        if key == "english" and value not in LEVELS:
            raise ValueError("Invalid level")
        row.append(value)
    return row


def spreadsheet_text(value):
    if isinstance(value, list):
        value = " | ".join(value)
    if value.startswith(("\r", "\n", "\t")) or value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def read_rows(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else []


def write_rows(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf-8", delete=False) as output:
        temporary = Path(output.name)
        try:
            json.dump(rows, output, ensure_ascii=False, indent=2)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
            output.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def migrate_sqlite(path):
    with sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True) as database:
        database.row_factory = sqlite3.Row
        rows = [dict(row) for row in database.execute("SELECT * FROM responses ORDER BY submitted_at, id")]
    for row in rows:
        for key in OPTIONS:
            row[key] = row[key].split(" | ") if row[key] else []
    return rows


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--data", type=Path, default=ROOT / "data" / "responses.json")
    parser.add_argument("--import-db", type=Path, help="Import responses from the previous SQLite version")
    parser.add_argument("--export", type=Path, help="Export responses to a CSV file")
    args = parser.parse_args()
    if args.import_db:
        if args.data.exists():
            parser.error("The destination JSON file already exists")
        write_rows(args.data, migrate_sqlite(args.import_db))
        return
    if args.export:
        if args.export.resolve() == args.data.resolve():
            parser.error("The CSV export path must differ from the JSON data path")
        rows = read_rows(args.data)
        with args.export.open("w", encoding="utf-8-sig", newline="") as output:
            writer = csv.writer(output, quoting=csv.QUOTE_ALL)
            writer.writerow(["Жіберілген уақыты (UTC)", *COLUMNS.values(), "Сауалнама тілі / Язык анкеты"])
            for row in rows:
                writer.writerow([row["submitted_at"], *(spreadsheet_text(row.get(key, "")) for key in COLUMNS), row.get("form_language", "kk")])
        return

    lock = Lock()
    page = (ROOT / "index.html").read_bytes()

    class Handler(BaseHTTPRequestHandler):
        def send_bytes(self, status, body, mime):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if urlsplit(self.path).path in {"/", "/Plugin_Platforma_Saualnama.html"}:
                self.send_bytes(200, page, "text/html; charset=utf-8")
            else:
                self.send_error(404)

        def do_POST(self):
            if urlsplit(self.path).path != "/api/responses":
                self.send_error(404)
                return
            if self.headers.get_content_type() != "application/json":
                self.send_error(415)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 262144:
                    self.send_error(413)
                    return
                payload = json.loads(self.rfile.read(length))
                identifier = payload["id"]
                if not isinstance(identifier, str) or not re.fullmatch(r"[a-f0-9-]{32,36}", identifier):
                    raise ValueError("Invalid identifier")
                language = payload.get("language", "kk")
                if language not in ("kk", "ru"):
                    raise ValueError("Invalid language")
                row = normalized_answers(payload["answers"])
            except (ValueError, KeyError, TypeError):
                self.send_error(400)
                return
            try:
                with lock:
                    rows = read_rows(args.data)
                    if not any(response["id"] == identifier for response in rows):
                        rows.append({
                            "id": identifier,
                            "submitted_at": datetime.now(timezone.utc).isoformat(),
                            **dict(zip(COLUMNS, row)),
                            "form_language": language,
                        })
                        write_rows(args.data, rows)
            except (OSError, ValueError):
                self.send_error(503)
                return
            self.send_bytes(200, b'{"saved":true}', "application/json")

    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        print(f"Survey listening on http://{args.host}:{args.port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    run()
