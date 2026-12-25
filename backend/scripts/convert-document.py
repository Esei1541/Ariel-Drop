#!/usr/bin/env python3
"""Converts one office or Hangul document to PDF with LibreOffice.

Usage: convert-document.py <input> <output.pdf> <work dir>
The password, if any, comes on standard input, so that it never shows in a process list.
The work dir belongs to this run alone and holds the LibreOffice profile.

Exit codes: 0 converted, 3 a password is needed, 4 the password is wrong, 5 anything else.
"""

import os
import subprocess
import sys
import time
import uuid

import uno
import unohelper
from com.sun.star.beans import PropertyValue
from com.sun.star.connection import NoConnectException
from com.sun.star.task import XInteractionAbort, XInteractionHandler, XInteractionPassword

EXIT_PASSWORD_REQUIRED = 3
EXIT_PASSWORD_WRONG = 4
EXIT_FAILED = 5
START_TIMEOUT_SEC = 60

# Documents come from anywhere: no macros, and nothing they link to is loaded.
PROFILE_SETTINGS = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
</oor:items>
"""

EXPORT_FILTERS = (
    ("com.sun.star.sheet.SpreadsheetDocument", "calc_pdf_Export"),
    ("com.sun.star.presentation.PresentationDocument", "impress_pdf_Export"),
    ("com.sun.star.drawing.DrawingDocument", "draw_pdf_Export"),
    ("com.sun.star.text.GenericTextDocument", "writer_pdf_Export"),
)


def prop(name, value):
    return PropertyValue(Name=name, Value=value)


class PasswordHandler(unohelper.Base, XInteractionHandler):
    """Gives the password once and declines every other question."""

    def __init__(self, password):
        self.password = password
        self.asked = 0

    def handle(self, request):
        abort = None
        for continuation in request.getContinuations():
            answer = continuation.queryInterface(uno.getTypeByName("com.sun.star.task.XInteractionPassword"))
            if answer is not None:
                self.asked += 1
                if self.password is not None and self.asked == 1:
                    answer.setPassword(self.password)
                    answer.select()
                    return
            if continuation.queryInterface(uno.getTypeByName("com.sun.star.task.XInteractionAbort")) is not None:
                abort = continuation
        if abort is not None:
            abort.select()


def start_office(work_dir):
    profile = os.path.join(work_dir, "profile")
    os.makedirs(os.path.join(profile, "user"), exist_ok=True)
    with open(os.path.join(profile, "user", "registrymodifications.xcu"), "w", encoding="utf-8") as settings:
        settings.write(PROFILE_SETTINGS)
    pipe = "ariel" + uuid.uuid4().hex
    process = subprocess.Popen(
        [
            "soffice",
            "-env:UserInstallation=" + uno.systemPathToFileUrl(os.path.abspath(profile)),
            "--headless", "--invisible", "--norestore", "--nologo", "--nodefault", "--nolockcheck",
            f"--accept=pipe,name={pipe};urp;",
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    deadline = time.monotonic() + START_TIMEOUT_SEC
    while True:
        try:
            context = resolver.resolve(f"uno:pipe,name={pipe};urp;StarOffice.ComponentContext")
            return context.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", context)
        except NoConnectException:
            if process.poll() not in (None, 0) or time.monotonic() > deadline:
                raise RuntimeError("LibreOffice did not start")
            time.sleep(0.1)


def convert(source, target, work_dir, password):
    desktop = start_office(work_dir)
    handler = PasswordHandler(password)
    try:
        document = desktop.loadComponentFromURL(
            uno.systemPathToFileUrl(os.path.abspath(source)),
            "_blank",
            0,
            (
                prop("Hidden", True),
                prop("ReadOnly", True),
                prop("MacroExecutionMode", 0),
                prop("UpdateDocMode", 0),
                prop("InteractionHandler", handler),
            ),
        )
    except Exception:
        document = None
        if handler.asked == 0:
            raise
    if document is None:
        if handler.asked > 0:
            return EXIT_PASSWORD_REQUIRED if password is None else EXIT_PASSWORD_WRONG
        return EXIT_FAILED
    for service, export_filter in EXPORT_FILTERS:
        if document.supportsService(service):
            document.storeToURL(
                uno.systemPathToFileUrl(os.path.abspath(target)), (prop("FilterName", export_filter),)
            )
            return 0
    return EXIT_FAILED


def main():
    if len(sys.argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        # LibreOffice inherits this: when memory runs out, the conversion goes before the server.
        with open("/proc/self/oom_score_adj", "w", encoding="ascii") as score:
            score.write("900")
    except OSError:
        pass
    password = sys.stdin.read() or None
    try:
        return convert(sys.argv[1], sys.argv[2], sys.argv[3], password)
    except Exception as error:  # The exit code tells the server all it needs.
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        return EXIT_FAILED


if __name__ == "__main__":
    # The caller ends the process group, and LibreOffice with it.
    sys.stdout.flush()
    os._exit(main())
