import ctypes
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit


MAX_BYTES = 100_000_000
OFFICE = {"doc", "docx", "xls", "xlsx", "ppt", "pptx"}
IMAGES = {"png": "PNG", "jpg": "JPEG", "jpeg": "JPEG", "webp": "WEBP"}
PROFILE = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
  </item>
</oor:items>
"""
IMAGE_CHECK = """
import sys
from PIL import Image
Image.MAX_IMAGE_PIXELS = 70_000_000
with Image.open(sys.argv[1]) as image:
    if image.format != sys.argv[2] or image.width * image.height > Image.MAX_IMAGE_PIXELS:
        sys.exit(1)
    image.load()
"""


class InvalidDocument(Exception):
    pass


def storage_location(url, extension):
    if not isinstance(url, str):
        raise ValueError("Expected private print URL")
    address = urlsplit(url)
    account = os.environ["PRINT_R2_ACCOUNT_ID"]
    bucket = os.environ["PRINT_R2_BUCKET"]
    expected_path = rf"/{re.escape(bucket)}/print-jobs/[a-f0-9-]{{36}}\.{extension}"
    if (address.scheme != "https" or address.netloc != account + ".r2.cloudflarestorage.com"
            or not re.fullmatch(expected_path, address.path) or address.fragment or not address.query):
        raise ValueError("Invalid private print URL")
    return address.hostname, address.path + "?" + address.query


def download(location, path, expected_bytes):
    host, target = location
    connection = http.client.HTTPSConnection(host, timeout=12)
    end = time.monotonic() + 45
    try:
        connection.request("GET", target)
        response = connection.getresponse()
        if response.status != 200:
            raise OSError("Private document download failed")
        length = 0
        with path.open("wb") as output:
            while block := response.read(128 * 1024):
                length += len(block)
                if length > expected_bytes:
                    raise InvalidDocument()
                if time.monotonic() > end:
                    raise TimeoutError()
                output.write(block)
        if length != expected_bytes:
            raise InvalidDocument()
    finally:
        connection.close()


def upload(location, path):
    host, target = location
    size = path.stat().st_size
    connection = http.client.HTTPSConnection(host, timeout=20)
    try:
        with path.open("rb") as document:
            connection.request("PUT", target, document, {
                "Content-Type": "application/pdf", "Content-Length": str(size), "If-None-Match": "*",
            })
            if connection.getresponse().status not in (200, 201, 204):
                raise OSError("Private document upload failed")
    finally:
        connection.close()


def run_tool(workdir, timeout, *command):
    environment = {
        "HOME": str(workdir), "TMPDIR": str(workdir), "PATH": "/usr/bin:/bin",
        "LC_ALL": "C", "SAL_USE_VCLPLUGIN": "svp",
    }
    # Use bounded files for tool output. Never log parser output or a user's content.
    with (workdir / "tool-output").open("w+b") as output:
        process = subprocess.Popen(
            [sys.executable, str(Path(__file__).with_name("isolate.py")), *map(str, command)],
            env=environment, cwd=workdir, stdin=subprocess.DEVNULL, stdout=output,
            stderr=subprocess.DEVNULL, start_new_session=True,
        )
        try:
            code = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired as error:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
            raise InvalidDocument() from error
        if code:
            raise InvalidDocument()
        output.seek(0)
        return output.read(64 * 1024).decode("ascii", errors="replace")


def pdf_pages(workdir, path):
    with path.open("rb") as document:
        if document.read(5) != b"%PDF-":
            raise InvalidDocument()
    info = run_tool(workdir, 8, "/usr/bin/pdfinfo", path)
    pages = re.search(r"^Pages:\s+(\d+)\s*$", info, re.MULTILINE)
    if not pages or int(pages[1]) < 1 or re.search(r"^Encrypted:\s+yes", info, re.MULTILINE):
        raise InvalidDocument()
    return int(pages[1])


def prepare(body):
    extension = body.get("extension")
    size = body.get("size")
    if not isinstance(extension, str) or extension not in OFFICE | IMAGES.keys() | {"pdf"}:
        raise InvalidDocument()
    if type(size) is not int or not 1 <= size <= MAX_BYTES:
        raise InvalidDocument()
    source = storage_location(body.get("source"), extension)
    target = storage_location(body.get("upload"), "pdf") if extension in OFFICE else None
    with tempfile.TemporaryDirectory(prefix="print-") as directory:
        workdir = Path(directory)
        path = workdir / ("document." + extension)
        download(source, path, size)
        if extension == "pdf":
            return {"pages": pdf_pages(workdir, path), "size": size}
        if extension in IMAGES:
            run_tool(workdir, 12, "/usr/bin/python3", "-c", IMAGE_CHECK, path, IMAGES[extension])
            return {"pages": 1, "size": size}

        with path.open("rb") as document:
            signature = b"PK\x03\x04" if extension.endswith("x") else bytes.fromhex("d0cf11e0a1b11ae1")
            if document.read(len(signature)) != signature:
                raise InvalidDocument()
        profile = workdir / "office"
        (profile / "user").mkdir(parents=True)
        (profile / "user/registrymodifications.xcu").write_text(PROFILE)
        run_tool(workdir, 70, "/usr/bin/libreoffice", "-env:UserInstallation=" + profile.as_uri(),
                 "--headless", "--norestore", "--convert-to", "pdf", "--outdir", workdir, path)
        pdf = workdir / "document.pdf"
        if not pdf.is_file() or not 5 <= pdf.stat().st_size <= MAX_BYTES:
            raise InvalidDocument()
        result = {"pages": pdf_pages(workdir, pdf), "size": pdf.stat().st_size}
        upload(target, pdf)
        return result


def password_operation(body):
    import bcrypt

    password = body.get("password")
    if not isinstance(password, str):
        raise ValueError()
    raw = password.encode()[:72]
    if "hash" not in body:
        return {"hash": bcrypt.hashpw(raw, bcrypt.gensalt(rounds=10)).decode("ascii")}
    stored_hash = body["hash"]
    if not isinstance(stored_hash, str) or not re.fullmatch(r"\$2[aby]\$(?:0[4-9]|1[0-6])\$[./A-Za-z0-9]{53}", stored_hash):
        return {"valid": False}
    return {"valid": bcrypt.checkpw(raw, stored_hash.encode("ascii"))}


class Processor(BaseHTTPRequestHandler):
    def log_message(self, _format, *args):
        return

    def reply(self, status, body):
        payload = json.dumps(body).encode()
        self.reply_bytes(status, payload, 'application/json')

    def reply_bytes(self, status, payload, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        endpoints = ("/password",) if SERVICE_MODE == "password" else ("/prepare", "/poster")
        if self.path not in endpoints:
            return self.reply(404, {})
        provided = self.headers.get("Authorization", "").encode()
        if not hmac.compare_digest(provided, b"Bearer " + SECRET):
            return self.reply(401, {})
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 1 <= length <= 12_000:
                raise ValueError()
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError()
            if self.path == "/poster":
                from poster import render_poster
                return self.reply_bytes(200, render_poster(body.get('slug'), body.get('trialPrint') is True), 'image/png')
            result = password_operation(body) if SERVICE_MODE == "password" else prepare(body)
        except (ValueError, InvalidDocument):
            return self.reply(422, {})
        except (OSError, http.client.HTTPException):
            return self.reply(503, {})
        self.reply(200, result)


if __name__ == "__main__":
    SERVICE_MODE = os.environ.get("SERVICE_MODE", "print")
    if SERVICE_MODE not in ("print", "password"):
        sys.exit("Invalid service mode")
    if SERVICE_MODE == "password":
        SECRET = os.environ["PASSWORD_SERVICE_SECRET"].encode()
    else:
        SECRET = os.environ["PRINT_PROCESSOR_SECRET"].encode()
        account = os.environ["PRINT_R2_ACCOUNT_ID"]
        bucket = os.environ["PRINT_R2_BUCKET"]
        if not re.fullmatch(r"[a-f0-9]{32}", account) or not bucket:
            sys.exit("Private print processor configuration is incomplete")
    if len(SECRET) < 32:
        sys.exit("Service secret is not configured")
    # Prevent child tools running as the same non-root UID from reading server
    # process memory or environment through /proc.
    if ctypes.CDLL(None).prctl(4, 0, 0, 0, 0):  # PR_SET_DUMPABLE
        sys.exit("Could not isolate the print processor")
    HTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), Processor).serve_forever()
