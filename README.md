# WebApp Link

https://salary-manager-k9nu.onrender.com/

# Salary Manager

Plan how each salary is split across Fixed Savings, Investment, Savings, Consumption and Buffer.
Each user logs in with a username and password and only sees their own plans, which are stored in PostgreSQL.

## Structure

```
public/            Frontend (HTML/CSS/JS), served by the Flask app
server/app.py      Flask API: auth + plans (CRUD), also serves public/
server/db.py       PostgreSQL connection helpers
server/schema.sql  Tables: users, plans, plan_items (created automatically on start)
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

## API

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/register` | Create account with first/last name; returns the account's recovery code once (409 if the username is taken, case-insensitive) |
| GET | `/api/username-available?username=` | Live availability check |
| POST | `/api/login`, `/api/logout` | Session login / logout. 5 wrong passwords lock the account for 24 hours (423) |
| GET | `/api/me` | Current user |
| GET | `/api/profile` | Name, username, account creation date, plan count, whether a recovery code exists |
| POST | `/api/update-name` | Change first/last name |
| POST | `/api/recovery-code` | Show the recovery code again (requires the current password) |
| POST | `/api/recovery-code/new` | Replace the recovery code (requires the current password) |
| POST | `/api/find-account` | Forgot username: recovery code → first/last name and username (10 wrong codes per IP per hour). Passwords are hashed and can never be shown |
| POST | `/api/forgot-password` | Set a new password with username + recovery code; 5 wrong codes lock recovery for 24 hours |
| POST | `/api/change-username` | Change username (same rules as registration, requires the current password) |
| POST | `/api/change-password` | Change password (requires the current password) |
| GET / POST | `/api/plans` | List / create the user's plans |
| GET / PUT / DELETE | `/api/plans/<id>` | Read / update / delete one plan |
| POST | `/api/plans/samples` | Import the four example plans (14,800 – 29,800) |

## Deploy to Render

`render.yaml` is a Render Blueprint that creates a free PostgreSQL database and a Python web service
(gunicorn) wired together. In Render: **New → Blueprint**, pick this repository, click **Apply**.
`DATABASE_URL`, `SECRET_KEY` and `COOKIE_SECURE=1` are set automatically; tables are created on each start.
Recovery codes are stored encrypted with a key derived from `SECRET_KEY`: never change it in production,
or existing codes can no longer be shown (they still work for resetting the password).

Netlify only serves static files, so it cannot run the Flask server or PostgreSQL.
