"""Salary Manager API + static site server.

Run from the project root:  .venv/Scripts/python server/app.py
"""
import hashlib
import html
import os
import re
import secrets
import unicodedata
from functools import wraps
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory, session
from psycopg import errors
from werkzeug.security import check_password_hash, generate_password_hash

load_dotenv(Path(__file__).with_name(".env"))

from db import close_db, get_db, init_db  # noqa: E402  (needs env loaded first)
from mail import mail_enabled, send_email  # noqa: E402

PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"

CATEGORIES = {"fixed", "investment", "savings", "consumption", "buffer"}
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,30}$")
MAX_NAME = 50
MIN_PASSWORD = 8
MAX_ITEMS = 50
MAX_LOGIN_ATTEMPTS = 5
LOCKOUT_HOURS = 24
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MAX_EMAIL = 254
RESET_MINUTES = 30
VERIFY_HOURS = 48
RESEND_COOLDOWN_SECONDS = 60
GENERIC_RESET_MESSAGE = (
    "If that account has a confirmed email address, a reset link is on its way. "
    "Check your inbox and spam folder; the link is valid for 30 minutes."
)

# The salary splits that used to be hard-coded in script.js; users can import them.
SAMPLE_PLANS = {
    14800: [("Fixed Savings", "fixed", "HDFC Bank", 5000), ("Mutual Fund SIP", "investment", "HDFC Bank", 3000),
            ("Bus Pass (withdrawal)", "consumption", "Cash", 1000), ("PPF", "investment", "SBI Bank", 100),
            ("Emergency Savings", "savings", "SBI Bank", 1000), ("Consumption", "consumption", "Jio Payments Bank", 1500),
            ("Emergency Consumption Buffer", "buffer", "ICICI Bank", 3200)],
    20800: [("Fixed Savings", "fixed", "HDFC Bank", 10000), ("Mutual Fund SIP", "investment", "HDFC Bank", 5000),
            ("Bus Pass (withdrawal)", "consumption", "Cash", 1000), ("PPF", "investment", "SBI Bank", 500),
            ("Emergency Savings", "savings", "SBI Bank", 1000), ("Consumption", "consumption", "Jio Payments Bank", 1500),
            ("Emergency Consumption Buffer", "buffer", "ICICI Bank", 1800)],
    24800: [("Fixed Savings", "fixed", "HDFC Bank", 10000), ("Mutual Fund SIP", "investment", "HDFC Bank", 7000),
            ("Bus Pass (withdrawal)", "consumption", "Cash", 1000), ("PPF", "investment", "SBI Bank", 1000),
            ("Emergency Savings", "savings", "SBI Bank", 2000), ("Consumption", "consumption", "Jio Payments Bank", 1500),
            ("Emergency Consumption Buffer", "buffer", "ICICI Bank", 2300)],
    29800: [("Fixed Savings", "fixed", "HDFC Bank", 10000), ("Mutual Fund SIP", "investment", "HDFC Bank", 10000),
            ("Bus Pass (withdrawal)", "consumption", "Cash", 1000), ("PPF", "investment", "SBI Bank", 1000),
            ("Emergency Savings", "savings", "SBI Bank", 3000), ("Consumption", "consumption", "Jio Payments Bank", 2000),
            ("Emergency Consumption Buffer", "buffer", "ICICI Bank", 2800)],
}

app = Flask(__name__, static_folder=None)
secret = os.environ.get("SECRET_KEY")
if not secret:
    print("WARNING: SECRET_KEY not set in server/.env - using a random key; logins reset on every restart.")
    secret = secrets.token_hex(32)
app.config.update(
    SECRET_KEY=secret,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1",
    MAX_CONTENT_LENGTH=64 * 1024,
)
app.teardown_appcontext(close_db)


class ApiError(Exception):
    def __init__(self, message, status=400, **extra):
        super().__init__(message)
        self.message, self.status, self.extra = message, status, extra


@app.errorhandler(ApiError)
def handle_api_error(err):
    return jsonify(error=err.message, **err.extra), err.status


def start_session(user):
    session.clear()
    session["user_id"], session["username"] = user["id"], user["username"]
    session["session_version"] = user["session_version"]


def session_valid():
    """The login cookie is only valid while its session_version matches the user's.
    Changing the password bumps the version, which logs out every other device."""
    if "user_id" not in session:
        return False
    row = get_db().execute(
        "SELECT username, session_version FROM users WHERE id = %s", (session["user_id"],)
    ).fetchone()
    if row is None or row["session_version"] != session.get("session_version", 0):
        session.clear()
        return False
    session["username"] = row["username"]  # picks up a username changed on another device
    return True


def login_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if not session_valid():
            raise ApiError("Please log in first.", 401)
        return view(*args, **kwargs)
    return wrapper


def json_body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("Expected a JSON body.")
    return data


def username_taken(username, except_user_id=None):
    row = get_db().execute(
        "SELECT 1 FROM users WHERE lower(username) = lower(%s) AND id IS DISTINCT FROM %s",
        (username, except_user_id),
    ).fetchone()
    return row is not None


def taken_message(username):
    return f'The username "{username}" is already taken. Please choose another one.'


def validate_new_username(username, except_user_id=None):
    """Same rules for creating an account and for renaming one."""
    if not USERNAME_RE.match(username):
        raise ApiError("Username must be 3-30 characters: letters, numbers, dot, dash or underscore.")
    if username_taken(username, except_user_id):
        raise ApiError(taken_message(username), 409)


def is_valid_name(name):
    """Letters in any script (incl. combining marks, e.g. Devanagari vowel signs), plus
    spaces, apostrophes, dots and hyphens; must start with a letter."""
    if unicodedata.category(name[0])[0] != "L":
        return False
    return all(unicodedata.category(ch)[0] in "LM" or ch in " '.-" for ch in name)


def clean_name(value, label):
    name = " ".join(str(value or "").split())  # trim and collapse inner spaces
    if not name:
        raise ApiError(f"{label} is required.")
    if len(name) > MAX_NAME or not is_valid_name(name):
        raise ApiError(f"{label} may only contain letters, spaces, apostrophes, dots and hyphens (max {MAX_NAME}).")
    return name


def clean_email(value):
    email = str(value or "").strip()
    if not email:
        raise ApiError("Email is required.")
    if len(email) > MAX_EMAIL or not EMAIL_RE.match(email):
        raise ApiError("Please enter a valid email address.")
    return email


def email_taken(email, except_user_id=None):
    row = get_db().execute(
        "SELECT 1 FROM users WHERE lower(email) = lower(%s) AND id IS DISTINCT FROM %s", (email, except_user_id)
    ).fetchone()
    return row is not None


def email_taken_error():
    return ApiError("That email address is already used by another account.", 409)


def app_url():
    """Base URL for links in emails. Set APP_URL in production so links never depend on request headers."""
    return (os.environ.get("APP_URL") or request.host_url).rstrip("/")


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def recently_sent(user_id, purpose):
    row = get_db().execute(
        """SELECT 1 FROM email_tokens
            WHERE user_id = %s AND purpose = %s AND created_at > now() - %s * interval '1 second'""",
        (user_id, purpose, RESEND_COOLDOWN_SECONDS),
    ).fetchone()
    return row is not None


def create_token(user_id, purpose, email, minutes):
    """Issue a one-time token; any older unused token for the same purpose stops working."""
    token = secrets.token_urlsafe(32)
    db = get_db()
    with db.transaction():
        db.execute(
            "UPDATE email_tokens SET used_at = now() WHERE user_id = %s AND purpose = %s AND used_at IS NULL",
            (user_id, purpose),
        )
        db.execute(
            """INSERT INTO email_tokens (user_id, purpose, token_hash, email, expires_at)
               VALUES (%s, %s, %s, %s, now() + %s * interval '1 minute')""",
            (user_id, purpose, hash_token(token), email, minutes),
        )
    return token


def consume_token(token, purpose):
    """Mark a valid token as used and return its row, or None if it is unknown, used or expired."""
    return get_db().execute(
        """UPDATE email_tokens SET used_at = now()
            WHERE token_hash = %s AND purpose = %s AND used_at IS NULL AND expires_at > now()
            RETURNING user_id, email""",
        (hash_token(str(token or "")), purpose),
    ).fetchone()


def email_body(greeting, intro, button, link, outro):
    text = f"{greeting}\n\n{intro}\n\n{button}: {link}\n\n{outro}\n\n- Salary Manager"
    e = html.escape
    body = f"""<div style="font-family:Segoe UI,Arial,sans-serif;max-width:480px;margin:auto;color:#172033">
  <h2 style="color:#4263eb">Salary Manager</h2>
  <p>{e(greeting)}</p><p>{e(intro)}</p>
  <p><a href="{e(link)}" style="display:inline-block;padding:12px 20px;background:#4263eb;color:#fff;
     border-radius:10px;text-decoration:none;font-weight:600">{e(button)}</a></p>
  <p style="font-size:13px;color:#697389">Or copy this link: {e(link)}</p>
  <p style="font-size:13px;color:#697389">{e(outro)}</p>
</div>"""
    return text, body


def send_verification(user_id, first_name, email):
    token = create_token(user_id, "verify", email, VERIFY_HOURS * 60)
    link = f"{app_url()}/?verify={token}"
    text, body = email_body(
        f"Hi {first_name or 'there'},",
        "Please confirm this email address for your Salary Manager account. "
        "You need a confirmed email to reset your password if you ever forget it.",
        "Confirm email",
        link,
        f"The link is valid for {VERIFY_HOURS} hours. If you did not create this account, ignore this email.",
    )
    return send_email(email, "Confirm your email - Salary Manager", text, body)


def send_reset(user_id, first_name, email):
    token = create_token(user_id, "reset", email, RESET_MINUTES)
    link = f"{app_url()}/?reset={token}"
    text, body = email_body(
        f"Hi {first_name or 'there'},",
        "Someone (hopefully you) asked to reset the password of your Salary Manager account.",
        "Choose a new password",
        link,
        f"The link is valid for {RESET_MINUTES} minutes and works once. "
        "If you did not ask for this, ignore this email; your password stays the same.",
    )
    return send_email(email, "Reset your password - Salary Manager", text, body)


def validate_new_password(password):
    if len(password) < MIN_PASSWORD:
        raise ApiError(f"Password must be at least {MIN_PASSWORD} characters.")


def locked_error(locked_until):
    return ApiError(
        f"Too many failed login attempts. This account is locked for {LOCKOUT_HOURS} hours.",
        423,
        locked_until=locked_until.isoformat(),
    )


# ---------- Auth ----------

@app.get("/api/username-available")
def username_available():
    username = request.args.get("username", "").strip()
    if not USERNAME_RE.match(username):
        return jsonify(available=False, error="3-30 characters: letters, numbers, dot, dash or underscore.")
    if username_taken(username):
        return jsonify(available=False, error=taken_message(username))
    return jsonify(available=True)


@app.post("/api/register")
def register():
    data = json_body()
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))

    first_name = clean_name(data.get("first_name"), "First name")
    last_name = clean_name(data.get("last_name"), "Last name")
    email = clean_email(data.get("email"))
    validate_new_username(username)
    validate_new_password(password)
    if email_taken(email):
        raise email_taken_error()

    try:
        row = get_db().execute(
            """INSERT INTO users (username, password_hash, first_name, last_name, email)
               VALUES (%s, %s, %s, %s, %s)
               RETURNING id, username, session_version""",
            (username, generate_password_hash(password), first_name, last_name, email),
        ).fetchone()
    except errors.UniqueViolation:  # someone registered the same name or email in the meantime
        raise ApiError("That username or email was just taken. Please choose another one.", 409)

    start_session(row)
    send_verification(row["id"], first_name, email)
    return jsonify(username=row["username"]), 201


@app.post("/api/login")
def login():
    data = json_body()
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    db = get_db()
    row = db.execute(
        """SELECT id, username, password_hash, session_version, locked_until, locked_until > now() AS locked
             FROM users WHERE lower(username) = lower(%(login)s)
                           OR (position('@' in %(login)s) > 0 AND lower(email) = lower(%(login)s))""",
        {"login": username},
    ).fetchone()
    if row is None:
        raise ApiError("Invalid username or password.", 401)
    # A lock expires on its own once locked_until has passed.
    if row["locked"]:
        raise locked_error(row["locked_until"])

    if not check_password_hash(row["password_hash"], password):
        # Count the failure; the attempt that reaches the limit locks the account and resets the counter.
        result = db.execute(
            """UPDATE users SET
                 failed_attempts = CASE WHEN failed_attempts + 1 >= %(max)s THEN 0 ELSE failed_attempts + 1 END,
                 locked_until = CASE WHEN failed_attempts + 1 >= %(max)s
                                     THEN now() + %(hours)s * interval '1 hour' END
               WHERE id = %(id)s
               RETURNING failed_attempts, locked_until""",
            {"max": MAX_LOGIN_ATTEMPTS, "hours": LOCKOUT_HOURS, "id": row["id"]},
        ).fetchone()
        if result["locked_until"] is not None:
            raise locked_error(result["locked_until"])
        left = MAX_LOGIN_ATTEMPTS - result["failed_attempts"]
        raise ApiError(f"Invalid username or password. {left} attempt{'s' if left != 1 else ''} left.", 401)

    db.execute("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = %s", (row["id"],))
    start_session(row)
    return jsonify(username=row["username"])


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
def me():
    if not session_valid():
        return jsonify(username=None)
    return jsonify(username=session["username"])


@app.get("/api/profile")
@login_required
def profile():
    row = get_db().execute(
        """SELECT u.username, u.first_name, u.last_name, u.email, u.email_verified, u.created_at,
                  (SELECT COUNT(*) FROM plans p WHERE p.user_id = u.id) AS plan_count
             FROM users u WHERE u.id = %s""",
        (session["user_id"],),
    ).fetchone()
    row["created_at"] = row["created_at"].isoformat()
    row["mail_enabled"] = mail_enabled()
    return jsonify(row)


@app.post("/api/update-name")
@login_required
def update_name():
    data = json_body()
    first_name = clean_name(data.get("first_name"), "First name")
    last_name = clean_name(data.get("last_name"), "Last name")
    get_db().execute(
        "UPDATE users SET first_name = %s, last_name = %s WHERE id = %s", (first_name, last_name, session["user_id"])
    )
    return jsonify(first_name=first_name, last_name=last_name)


@app.post("/api/change-email")
@login_required
def change_email():
    data = json_body()
    email = clean_email(data.get("email"))
    password = str(data.get("current_password", ""))

    db = get_db()
    row = db.execute(
        "SELECT first_name, email, password_hash FROM users WHERE id = %s", (session["user_id"],)
    ).fetchone()
    if not check_password_hash(row["password_hash"], password):
        raise ApiError("Your current password is incorrect.", 403)
    if row["email"] and email.lower() == row["email"].lower():
        raise ApiError("That is already your email address.")
    if email_taken(email, session["user_id"]):
        raise email_taken_error()

    try:
        db.execute("UPDATE users SET email = %s, email_verified = false WHERE id = %s", (email, session["user_id"]))
    except errors.UniqueViolation:
        raise email_taken_error()
    send_verification(session["user_id"], row["first_name"], email)
    return jsonify(email=email)


@app.post("/api/resend-verification")
@login_required
def resend_verification():
    row = get_db().execute(
        "SELECT first_name, email, email_verified FROM users WHERE id = %s", (session["user_id"],)
    ).fetchone()
    if not row["email"]:
        raise ApiError("Add an email address first.")
    if row["email_verified"]:
        raise ApiError("Your email address is already confirmed.")
    if recently_sent(session["user_id"], "verify"):
        raise ApiError("A confirmation email was just sent. Please wait a minute before asking again.", 429)
    send_verification(session["user_id"], row["first_name"], row["email"])
    return jsonify(ok=True)


@app.post("/api/verify-email")
def verify_email():
    token = consume_token(json_body().get("token"), "verify")
    # The link only counts if it was sent to the address the account still uses.
    updated = token and get_db().execute(
        "UPDATE users SET email_verified = true WHERE id = %s AND lower(email) = lower(%s) RETURNING id",
        (token["user_id"], token["email"]),
    ).fetchone()
    if not updated:
        raise ApiError("This confirmation link is invalid or has expired. Send a new one from your profile.")
    return jsonify(ok=True)


@app.post("/api/forgot-password")
def forgot_password():
    login = str(json_body().get("login", "")).strip()
    if login:
        row = get_db().execute(
            """SELECT id, first_name, email, email_verified FROM users
                WHERE lower(username) = lower(%(login)s)
                   OR (position('@' in %(login)s) > 0 AND lower(email) = lower(%(login)s))""",
            {"login": login},
        ).fetchone()
        if row and row["email"] and row["email_verified"] and not recently_sent(row["id"], "reset"):
            send_reset(row["id"], row["first_name"], row["email"])
    # Same answer whether or not the account exists, so this cannot be used to find accounts.
    return jsonify(message=GENERIC_RESET_MESSAGE)


@app.post("/api/reset-password")
def reset_password():
    data = json_body()
    new = str(data.get("new_password", ""))
    validate_new_password(new)  # before using up the token, so a too-short password can be retried

    db = get_db()
    with db.transaction():
        token = consume_token(data.get("token"), "reset")
        if token is None:
            raise ApiError("This reset link is invalid, has expired or was already used. Ask for a new one.")
        # Also lifts a login lockout and logs out every device.
        db.execute(
            """UPDATE users SET password_hash = %s, failed_attempts = 0, locked_until = NULL,
                                session_version = session_version + 1
                WHERE id = %s""",
            (generate_password_hash(new), token["user_id"]),
        )
    session.clear()
    return jsonify(ok=True)


@app.post("/api/change-username")
@login_required
def change_username():
    data = json_body()
    username = str(data.get("username", "")).strip()
    password = str(data.get("current_password", ""))

    db = get_db()
    row = db.execute("SELECT username, password_hash FROM users WHERE id = %s", (session["user_id"],)).fetchone()
    if not check_password_hash(row["password_hash"], password):
        raise ApiError("Your current password is incorrect.", 403)
    if username == row["username"]:
        raise ApiError("That is already your username.")
    # Excluding this user allows changing only the capitalisation, e.g. "krish" -> "Krish".
    validate_new_username(username, except_user_id=session["user_id"])

    try:
        db.execute("UPDATE users SET username = %s WHERE id = %s", (username, session["user_id"]))
    except errors.UniqueViolation:  # someone took the name in the meantime
        raise ApiError(taken_message(username), 409)
    session["username"] = username
    return jsonify(username=username)


@app.post("/api/change-password")
@login_required
def change_password():
    data = json_body()
    current = str(data.get("current_password", ""))
    new = str(data.get("new_password", ""))

    db = get_db()
    row = db.execute("SELECT password_hash FROM users WHERE id = %s", (session["user_id"],)).fetchone()
    if row is None:
        session.clear()
        raise ApiError("Please log in first.", 401)
    if not check_password_hash(row["password_hash"], current):
        raise ApiError("Your current password is incorrect.", 403)
    validate_new_password(new)
    if new == current:
        raise ApiError("The new password must be different from the current one.")

    # Bumping session_version invalidates the login cookie on every other device;
    # this device gets the new version so it stays logged in.
    row = db.execute(
        """UPDATE users SET password_hash = %s, failed_attempts = 0, locked_until = NULL,
                            session_version = session_version + 1
            WHERE id = %s RETURNING session_version""",
        (generate_password_hash(new), session["user_id"]),
    ).fetchone()
    session["session_version"] = row["session_version"]
    return jsonify(ok=True)


# ---------- Plans (always scoped to the logged-in user) ----------

def validate_plan(data):
    try:
        salary = int(data.get("salary"))
    except (TypeError, ValueError):
        raise ApiError("Salary must be a whole number.")
    if not 0 < salary <= 100_000_000:
        raise ApiError("Salary must be greater than 0.")

    name = str(data.get("name") or "").strip()[:100]
    items = data.get("items")
    if not isinstance(items, list) or not items:
        raise ApiError("Add at least one line to the split.")
    if len(items) > MAX_ITEMS:
        raise ApiError(f"A plan can have at most {MAX_ITEMS} lines.")

    clean = []
    for i, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            raise ApiError(f"Line {i} is invalid.")
        purpose = str(item.get("purpose", "")).strip()
        category = str(item.get("category", "")).strip()
        bank = str(item.get("bank", "")).strip()
        try:
            amount = int(item.get("amount"))
        except (TypeError, ValueError):
            raise ApiError(f"Line {i}: amount must be a whole number.")
        if not purpose or len(purpose) > 100:
            raise ApiError(f"Line {i}: purpose is required (max 100 characters).")
        if category not in CATEGORIES:
            raise ApiError(f"Line {i}: choose a valid category.")
        if len(bank) > 100:
            raise ApiError(f"Line {i}: bank name is too long.")
        if amount < 0:
            raise ApiError(f"Line {i}: amount cannot be negative.")
        clean.append((purpose, category, bank, amount))
    return salary, name, clean


def fetch_plan(plan_id, user_id):
    db = get_db()
    plan = db.execute(
        "SELECT id, name, salary, updated_at FROM plans WHERE id = %s AND user_id = %s", (plan_id, user_id)
    ).fetchone()
    if plan is None:
        raise ApiError("Plan not found.", 404)
    plan["items"] = db.execute(
        "SELECT purpose, category, bank, amount FROM plan_items WHERE plan_id = %s ORDER BY position", (plan_id,)
    ).fetchall()
    plan["updated_at"] = plan["updated_at"].isoformat()
    return plan


def write_items(db, plan_id, items):
    db.execute("DELETE FROM plan_items WHERE plan_id = %s", (plan_id,))
    with db.cursor() as cur:
        cur.executemany(
            "INSERT INTO plan_items (plan_id, position, purpose, category, bank, amount) VALUES (%s, %s, %s, %s, %s, %s)",
            [(plan_id, pos, *item) for pos, item in enumerate(items)],
        )


def duplicate_salary(salary):
    return ApiError(f"You already have a plan for ₹{salary:,}. Edit that one instead.", 409)


@app.get("/api/plans")
@login_required
def list_plans():
    rows = get_db().execute(
        """SELECT p.id, p.name, p.salary, COUNT(i.id) AS item_count, COALESCE(SUM(i.amount), 0) AS allocated
             FROM plans p LEFT JOIN plan_items i ON i.plan_id = p.id
            WHERE p.user_id = %s
            GROUP BY p.id ORDER BY p.salary""",
        (session["user_id"],),
    ).fetchall()
    return jsonify(plans=rows)


@app.get("/api/plans/<int:plan_id>")
@login_required
def get_plan(plan_id):
    return jsonify(fetch_plan(plan_id, session["user_id"]))


@app.post("/api/plans")
@login_required
def create_plan():
    salary, name, items = validate_plan(json_body())
    db = get_db()
    try:
        with db.transaction():
            plan_id = db.execute(
                "INSERT INTO plans (user_id, name, salary) VALUES (%s, %s, %s) RETURNING id",
                (session["user_id"], name, salary),
            ).fetchone()["id"]
            write_items(db, plan_id, items)
    except errors.UniqueViolation:
        raise duplicate_salary(salary)
    return jsonify(fetch_plan(plan_id, session["user_id"])), 201


@app.put("/api/plans/<int:plan_id>")
@login_required
def update_plan(plan_id):
    salary, name, items = validate_plan(json_body())
    db = get_db()
    try:
        with db.transaction():
            updated = db.execute(
                "UPDATE plans SET name = %s, salary = %s, updated_at = now() WHERE id = %s AND user_id = %s RETURNING id",
                (name, salary, plan_id, session["user_id"]),
            ).fetchone()
            if updated is None:
                raise ApiError("Plan not found.", 404)
            write_items(db, plan_id, items)
    except errors.UniqueViolation:
        raise duplicate_salary(salary)
    return jsonify(fetch_plan(plan_id, session["user_id"]))


@app.delete("/api/plans/<int:plan_id>")
@login_required
def delete_plan(plan_id):
    deleted = get_db().execute(
        "DELETE FROM plans WHERE id = %s AND user_id = %s RETURNING id", (plan_id, session["user_id"])
    ).fetchone()
    if deleted is None:
        raise ApiError("Plan not found.", 404)
    return jsonify(ok=True)


@app.post("/api/plans/samples")
@login_required
def import_samples():
    """Copy the example plans into the user's account, skipping salaries they already have."""
    db = get_db()
    added = 0
    with db.transaction():
        for salary, items in SAMPLE_PLANS.items():
            row = db.execute(
                """INSERT INTO plans (user_id, name, salary) VALUES (%s, %s, %s)
                   ON CONFLICT (user_id, salary) DO NOTHING RETURNING id""",
                (session["user_id"], "Example plan", salary),
            ).fetchone()
            if row:
                write_items(db, row["id"], items)
                added += 1
    return jsonify(added=added)


# ---------- Static site ----------

@app.get("/")
def index():
    return send_from_directory(PUBLIC_DIR, "index.html")


@app.get("/<path:filename>")
def static_files(filename):
    return send_from_directory(PUBLIC_DIR, filename)


@app.after_request
def security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


if __name__ == "__main__":
    init_db()
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 5000)), debug=os.environ.get("FLASK_DEBUG") == "1")
