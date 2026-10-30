# Salary Manager

Plan how each salary is split across Fixed Savings, Investment, Savings, Consumption and Buffer.
Each user logs in with a username and password and only sees their own plans, which are stored in PostgreSQL.

## Structure

```
public/            Frontend (HTML/CSS/JS), served by the Flask app
server/app.py      Flask API: auth + plans (CRUD), also serves public/
server/db.py       PostgreSQL connection helpers
server/mail.py     Outgoing email (Resend HTTP API); prints to the console when not configured
server/schema.sql  Tables: users, plans, plan_items, email_tokens (created/updated automatically on start)
```

## Setup (Windows)

1. Create a database (once):
   ```
   psql -U postgres -c "CREATE DATABASE salary_manager;"
   ```
2. Install dependencies:
   ```
   python -m venv .venv
   .venv\Scripts\python -m pip install -r server\requirements.txt
   ```
3. Copy `server\.env.example` to `server\.env` and set `DATABASE_URL` (your postgres password) and `SECRET_KEY`.
4. Run:
   ```
   .venv\Scripts\python server\app.py
   ```
5. Open http://127.0.0.1:5000

Without `RESEND_API_KEY` no email is sent: confirmation and password-reset emails, including their links,
are printed in the server console instead.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/register` | Create account with first/last name and email; sends a confirmation link (409 if the username or email is taken, case-insensitive) |
| GET | `/api/username-available?username=` | Live availability check |
| POST | `/api/login`, `/api/logout` | Log in with username or email / log out. 5 wrong passwords lock the account for 24 hours (423) |
| GET | `/api/me` | Current user |
| GET | `/api/profile` | Name, username, email (+ confirmed), account creation date and plan count |
| POST | `/api/update-name` | Change first/last name |
| POST | `/api/change-email` | Change email (requires the current password); sends a new confirmation link |
| POST | `/api/resend-verification` | Send the confirmation link again (once per minute) |
| POST | `/api/verify-email` | Confirm the email with the token from the link (`/?verify=…`) |
| POST | `/api/forgot-password` | Email a 30-minute reset link to a confirmed address; same answer whether or not the account exists |
| POST | `/api/reset-password` | Set a new password with the token from the link (`/?reset=…`); lifts a lockout and logs out every device |
| POST | `/api/change-username` | Change username (same rules as registration, requires the current password) |
| POST | `/api/change-password` | Change password (requires the current password) |
| GET / POST | `/api/plans` | List / create the user's plans |
| GET / PUT / DELETE | `/api/plans/<id>` | Read / update / delete one plan |
| POST | `/api/plans/samples` | Import the four example plans (14,800 – 29,800) |

## Deploy to Render

`render.yaml` is a Render Blueprint that creates a free PostgreSQL database and a Python web service
(gunicorn) wired together. In Render: **New → Blueprint**, pick this repository, click **Apply**.
`DATABASE_URL`, `SECRET_KEY` and `COOKIE_SECURE=1` are set automatically; tables are created on each start.
For email set `APP_URL`, `RESEND_API_KEY` and `MAIL_FROM` under the service's **Environment**.

Netlify only serves static files, so it cannot run the Flask server or PostgreSQL.
