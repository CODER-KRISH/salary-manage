"""Outgoing email via the Resend HTTP API (https://resend.com).

Without RESEND_API_KEY the message is printed to the server log instead, so password
reset and email verification can still be tested locally.
"""
import json
import os
import urllib.error
import urllib.request

RESEND_URL = "https://api.resend.com/emails"


def mail_enabled():
    return bool(os.environ.get("RESEND_API_KEY"))


def send_email(to, subject, text, html):
    key = os.environ.get("RESEND_API_KEY")
    if not key:
        print(f"[mail disabled - set RESEND_API_KEY] To: {to} | {subject}\n{text}", flush=True)
        return False

    payload = {
        "from": os.environ.get("MAIL_FROM", "Salary Manager <onboarding@resend.dev>"),
        "to": [to],
        "subject": subject,
        "text": text,
        "html": html,
    }
    req = urllib.request.Request(
        RESEND_URL,
        data=json.dumps(payload).encode(),
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "User-Agent": "salary-manager/1.0",  # the default Python UA is rejected by some APIs
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10):
            return True
    except urllib.error.HTTPError as err:
        print(f"[mail error] {err.code} sending to {to}: {err.read().decode(errors='replace')}", flush=True)
    except OSError as err:
        print(f"[mail error] sending to {to}: {err}", flush=True)
    return False
