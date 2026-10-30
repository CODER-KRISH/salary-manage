"""Salary Manager API + static site server.

Run from the project root:  .venv/Scripts/python server/app.py
"""
import os
import re
import secrets
from functools import wraps
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory, session
from psycopg import errors
from werkzeug.security import check_password_hash, generate_password_hash

load_dotenv(Path(__file__).with_name(".env"))

from db import close_db, get_db, init_db  # noqa: E402  (needs env loaded first)

PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"

CATEGORIES = {"fixed", "investment", "savings", "consumption", "buffer"}
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,30}$")
MIN_PASSWORD = 8
MAX_ITEMS = 50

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
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message, self.status = message, status


@app.errorhandler(ApiError)
def handle_api_error(err):
    return jsonify(error=err.message), err.status


def login_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if "user_id" not in session:
            raise ApiError("Please log in first.", 401)
        return view(*args, **kwargs)
    return wrapper


def json_body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("Expected a JSON body.")
    return data


def username_taken(username):
    row = get_db().execute("SELECT 1 FROM users WHERE lower(username) = lower(%s)", (username,)).fetchone()
    return row is not None


def taken_message(username):
    return f'The username "{username}" is already taken. Please choose another one.'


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

    if not USERNAME_RE.match(username):
        raise ApiError("Username must be 3-30 characters: letters, numbers, dot, dash or underscore.")
    if len(password) < MIN_PASSWORD:
        raise ApiError(f"Password must be at least {MIN_PASSWORD} characters.")
    if username_taken(username):
        raise ApiError(taken_message(username), 409)

    try:
        row = get_db().execute(
            "INSERT INTO users (username, password_hash) VALUES (%s, %s) RETURNING id, username",
            (username, generate_password_hash(password)),
        ).fetchone()
    except errors.UniqueViolation:  # someone registered the same name in the meantime
        raise ApiError(taken_message(username), 409)

    session.clear()
    session["user_id"], session["username"] = row["id"], row["username"]
    return jsonify(username=row["username"]), 201


@app.post("/api/login")
def login():
    data = json_body()
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    row = get_db().execute(
        "SELECT id, username, password_hash FROM users WHERE lower(username) = lower(%s)", (username,)
    ).fetchone()
    if row is None or not check_password_hash(row["password_hash"], password):
        raise ApiError("Invalid username or password.", 401)

    session.clear()
    session["user_id"], session["username"] = row["id"], row["username"]
    return jsonify(username=row["username"])


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
def me():
    if "user_id" not in session:
        return jsonify(username=None)
    return jsonify(username=session["username"])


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
