"""Income Manager API + static site server.

Run from the project root:  .venv/Scripts/python server/app.py
"""
import base64
import hashlib
import hmac
import os
import re
import secrets
import unicodedata
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from functools import wraps
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory, session
from psycopg import errors
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

load_dotenv(Path(__file__).with_name(".env"))

from db import close_db, get_db, init_db  # noqa: E402  (needs env loaded first)

PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"

CATEGORIES = {"fixed", "investment", "savings", "consumption", "buffer"}
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,30}$")
MAX_NAME = 50
MIN_PASSWORD = 8
MAX_ITEMS = 50
MAX_LOGIN_ATTEMPTS = 5
LOCKOUT_HOURS = 24
# No 0/O, 1/I/L: easy to read back from paper. 16 characters = 80 random bits.
RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
RECOVERY_LENGTH = 16
FIND_ACCOUNT_LIMIT = 10  # wrong recovery codes per IP address per hour on "forgot username"
# Profile photo: data URL of a JPEG / PNG / WebP image, at most 40 KB once decoded.
AVATAR_RE = re.compile(r"^data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$")
MAX_AVATAR_BYTES = 40 * 1024

# Example plan users can import from the empty plan list: (salary, plan_date, items).
SAMPLE_PLANS = [
    (14800, date(2026, 1, 1),
     [("Fixed Savings", "fixed", "HDFC Bank", 5000), ("Mutual Fund SIP", "investment", "HDFC Bank", 3000),
      ("Bus Pass (withdrawal)", "consumption", "Cash", 1000), ("PPF", "investment", "SBI Bank", 100),
      ("Emergency Savings", "savings", "SBI Bank", 1000), ("Consumption", "consumption", "Kotak Mahindra Bank", 1500),
      ("Emergency Consumption Buffer", "buffer", "ICICI Bank", 3200)]),
]

app = Flask(__name__, static_folder=None)
# Render sits behind one proxy: take the client IP from the X-Forwarded-For entry it adds.
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1)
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

# Encrypts stored recovery codes. Derived from SECRET_KEY, so keep that key unchanged in production.
fernet = Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"recovery-code:" + secret.encode()).digest()))
LOOKUP_KEY = hashlib.sha256(b"recovery-lookup:" + secret.encode()).digest()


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
    return f'Username "{username}" is already taken.'


def validate_new_username(username, except_user_id=None):
    """Same rules for creating an account and for renaming one."""
    if not USERNAME_RE.match(username):
        raise ApiError("Username: 3-30 letters, numbers, dot, dash or _.")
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
        raise ApiError(f"{label}: use letters, spaces, ' . - only.")
    return name


def new_recovery_code():
    raw = "".join(secrets.choice(RECOVERY_ALPHABET) for _ in range(RECOVERY_LENGTH))
    return "-".join(raw[i:i + 4] for i in range(0, RECOVERY_LENGTH, 4))  # ABCD-EFGH-JKMN-PQRS


def normalize_code(code):
    """Accept the code with or without dashes/spaces and in any case."""
    return re.sub(r"[\s-]", "", str(code or "")).upper()


def recovery_lookup(code):
    """Deterministic, keyed fingerprint of a code: lets us find the account without storing the code."""
    return hmac.new(LOOKUP_KEY, normalize_code(code).encode(), hashlib.sha256).hexdigest()


def set_recovery_code(db, user_id):
    """Give the user a new recovery code; any previous code stops working."""
    code = new_recovery_code()
    db.execute(
        """UPDATE users SET recovery_hash = %s, recovery_enc = %s, recovery_lookup = %s,
                            recovery_failed = 0, recovery_locked_until = NULL
            WHERE id = %s""",
        (generate_password_hash(normalize_code(code)), fernet.encrypt(code.encode()).decode(),
         recovery_lookup(code), user_id),
    )
    return code


def backfill_recovery_lookups(db):
    """Codes created before recovery_lookup existed: compute it from the encrypted copy."""
    rows = db.execute(
        "SELECT id, recovery_enc FROM users WHERE recovery_enc IS NOT NULL AND recovery_lookup IS NULL"
    ).fetchall()
    for row in rows:
        try:
            code = fernet.decrypt(row["recovery_enc"].encode()).decode()
        except InvalidToken:
            continue
        db.execute("UPDATE users SET recovery_lookup = %s WHERE id = %s", (recovery_lookup(code), row["id"]))
    return len(rows)


def find_user_by_code(db, code):
    query = "SELECT first_name, last_name, username, recovery_hash FROM users WHERE recovery_lookup = %s"
    row = db.execute(query, (recovery_lookup(code),)).fetchone()
    if row is None and backfill_recovery_lookups(db):
        row = db.execute(query, (recovery_lookup(code),)).fetchone()
    if row is None or not check_password_hash(row["recovery_hash"], normalize_code(code)):
        return None
    return row


def check_recovery_code(db, user_id, code):
    """Raise unless `code` is the logged-in user's recovery code. Wrong codes count towards the
    same lockout as "forgot password" (MAX_LOGIN_ATTEMPTS, then LOCKOUT_HOURS).
    Errors use 403, not 401, so the app doesn't treat them as "logged out"."""
    row = db.execute(
        """SELECT recovery_hash, recovery_locked_until, recovery_locked_until > now() AS locked
             FROM users WHERE id = %s""",
        (user_id,),
    ).fetchone()
    if not row["recovery_hash"]:
        raise ApiError("You don't have a recovery code yet. Create one in your profile first.")
    if row["locked"]:
        raise ApiError(
            f"Recovery locked for {LOCKOUT_HOURS} hours.",
            423,
            locked_until=row["recovery_locked_until"].isoformat(),
        )
    if check_password_hash(row["recovery_hash"], normalize_code(code)):
        db.execute("UPDATE users SET recovery_failed = 0 WHERE id = %s", (user_id,))
        return
    result = db.execute(
        """UPDATE users SET
             recovery_failed = CASE WHEN recovery_failed + 1 >= %(max)s THEN 0 ELSE recovery_failed + 1 END,
             recovery_locked_until = CASE WHEN recovery_failed + 1 >= %(max)s
                                          THEN now() + %(hours)s * interval '1 hour' END
           WHERE id = %(id)s
           RETURNING recovery_failed, recovery_locked_until""",
        {"max": MAX_LOGIN_ATTEMPTS, "hours": LOCKOUT_HOURS, "id": user_id},
    ).fetchone()
    if result["recovery_locked_until"] is not None:
        raise ApiError(
            f"Recovery locked for {LOCKOUT_HOURS} hours.",
            423,
            locked_until=result["recovery_locked_until"].isoformat(),
        )
    left = MAX_LOGIN_ATTEMPTS - result["recovery_failed"]
    raise ApiError(f"Wrong recovery code ({left} of {MAX_LOGIN_ATTEMPTS} left).", 403)


def require_current_password(db, password):
    row = db.execute("SELECT * FROM users WHERE id = %s", (session["user_id"],)).fetchone()
    if not check_password_hash(row["password_hash"], str(password or "")):
        raise ApiError("Your current password is incorrect.", 403)
    return row


def validate_new_password(password):
    if len(password) < MIN_PASSWORD:
        raise ApiError(f"Password must be at least {MIN_PASSWORD} characters.")


def locked_error(locked_until):
    return ApiError(
        f"Account locked for {LOCKOUT_HOURS} hours.",
        423,
        locked_until=locked_until.isoformat(),
    )


# ---------- Auth ----------

@app.get("/api/username-available")
def username_available():
    username = request.args.get("username", "").strip()
    if not USERNAME_RE.match(username):
        return jsonify(available=False, error="3-30 letters, numbers, dot, dash or _.")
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
    validate_new_username(username)
    validate_new_password(password)

    db = get_db()
    try:
        with db.transaction():
            row = db.execute(
                """INSERT INTO users (username, password_hash, first_name, last_name) VALUES (%s, %s, %s, %s)
                   RETURNING id, username, session_version""",
                (username, generate_password_hash(password), first_name, last_name),
            ).fetchone()
            code = set_recovery_code(db, row["id"])
    except errors.UniqueViolation:  # someone registered the same name in the meantime
        raise ApiError(taken_message(username), 409)

    start_session(row)
    return jsonify(username=row["username"], recovery_code=code), 201


@app.post("/api/login")
def login():
    data = json_body()
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    db = get_db()
    row = db.execute(
        """SELECT id, username, password_hash, session_version, locked_until, locked_until > now() AS locked
             FROM users WHERE lower(username) = lower(%s)""",
        (username,),
    ).fetchone()
    if row is None:
        # Saying which part is wrong reveals nothing new: /api/username-available already does.
        raise ApiError("Username not found.", 401, field="username")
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
        raise ApiError(
            f"Invalid Password, {left} attempt{'s' if left != 1 else ''} left.",
            401,
            field="password",
            attempts_left=left,
        )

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
        """SELECT u.username, u.first_name, u.last_name, u.created_at, u.avatar,
                  u.recovery_hash IS NOT NULL AS has_recovery_code,
                  (SELECT COUNT(*) FROM plans p WHERE p.user_id = u.id) AS plan_count
             FROM users u WHERE u.id = %s""",
        (session["user_id"],),
    ).fetchone()
    row["created_at"] = row["created_at"].isoformat()
    return jsonify(row)


def is_image(kind, raw):
    """The decoded bytes really are the image type the data URL claims."""
    if kind == "jpeg":
        return raw.startswith(bytes.fromhex("ffd8ff"))
    if kind == "png":
        return raw.startswith(bytes.fromhex("89504e470d0a1a0a"))
    return raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"


@app.post("/api/avatar")
@login_required
def set_avatar():
    image = json_body().get("image")
    match = AVATAR_RE.match(image) if isinstance(image, str) else None
    if not match:
        raise ApiError("Please choose a JPEG, PNG or WebP image.")
    try:
        raw = base64.b64decode(match.group(2), validate=True)
    except ValueError:
        raise ApiError("That image could not be read.")
    if len(raw) > MAX_AVATAR_BYTES:
        raise ApiError("That image is too large. Try a smaller photo.")
    if not is_image(match.group(1), raw):
        raise ApiError("That file is not a valid image.")
    get_db().execute("UPDATE users SET avatar = %s WHERE id = %s", (image, session["user_id"]))
    return jsonify(avatar=image)


@app.delete("/api/avatar")
@login_required
def remove_avatar():
    get_db().execute("UPDATE users SET avatar = NULL WHERE id = %s", (session["user_id"],))
    return jsonify(avatar=None)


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


@app.post("/api/recovery-code")
@login_required
def show_recovery_code():
    """Show the current recovery code again (requires the password)."""
    row = require_current_password(get_db(), json_body().get("current_password"))
    if not row["recovery_enc"]:
        raise ApiError("No recovery code yet. Create one first.", 404)
    try:
        code = fernet.decrypt(row["recovery_enc"].encode()).decode()
    except InvalidToken:  # SECRET_KEY was changed since the code was created
        raise ApiError("Code can't be shown. Create a new one.", 409)
    return jsonify(recovery_code=code)


@app.post("/api/recovery-code/new")
@login_required
def regenerate_recovery_code():
    db = get_db()
    require_current_password(db, json_body().get("current_password"))
    return jsonify(recovery_code=set_recovery_code(db, session["user_id"]))


@app.post("/api/find-account")
def find_account():
    """Forgot username: the recovery code alone shows whose account it is.
    Passwords are stored one-way (hashed), so they can never be shown; the user sets a new one instead."""
    db = get_db()
    ip = request.remote_addr or "unknown"
    tries = db.execute(
        "SELECT COUNT(*) AS n FROM recovery_attempts WHERE ip = %s AND created_at > now() - interval '1 hour'", (ip,)
    ).fetchone()["n"]
    if tries >= FIND_ACCOUNT_LIMIT:
        raise ApiError("Too many wrong codes. Try again in an hour.", 429)

    row = find_user_by_code(db, json_body().get("recovery_code"))
    if row is None:
        db.execute("INSERT INTO recovery_attempts (ip) VALUES (%s)", (ip,))
        db.execute("DELETE FROM recovery_attempts WHERE created_at < now() - interval '1 day'")
        left = FIND_ACCOUNT_LIMIT - tries - 1
        raise ApiError(f"Invalid recovery code ({left} of {MAX_LOGIN_ATTEMPTS} left).", 401)
    return jsonify(first_name=row["first_name"], last_name=row["last_name"], username=row["username"])


@app.post("/api/forgot-password")
def forgot_password():
    """Set a new password with the username + recovery code. Wrong codes are limited like logins."""
    data = json_body()
    username = str(data.get("username", "")).strip()
    code = normalize_code(data.get("recovery_code"))
    new = str(data.get("new_password", ""))
    wrong = "Wrong username or recovery code."

    db = get_db()
    row = db.execute(
        """SELECT id, recovery_hash, recovery_locked_until, recovery_locked_until > now() AS locked
             FROM users WHERE lower(username) = lower(%s)""",
        (username,),
    ).fetchone()
    if row is None:
        raise ApiError(wrong, 401)
    if row["locked"]:
        raise ApiError(
            f"Recovery locked for {LOCKOUT_HOURS} hours.",
            423,
            locked_until=row["recovery_locked_until"].isoformat(),
        )
    validate_new_password(new)

    if not row["recovery_hash"] or not check_password_hash(row["recovery_hash"], code):
        result = db.execute(
            """UPDATE users SET
                 recovery_failed = CASE WHEN recovery_failed + 1 >= %(max)s THEN 0 ELSE recovery_failed + 1 END,
                 recovery_locked_until = CASE WHEN recovery_failed + 1 >= %(max)s
                                              THEN now() + %(hours)s * interval '1 hour' END
               WHERE id = %(id)s
               RETURNING recovery_failed, recovery_locked_until""",
            {"max": MAX_LOGIN_ATTEMPTS, "hours": LOCKOUT_HOURS, "id": row["id"]},
        ).fetchone()
        if result["recovery_locked_until"] is not None:
            raise ApiError(
                f"Recovery locked for {LOCKOUT_HOURS} hours.",
                423,
                locked_until=result["recovery_locked_until"].isoformat(),
            )
        left = MAX_LOGIN_ATTEMPTS - result["recovery_failed"]
        raise ApiError(f"Wrong username or code ({left} of {MAX_LOGIN_ATTEMPTS} left).", 401)

    # New password; lifts a login lockout and logs out every device. The recovery code stays valid.
    db.execute(
        """UPDATE users SET password_hash = %s, failed_attempts = 0, locked_until = NULL,
                            recovery_failed = 0, recovery_locked_until = NULL,
                            session_version = session_version + 1
            WHERE id = %s""",
        (generate_password_hash(new), row["id"]),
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


@app.post("/api/verify-recovery-code")
@login_required
def verify_recovery_code():
    """Step 1 of "Change password": the recovery code proves it's the owner."""
    check_recovery_code(get_db(), session["user_id"], json_body().get("recovery_code"))
    return jsonify(ok=True)


@app.post("/api/change-password")
@login_required
def change_password():
    """Step 2 of "Change password". The recovery code is checked again here, so step 1
    cannot be skipped by calling this endpoint directly."""
    data = json_body()
    new = str(data.get("new_password", ""))

    db = get_db()
    row = db.execute("SELECT password_hash FROM users WHERE id = %s", (session["user_id"],)).fetchone()
    if row is None:
        session.clear()
        raise ApiError("Please log in first.", 401)
    check_recovery_code(db, session["user_id"], data.get("recovery_code"))
    validate_new_password(new)
    if check_password_hash(row["password_hash"], new):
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

    other = data.get("other_amount")
    if other in (None, ""):
        other = 0
    try:
        other = int(other)
    except (TypeError, ValueError):
        raise ApiError("Other amount must be a whole number.")
    if not 0 <= other <= 100_000_000:
        raise ApiError("Other amount cannot be negative.")

    # The date is read-only: a new plan gets "today" (the browser's date is accepted only if it is
    # within a day of the server's, to allow for time zones); an existing plan keeps its date.
    today = date.today()
    try:
        plan_date = date.fromisoformat(str(data.get("plan_date") or "").strip())
    except ValueError:
        plan_date = today
    if abs(plan_date - today) > timedelta(days=1):
        plan_date = today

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

    # The whole credit (salary + other amount) must be split exactly.
    gross = salary + other
    allocated = sum(item[3] for item in clean)
    if allocated < gross:
        raise ApiError(f"₹{gross - allocated:,} is still unallocated. The lines must add up to ₹{gross:,}.")
    if allocated > gross:
        raise ApiError(f"The lines are ₹{allocated - gross:,} over the total credit of ₹{gross:,}.")
    return {"salary": salary, "other_amount": other, "plan_date": plan_date, "name": name, "items": clean}


def fetch_plan(plan_id, user_id):
    db = get_db()
    plan = db.execute(
        "SELECT id, name, salary, other_amount, plan_date, updated_at FROM plans WHERE id = %s AND user_id = %s", (plan_id, user_id)
    ).fetchone()
    if plan is None:
        raise ApiError("Plan not found.", 404)
    plan["items"] = db.execute(
        "SELECT purpose, category, bank, amount FROM plan_items WHERE plan_id = %s ORDER BY position", (plan_id,)
    ).fetchall()
    plan["updated_at"] = plan["updated_at"].isoformat()
    plan["plan_date"] = plan["plan_date"].isoformat()
    return plan


def write_items(db, plan_id, items):
    db.execute("DELETE FROM plan_items WHERE plan_id = %s", (plan_id,))
    with db.cursor() as cur:
        cur.executemany(
            "INSERT INTO plan_items (plan_id, position, purpose, category, bank, amount) VALUES (%s, %s, %s, %s, %s, %s)",
            [(plan_id, pos, *item) for pos, item in enumerate(items)],
        )


def duplicate_salary(salary, plan_date):
    return ApiError(
        f"You already have a plan for ₹{salary:,} dated {plan_date:%d-%m-%Y}. Edit that one instead.", 409
    )


@app.get("/api/plans")
@login_required
def list_plans():
    rows = get_db().execute(
        """SELECT p.id, p.name, p.salary, p.other_amount, p.plan_date, COUNT(i.id) AS item_count, COALESCE(SUM(i.amount), 0) AS allocated
             FROM plans p LEFT JOIN plan_items i ON i.plan_id = p.id
            WHERE p.user_id = %s
            GROUP BY p.id ORDER BY p.salary + p.other_amount, p.plan_date DESC""",
        (session["user_id"],),
    ).fetchall()
    for row in rows:
        row["plan_date"] = row["plan_date"].isoformat()
    return jsonify(plans=rows)


@app.get("/api/plans/<int:plan_id>")
@login_required
def get_plan(plan_id):
    return jsonify(fetch_plan(plan_id, session["user_id"]))


@app.post("/api/plans")
@login_required
def create_plan():
    plan = validate_plan(json_body())
    db = get_db()
    try:
        with db.transaction():
            plan_id = db.execute(
                """INSERT INTO plans (user_id, name, salary, other_amount, plan_date)
                   VALUES (%s, %s, %s, %s, %s) RETURNING id""",
                (session["user_id"], plan["name"], plan["salary"], plan["other_amount"], plan["plan_date"]),
            ).fetchone()["id"]
            write_items(db, plan_id, plan["items"])
    except errors.UniqueViolation:
        raise duplicate_salary(plan["salary"], plan["plan_date"])
    return jsonify(fetch_plan(plan_id, session["user_id"])), 201


@app.put("/api/plans/<int:plan_id>")
@login_required
def update_plan(plan_id):
    plan = validate_plan(json_body())
    db = get_db()
    try:
        with db.transaction():
            # plan_date is not updated: it stays the date the plan was created.
            updated = db.execute(
                """UPDATE plans SET name = %s, salary = %s, other_amount = %s, updated_at = now()
                    WHERE id = %s AND user_id = %s RETURNING id, plan_date""",
                (plan["name"], plan["salary"], plan["other_amount"], plan_id, session["user_id"]),
            ).fetchone()
            if updated is None:
                raise ApiError("Plan not found.", 404)
            write_items(db, plan_id, plan["items"])
    except errors.UniqueViolation:
        existing_date = db.execute("SELECT plan_date FROM plans WHERE id = %s", (plan_id,)).fetchone()["plan_date"]
        raise duplicate_salary(plan["salary"], existing_date)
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


@app.post("/api/plans/delete")
@login_required
def delete_plans():
    """Delete several of the user's plans in one go; ids that are not theirs are ignored."""
    ids = json_body().get("ids")
    if (not isinstance(ids, list) or not ids or len(ids) > 1000
            or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids)):
        raise ApiError("Select at least one plan to delete.")
    deleted = get_db().execute(
        "DELETE FROM plans WHERE user_id = %s AND id = ANY(%s) RETURNING id", (session["user_id"], ids)
    ).fetchall()
    return jsonify(deleted=[row["id"] for row in deleted])


@app.post("/api/plans/samples")
@login_required
def import_samples():
    """Copy the example plan into the user's account, unless they already have that salary on that date."""
    db = get_db()
    added = 0
    with db.transaction():
        for salary, plan_date, items in SAMPLE_PLANS:
            row = db.execute(
                """INSERT INTO plans (user_id, name, salary, plan_date)
                   VALUES (%s, 'Example plan', %s, %s)
                   ON CONFLICT DO NOTHING RETURNING id""",
                (session["user_id"], salary, plan_date),
            ).fetchone()
            if row:
                write_items(db, row["id"], items)
                added += 1
    return jsonify(added=added)


# ---------- Bank accounts (always scoped to the logged-in user) ----------
# Every credit, debit, hold and release is entered by hand; nothing is generated from plans.
# Balances are computed from the entries, so they always match the recorded history:
#   on hold = HOLD + OP_HOLD - RELEASE,  credits = CR + TR_IN + OPENING,  debits = DR + TR_OUT,
#   available = credits - debits (everything in the account, the amount on hold included),
#   clear = available - on hold (what can be used right now).
# OPENING / OP_HOLD stand in for the deleted years (see carry_forward).
# A transfer between two of the user's accounts is a TR_OUT / TR_IN pair.

MAX_ACCOUNT_NAME = 60
MAX_ACCOUNTS = 50
PAISA = Decimal("0.01")
MAX_ENTRY_AMOUNT = Decimal("1000000000")  # amounts are rupees with up to 2 decimals (paise)
MAX_BULK_DELETE = 5000
ENTRY_KINDS = {"CR", "DR", "HOLD", "RELEASE"}
OPENING_KINDS = {"OPENING", "OP_HOLD"}  # written by carry_forward only; can't be edited or deleted
OPENING_LOCKED = "The opening balance is carried forward from earlier years and can't be changed or deleted."
YEARS_KEPT = 2  # this year and the previous one
INDIA = timezone(timedelta(hours=5, minutes=30))  # years start at midnight India time

BALANCES_SQL = """
    SELECT COALESCE(SUM(amount) FILTER (WHERE kind = 'CR'), 0)::numeric(14,2) AS credits,
           COALESCE(SUM(amount) FILTER (WHERE kind = 'DR'), 0)::numeric(14,2) AS debits,
           COALESCE(SUM(amount) FILTER (WHERE kind IN ('HOLD', 'OP_HOLD')), 0)::numeric(14,2) AS held,
           COALESCE(SUM(amount) FILTER (WHERE kind = 'RELEASE'), 0)::numeric(14,2) AS released,
           COALESCE(SUM(amount) FILTER (WHERE kind = 'TR_IN'), 0)::numeric(14,2) AS transfers_in,
           COALESCE(SUM(amount) FILTER (WHERE kind = 'TR_OUT'), 0)::numeric(14,2) AS transfers_out,
           COALESCE(SUM(amount) FILTER (WHERE kind = 'OPENING'), 0)::numeric(14,2) AS opening
      FROM bank_entries WHERE account_id = %s"""


def clean_amount(value):
    """A positive amount in rupees with at most 2 decimals (paise), as an exact Decimal.
    Accepts a JSON number (6700.89) or a numeric string ("6700.89")."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ApiError("Enter an amount, e.g. 6700.89.")
    try:
        amount = Decimal(str(value).strip())
    except InvalidOperation:
        raise ApiError("Enter an amount, e.g. 6700.89.") from None
    if not amount.is_finite():
        raise ApiError("Enter an amount, e.g. 6700.89.")
    if amount != amount.quantize(PAISA):
        raise ApiError("Amount can have at most 2 decimal places.")
    if amount <= 0:
        raise ApiError("Amount must be greater than 0.")
    if amount > MAX_ENTRY_AMOUNT:
        raise ApiError("Amount is too large.")
    return amount.quantize(PAISA)


def rupees(amount):
    """Decimal rupees for the error messages: ₹6,700.89."""
    return f"₹{amount:,.2f}"


def balances(db, account_id):
    row = db.execute(BALANCES_SQL, (account_id,)).fetchone()
    on_hold = row["held"] - row["released"]
    # Total credits / debits count every rupee in and out, transfers and the opening balance included.
    credits = row["credits"] + row["transfers_in"] + row["opening"]
    debits = row["debits"] + row["transfers_out"]
    return {
        "available": credits - debits,
        "on_hold": on_hold,
        "clear": credits - debits - on_hold,
        "credits": credits,
        "debits": debits,
        "transfers_in": row["transfers_in"],
        "transfers_out": row["transfers_out"],
    }


def money_json(values):
    """Exact Decimals -> JSON numbers (two decimals at most, so they convert exactly)."""
    return {k: float(v) if isinstance(v, Decimal) else v for k, v in values.items()}


def owned_account(db, account_id, lock=False):
    """The account, only if it belongs to the logged-in user. lock=True holds a row lock until
    the transaction ends, so two entries saved at the same moment can't both spend the same money."""
    row = db.execute(
        "SELECT id, name, created_at FROM bank_accounts WHERE id = %s AND user_id = %s"
        + (" FOR UPDATE" if lock else ""),
        (account_id, session["user_id"]),
    ).fetchone()
    if row is None:
        raise ApiError("Bank account not found.", 404)
    return row


def first_kept_moment(now=None):
    """Midnight (India time) on 1 January of the oldest year that is kept."""
    year = (now or datetime.now(INDIA)).astimezone(INDIA).year
    return datetime(year - YEARS_KEPT + 1, 1, 1, tzinfo=INDIA)


def carry_forward(db, user_id, now=None):
    """Delete the user's bank entries older than the kept years and replace them, per account, by an
    opening balance, so every balance stays the same. Runs whenever accounts are loaded; it only
    finds something to do on the first visit of a new year."""
    cutoff = first_kept_moment(now)
    old_accounts = """SELECT a.id FROM bank_accounts a WHERE a.user_id = %s AND EXISTS
                        (SELECT 1 FROM bank_entries e WHERE e.account_id = a.id AND e.created_at < %s)"""
    if db.execute(old_accounts + " LIMIT 1", (user_id, cutoff)).fetchone() is None:
        return
    with db.transaction():
        # All accounts at once (both halves of a transfer go together), locked in id order like
        # transfers. A second request waits here and then finds nothing left to carry.
        db.execute("SELECT id FROM bank_accounts WHERE user_id = %s ORDER BY id FOR UPDATE", (user_id,)).fetchall()
        for account in db.execute(old_accounts, (user_id, cutoff)).fetchall():
            deleted = db.execute(
                "DELETE FROM bank_entries WHERE account_id = %s AND created_at < %s RETURNING kind, amount",
                (account["id"], cutoff),
            ).fetchall()
            on_hold = sum(HOLD_CHANGE.get(e["kind"], 0) * e["amount"] for e in deleted)
            available = sum(AVAILABLE_CHANGE.get(e["kind"], 0) * e["amount"] for e in deleted)
            for kind, amount in (("OPENING", available), ("OP_HOLD", on_hold)):
                if amount:
                    db.execute(
                        "INSERT INTO bank_entries (account_id, kind, amount, created_at) VALUES (%s, %s, %s, %s)",
                        (account["id"], kind, amount, cutoff),
                    )


def account_json(db, row):
    return {"id": row["id"], "name": row["name"], "created_at": row["created_at"].isoformat(),
            **money_json(balances(db, row["id"]))}


def clean_account_name(value):
    name = " ".join(str(value or "").split())
    if not name:
        raise ApiError("Account name is required.")
    if len(name) > MAX_ACCOUNT_NAME:
        raise ApiError(f"Account name: at most {MAX_ACCOUNT_NAME} characters.")
    return name


@app.get("/api/accounts")
@login_required
def list_accounts():
    db = get_db()
    carry_forward(db, session["user_id"])
    rows = db.execute(
        "SELECT id, name, created_at FROM bank_accounts WHERE user_id = %s ORDER BY created_at, id",
        (session["user_id"],),
    ).fetchall()
    return jsonify(accounts=[account_json(db, row) for row in rows])


@app.post("/api/accounts")
@login_required
def create_account():
    name = clean_account_name(json_body().get("name"))
    db = get_db()
    count = db.execute(
        "SELECT COUNT(*) AS n FROM bank_accounts WHERE user_id = %s", (session["user_id"],)
    ).fetchone()["n"]
    if count >= MAX_ACCOUNTS:
        raise ApiError(f"You can have at most {MAX_ACCOUNTS} bank accounts.")
    try:
        row = db.execute(
            "INSERT INTO bank_accounts (user_id, name) VALUES (%s, %s) RETURNING id, name, created_at",
            (session["user_id"], name),
        ).fetchone()
    except errors.UniqueViolation:
        raise ApiError(f'You already have an account called "{name}".', 409)
    return jsonify(account_json(db, row)), 201


@app.put("/api/accounts/<int:account_id>")
@login_required
def rename_account(account_id):
    """Change the account's name; its entries and balances stay as they are."""
    name = clean_account_name(json_body().get("name"))
    db = get_db()
    try:
        row = db.execute(
            """UPDATE bank_accounts SET name = %s WHERE id = %s AND user_id = %s
               RETURNING id, name, created_at""",
            (name, account_id, session["user_id"]),
        ).fetchone()
    except errors.UniqueViolation:
        raise ApiError(f'You already have an account called "{name}".', 409) from None
    if row is None:
        raise ApiError("Bank account not found.", 404)
    return jsonify(account_json(db, row))


@app.get("/api/accounts/<int:account_id>")
@login_required
def get_account(account_id):
    db = get_db()
    carry_forward(db, session["user_id"])
    account = account_json(db, owned_account(db, account_id))
    entries = db.execute(
        """SELECT e.id, e.kind, e.amount, e.created_at, c.name AS counterpart
             FROM bank_entries e LEFT JOIN bank_accounts c ON c.id = e.counterpart_id
            WHERE e.account_id = %s ORDER BY e.created_at DESC, e.id DESC""",
        (account_id,),
    ).fetchall()
    for entry in entries:
        entry["created_at"] = entry["created_at"].isoformat()
        entry["amount"] = float(entry["amount"])
    account["entries"] = entries
    return jsonify(account)


@app.post("/api/accounts/<int:account_id>/entries")
@login_required
def add_entry(account_id):
    """Record one manual credit (CR), debit (DR), hold or release on the account."""
    data = json_body()
    kind = str(data.get("kind", "")).strip().upper()
    if kind not in ENTRY_KINDS:
        raise ApiError("Choose Credit, Debit, Hold or Release.")
    amount = clean_amount(data.get("amount"))

    db = get_db()
    with db.transaction():
        owned_account(db, account_id, lock=True)
        current = balances(db, account_id)
        # No overdraft: a debit or hold may not take the clear balance below zero.
        if kind == "DR" and amount > current["clear"]:
            raise ApiError(f"Debit is more than the clear balance ({rupees(current['clear'])}).")
        if kind == "HOLD" and amount > current["clear"]:
            raise ApiError(f"Hold is more than the clear balance ({rupees(current['clear'])}).")
        if kind == "RELEASE" and amount > current["on_hold"]:
            raise ApiError(f"Release is more than the amount on hold ({rupees(current['on_hold'])}).")
        db.execute("INSERT INTO bank_entries (account_id, kind, amount) VALUES (%s, %s, %s)",
                   (account_id, kind, amount))
    return get_account(account_id), 201


@app.post("/api/accounts/<int:account_id>/transfer")
@login_required
def transfer(account_id):
    """Move money from this account's clear balance to another of the user's accounts."""
    data = json_body()
    to_id = data.get("to_account_id")
    if isinstance(to_id, bool) or not isinstance(to_id, int):
        raise ApiError("Choose the account to transfer to.")
    if to_id == account_id:
        raise ApiError("Choose a different account to transfer to.")
    amount = clean_amount(data.get("amount"))

    db = get_db()
    with db.transaction():
        # Lock both accounts, always in id order, so two opposite transfers can't deadlock.
        for acc_id in sorted((account_id, to_id)):
            owned_account(db, acc_id, lock=True)
        clear = balances(db, account_id)["clear"]
        if amount > clear:
            raise ApiError(f"Transfer is more than the clear balance ({rupees(clear)}).")
        insert = """INSERT INTO bank_entries (account_id, kind, amount, counterpart_id, pair_id)
                    VALUES (%s, %s, %s, %s, %s) RETURNING id"""
        out_id = db.execute(insert, (account_id, "TR_OUT", amount, to_id, None)).fetchone()["id"]
        in_id = db.execute(insert, (to_id, "TR_IN", amount, account_id, out_id)).fetchone()["id"]
        db.execute("UPDATE bank_entries SET pair_id = %s WHERE id = %s", (in_id, out_id))
    return get_account(account_id), 201


# How each kind of entry changes the available balance and the amount on hold.
# (A hold or release leaves the available balance as it is; only the clear balance moves.)
AVAILABLE_CHANGE = {"CR": 1, "TR_IN": 1, "OPENING": 1, "DR": -1, "TR_OUT": -1}
HOLD_CHANGE = {"HOLD": 1, "OP_HOLD": 1, "RELEASE": -1}


def history_stays_valid(db, account_id, removed_ids=()):
    """True if, without `removed_ids`, the account's clear balance and amount on hold
    never go below zero at any point in its history (no overdraft, never)."""
    rows = db.execute(
        "SELECT id, kind, amount FROM bank_entries WHERE account_id = %s ORDER BY created_at, id", (account_id,)
    ).fetchall()
    available = on_hold = 0
    for row in rows:
        if row["id"] in removed_ids:
            continue
        available += AVAILABLE_CHANGE.get(row["kind"], 0) * row["amount"]
        on_hold += HOLD_CHANGE.get(row["kind"], 0) * row["amount"]
        if available - on_hold < 0 or on_hold < 0:
            return False
    return True


def remove_entries(account_id, entry_ids):
    """Delete these entries of one account, all or nothing; a transfer is deleted together with its
    other half. Balances are computed from the entries, so every balance follows.
    Ids that are not on this account are ignored; 404 if none are left."""
    db = get_db()
    owned_account(db, account_id)
    find = """SELECT e.id, e.kind, p.id AS pair_id, p.account_id AS pair_account
                FROM bank_entries e LEFT JOIN bank_entries p ON p.id = e.pair_id
               WHERE e.account_id = %s AND e.id = ANY(%s)"""
    with db.transaction():
        rows = db.execute(find, (account_id, entry_ids)).fetchall()
        affected = {account_id} | {row["pair_account"] for row in rows if row["pair_id"]}
        # Lock every account involved (id order, like transfers), then read the entries again:
        # some may have been deleted while waiting.
        names = {acc_id: owned_account(db, acc_id, lock=True)["name"] for acc_id in sorted(affected)}
        rows = db.execute(find, (account_id, entry_ids)).fetchall()
        if not rows:
            raise ApiError("Entry not found.", 404)
        if any(row["kind"] in OPENING_KINDS for row in rows):
            raise ApiError(OPENING_LOCKED, 409)
        ids = {row["id"] for row in rows} | {row["pair_id"] for row in rows if row["pair_id"]}
        for acc_id in sorted(affected):
            if not history_stays_valid(db, acc_id, ids):
                what = "this entry" if len(rows) == 1 else "these entries"
                raise ApiError(
                    f"Can't delete {what}: {names[acc_id]} would go below ₹0. "
                    "Delete the later entries that use this money first.",
                    409,
                )
        db.execute("DELETE FROM bank_entries WHERE id = ANY(%s)", (list(ids),))
    return jsonify(deleted=sorted(ids), accounts=sorted(affected))


@app.put("/api/accounts/<int:account_id>/entries/<int:entry_id>")
@login_required
def update_entry(account_id, entry_id):
    """Change the type and amount of a manual entry, or the amount of a transfer (both halves).
    The date stays. Refused if any balance would go below zero at any point in the history."""
    data = json_body()
    kind = str(data.get("kind", "")).strip().upper()
    amount = clean_amount(data.get("amount"))

    db = get_db()
    owned_account(db, account_id)
    with db.transaction():
        # An entry never moves to another account, so the accounts to lock are known up front.
        row = db.execute(
            """SELECT e.kind, e.pair_id, p.account_id AS pair_account
                 FROM bank_entries e LEFT JOIN bank_entries p ON p.id = e.pair_id
                WHERE e.account_id = %s AND e.id = %s""",
            (account_id, entry_id),
        ).fetchone()
        if row is None:
            raise ApiError("Entry not found.", 404)
        if row["kind"] in OPENING_KINDS:
            raise ApiError(OPENING_LOCKED, 409)
        if row["kind"] in ENTRY_KINDS:
            if kind not in ENTRY_KINDS:
                raise ApiError("Choose Credit, Debit, Hold or Release.")
        elif kind != row["kind"]:
            raise ApiError("The type of a transfer can't be changed.")
        affected = {account_id} | ({row["pair_account"]} if row["pair_id"] else set())
        names = {acc_id: owned_account(db, acc_id, lock=True)["name"] for acc_id in sorted(affected)}
        updated = db.execute("UPDATE bank_entries SET kind = %s, amount = %s WHERE id = %s",
                             (kind, amount, entry_id)).rowcount
        if not updated:  # deleted while waiting for the lock
            raise ApiError("Entry not found.", 404)
        if row["pair_id"]:
            db.execute("UPDATE bank_entries SET amount = %s WHERE id = %s", (amount, row["pair_id"]))
        # Checked after the change; raising rolls it back.
        for acc_id in sorted(affected):
            if not history_stays_valid(db, acc_id):
                raise ApiError(
                    f"Can't save this change: the clear balance or amount on hold of {names[acc_id]} "
                    "would go below ₹0 at some point in its history.",
                    409,
                )
    return get_account(account_id)


@app.delete("/api/accounts/<int:account_id>/entries/<int:entry_id>")
@login_required
def delete_entry(account_id, entry_id):
    """Delete one entry (a transfer: both halves)."""
    return remove_entries(account_id, [entry_id])


@app.post("/api/accounts/<int:account_id>/entries/delete")
@login_required
def delete_entries(account_id):
    """Delete the ticked entries of one account in one go."""
    ids = json_body().get("ids")
    if (not isinstance(ids, list) or not ids
            or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids)):
        raise ApiError("Select at least one entry to delete.")
    if len(ids) > MAX_BULK_DELETE:
        raise ApiError(f"Delete at most {MAX_BULK_DELETE} entries at a time.")
    return remove_entries(account_id, ids)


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
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=os.environ.get("FLASK_DEBUG") == "1")
