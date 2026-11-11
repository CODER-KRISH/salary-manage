# Salary Manager

**Live app:** https://salary-manager-k9nu.onrender.com/

Plan how each salary is split across Fixed Savings, Investment, Savings, Consumption and Buffer.
Each user logs in with a username and password and only sees their own plans, which are stored in PostgreSQL.

## Features

- Accounts with username + password, a one-time recovery code, and lockout after repeated wrong attempts
- Create, edit and delete salary plans, with a per-category and per-bank breakdown
- Delete one plan with the bin icon on its card (shown on hover on desktop), or the bin icon at the top of an open plan
- Delete several plans at once: tick the checkbox next to **My plans** to select all, untick the ones to keep, click **Delete**
- Import an example plan (₹14,800, dated 01-01-2026) to get started
- Profile page: change name, username, password and recovery code
- Light and dark mode: follows your system setting by default; the sun/moon button switches it and remembers your choice
- Compact phone layout: plans shown as salary chips, plan date next to the plan name

## Project structure

```
public/              Frontend (HTML/CSS/JS), served by the Flask app
  index.html
  script.js
  style.css
server/
  app.py             Flask API: auth + plans (CRUD), also serves public/
  db.py              PostgreSQL connection helpers
  schema.sql         Tables: users, plans, plan_items, recovery_attempts (created automatically on start)
  requirements.txt   Python dependencies
  .env.example       Template for server/.env (your local settings)
render.yaml          Render deployment blueprint
```

---

## Run locally

### 1. What you need

| Tool | Version | Why |
| --- | --- | --- |
| [Python](https://www.python.org/downloads/) | **3.12** (recommended, same as production) | Runs the Flask server |
| [PostgreSQL](https://www.postgresql.org/download/) | 14 or newer | Stores users and plans |
| [Git](https://git-scm.com/downloads) | any | Downloads the code |
| A browser | Chrome, Edge, Firefox, Safari | Opens the app |

> **Python version:** use 3.12. Very new Python versions (for example 3.15) may not have a ready-made
> `psycopg` package yet, and the install will fail.

### 2. Install the tools

<details open>
<summary><b>Windows</b></summary>

1. **Python 3.12:** download the Windows installer from https://www.python.org/downloads/.
   On the first screen, tick **"Add python.exe to PATH"**, then click **Install Now**.
2. **PostgreSQL:** download the installer from https://www.postgresql.org/download/windows/.
   - Keep the default components (PostgreSQL Server, pgAdmin, Command Line Tools).
   - When asked, **choose a password for the `postgres` user and write it down**: you need it in step 5.
   - Keep the default port **5432**.
3. **Git:** install from https://git-scm.com/download/win with the default options.

Check the installs in a new PowerShell window:
```powershell
py -3.12 --version
git --version
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" --version
```
Replace `18` with the PostgreSQL version you installed. The PostgreSQL installer does not add `psql`
to PATH, which is why the full path is used in this guide.
</details>

<details>
<summary><b>macOS</b></summary>

With [Homebrew](https://brew.sh):
```bash
brew install python@3.12 postgresql@16 git
brew services start postgresql@16
```
Homebrew's PostgreSQL creates a superuser named after your macOS account with no password. In the
steps below use `psql postgres` instead of the Windows `psql.exe` command, and use
`postgresql://<your-mac-username>@localhost:5432/salary_manager` as the `DATABASE_URL`.
</details>

<details>
<summary><b>Linux (Ubuntu/Debian)</b></summary>

```bash
sudo apt update
sudo apt install python3.12 python3.12-venv postgresql git
sudo -u postgres psql -c "ALTER USER postgres WITH PASSWORD 'your_password';"
```
</details>

### 3. Get the code

```powershell
git clone https://github.com/CODER-KRISH/salary-manage.git
cd salary-manage
```

### 4. Create the database (once)

**Windows (PowerShell):**
```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -h localhost -c "CREATE DATABASE salary_manager;"
```
**macOS / Linux:**
```bash
psql postgres -c "CREATE DATABASE salary_manager;"            # macOS (Homebrew)
sudo -u postgres psql -c "CREATE DATABASE salary_manager;"   # Linux
```
Enter the `postgres` password when asked. You do not need to create tables: the app runs
`server/schema.sql` every time it starts.

### 5. Install the Python packages

**Windows:**
```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install --upgrade pip
.venv\Scripts\python -m pip install -r server\requirements.txt
```
**macOS / Linux:**
```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r server/requirements.txt
```

### 6. Create `server/.env`

Copy the template:
```powershell
Copy-Item server\.env.example server\.env      # Windows
cp server/.env.example server/.env             # macOS / Linux
```
Generate a secret key and copy the printed value:
```powershell
.venv\Scripts\python -c "import secrets; print(secrets.token_hex(32))"
```
Open `server/.env` in any text editor and fill it in:
```ini
DATABASE_URL=postgresql://postgres:YOUR_POSTGRES_PASSWORD@localhost:5432/salary_manager
SECRET_KEY=paste-the-generated-value-here
COOKIE_SECURE=0
PORT=5000
```

| Setting | Meaning |
| --- | --- |
| `DATABASE_URL` | `postgresql://USER:PASSWORD@HOST:PORT/DATABASE`. URL-encode special characters in the password (`@` → `%40`, `#` → `%23`, `:` → `%3A`) |
| `SECRET_KEY` | Signs login cookies and encrypts recovery codes. If you leave it empty, a random key is used and you are logged out on every restart |
| `COOKIE_SECURE` | Keep `0` locally (plain http). `1` only when served over HTTPS |
| `PORT` | Port the app listens on |
| `FLASK_DEBUG` | Optional. `1` = auto-reload on code changes + detailed errors. Never use in production |

`server/.env` is in `.gitignore`: never commit it.

### 7. Start the app

```powershell
.venv\Scripts\python server\app.py        # Windows
.venv/bin/python server/app.py            # macOS / Linux
```
When you see `Running on http://127.0.0.1:5000`, open **http://127.0.0.1:5000** in your browser.
Stop the server with **Ctrl + C**.

For auto-reload while you edit code (Windows PowerShell):
```powershell
$env:FLASK_DEBUG = "1"; .venv\Scripts\python server\app.py
```

**Next time** you only need step 7, run from the project folder.

---

## Test the app locally

There is no automated test suite yet. After starting the app, go through this checklist in the browser.

### Accounts
1. **Register** with a first name, last name, username and password (at least 8 characters).
   - While you type the username, it shows whether it is available.
   - After registering, a **recovery code** is shown once. Save it.
2. **Log out**, then **log in** again with the same username and password.
3. Enter a wrong password: you see an error. (5 wrong attempts lock the account for 24 hours, so stop before that.)

### Plans
4. With no plans yet, click **Import example plan**: a ₹14,800 plan dated 01-01-2026 appears in the sidebar.
   Click the button again: nothing new is added.
5. Click **+ New**, enter a salary and some rows (purpose, category, bank, amount) and save.
   - The green dot on the card means the amounts add up to the full salary; orange means they don't.
6. Open a plan and check the category bar, the category/bank totals and the breakdown table
   (on a phone the breakdown shows two lines per item, with no sideways scrolling).
7. Click **Edit**, change an amount, save: the plan and the sidebar update.

### Deleting plans
8. **Bin icon:** hover a plan card (desktop) and click the bin → confirm → the plan is removed.
   On a phone (or browser dev tools in mobile mode, width ≤ 600px) plans are shown as salary chips:
   open a plan and tap the bin icon next to its name instead.
9. **Bulk delete:** tick the checkbox next to **My plans**.
    - Every card gets a ticked checkbox and **+ New** becomes **Delete (N)**.
    - Untick one card: the count goes down and the header checkbox shows "–".
    - Click **Delete (N)** → confirm → only the ticked plans are removed.
    - Untick the header checkbox (or press **Esc**) instead: everything returns to normal.

### Profile
10. Click your name (top right) to open the profile: change your first/last name, show the recovery code
    (asks for your password), change username and change password.
11. **Forgot password:** log out, click **Forgot username or password?**, and use your recovery code to set a
    new password.

### Optional: test the API directly
With the app running, in PowerShell:
```powershell
curl.exe -s http://127.0.0.1:5000/api/me
```
Returns `{"username":null}` when not logged in, which shows the API and database connection are working.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `DATABASE_URL is not set` | `server/.env` is missing. It must be inside the `server` folder, not the project root |
| `password authentication failed for user "postgres"` | Wrong password in `DATABASE_URL`, or special characters not URL-encoded. See "Forgot the PostgreSQL password" below |
| `database "salary_manager" does not exist` | Run step 4 |
| `connection refused` / `could not connect to server` on port 5432 | PostgreSQL is not running. Windows (admin PowerShell): `Start-Service postgresql-x64-18`. macOS: `brew services start postgresql@16`. Linux: `sudo systemctl start postgresql` |
| `psql` is not recognized (Windows) | Use the full path `C:\Program Files\PostgreSQL\<version>\bin\psql.exe` as shown above |
| `pip install` fails on `psycopg-binary`, or `no pq wrapper available` | The virtual environment uses an unsupported Python version. Delete `.venv` and redo step 5 with Python 3.12 |
| Port 5000 already in use | Change `PORT` in `server/.env`, for example `PORT=5050`, and open that port instead |
| Logged out after every restart | `SECRET_KEY` is empty in `server/.env` |
| Page looks unchanged after an update | Hard refresh with **Ctrl + F5** (Cmd + Shift + R on macOS) |

### Forgot the PostgreSQL password (Windows)

Run these in **PowerShell as Administrator**, one line at a time (replace `18` with your version):

```powershell
Copy-Item "C:\Program Files\PostgreSQL\18\data\pg_hba.conf" "C:\Program Files\PostgreSQL\18\data\pg_hba.conf.bak"
(Get-Content "C:\Program Files\PostgreSQL\18\data\pg_hba.conf") -replace 'scram-sha-256','trust' | Set-Content "C:\Program Files\PostgreSQL\18\data\pg_hba.conf" -Encoding ascii
Restart-Service postgresql-x64-18
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -h localhost -c "ALTER USER postgres WITH PASSWORD 'NewPassword123';"
Copy-Item "C:\Program Files\PostgreSQL\18\data\pg_hba.conf.bak" "C:\Program Files\PostgreSQL\18\data\pg_hba.conf" -Force
Restart-Service postgresql-x64-18
```
This temporarily allows local logins without a password, sets the new password, and then restores
password protection. Afterwards, put the new password in `DATABASE_URL` in `server/.env`.

---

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
| POST | `/api/plans/delete` | Delete several plans at once: `{"ids": [1, 2, 3]}`; returns the ids that were deleted |
| POST | `/api/plans/samples` | Import the example plan (₹14,800, dated 01-01-2026) unless it already exists |

## Deploy to Render

`render.yaml` is a Render Blueprint that creates a free PostgreSQL database and a Python web service
(gunicorn) wired together. In Render: **New → Blueprint**, pick this repository, click **Apply**.
`DATABASE_URL`, `SECRET_KEY` and `COOKIE_SECURE=1` are set automatically; tables are created on each start.
Recovery codes are stored encrypted with a key derived from `SECRET_KEY`: never change it in production,
or existing codes can no longer be shown (they still work for resetting the password).

---

## Back up and restore the Render database

The free Render PostgreSQL database **expires 30 days after it was created**. After that it stops
working and, after a short grace period, Render deletes it with all users and plans. The expiry date is
shown on the database's page in the Render dashboard. Before that date: back the data up, create a new
free database, restore the backup into it, and point the app at it.

A workspace can only have **one free database at a time**, so the old one has to be deleted before the
new one can be created. Take the backup and check it (steps 1–4) **before** deleting anything.

The commands below are for Windows PowerShell with PostgreSQL 18 installed locally (see "Run locally",
step 2). Your local PostgreSQL version must be the **same as or newer than** the Render database's
version (shown on its **Info** page), or `pg_dump` refuses to run. On macOS / Linux, drop the
`& "$PG\...exe"` part and run `pg_dump`, `pg_restore` and `psql` directly.

```powershell
$PG = "C:\Program Files\PostgreSQL\18\bin"     # change 18 to your version
```

### 1. Copy the old database's External Database URL

Render dashboard → **salary-manager-db** → **Connect** (top right) → **External** tab → copy the
**External Database URL**. It looks like
`postgresql://salary_manager:PASSWORD@dpg-xxxx-a.oregon-postgres.render.com/salary_manager`.
Use the **External** URL from your own computer; the Internal one only works inside Render.

```powershell
$OLD = "postgresql://salary_manager:PASSWORD@dpg-xxxx-a.oregon-postgres.render.com/salary_manager"
```

### 2. Make the backup

```powershell
New-Item -ItemType Directory -Force backups | Out-Null
$FILE = "backups\salary_manager_$(Get-Date -Format yyyy-MM-dd).dump"
& "$PG\pg_dump.exe" $OLD --format=custom --no-owner --no-privileges --file $FILE
```
- `--format=custom`: one compressed file that `pg_restore` can read.
- `--no-owner --no-privileges`: the new database gets a different user name, so ownership and grants
  are left out and the restoring user owns everything.

`backups/` and `*.dump` are in `.gitignore`. The file contains password hashes and encrypted recovery
codes: keep it private and never commit or share it.

### 3. Check that the backup is complete

List what is inside it (you should see the tables `users`, `plans`, `plan_items`, `recovery_attempts`
and their `TABLE DATA` entries):
```powershell
& "$PG\pg_restore.exe" --list $FILE
```
Count the rows in the old database and write the numbers down; you compare them after the restore:
```powershell
& "$PG\psql.exe" $OLD -c "SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM plans) AS plans, (SELECT count(*) FROM plan_items) AS plan_items;"
```

### 4. Optional: test the restore locally

This proves the file works before the old database is gone:
```powershell
& "$PG\psql.exe" -U postgres -h localhost -c "CREATE DATABASE salary_restore_test;"
& "$PG\pg_restore.exe" -U postgres -h localhost -d salary_restore_test --no-owner --no-privileges $FILE
& "$PG\psql.exe" -U postgres -h localhost -d salary_restore_test -c "SELECT count(*) FROM plans;"
& "$PG\psql.exe" -U postgres -h localhost -c "DROP DATABASE salary_restore_test;"
```

### 5. Delete the old database and create the new one

1. Render dashboard → **salary-manager-db** → **Settings** → **Delete Database**.
   Only do this after steps 2–3 succeeded.
2. **New → PostgreSQL** and fill in the same values as `render.yaml`, so the Blueprint still matches:
   - **Name:** `salary-manager-db`
   - **Database:** `salary_manager`
   - **User:** `salary_manager`
   - **Region:** the same region as the web service (otherwise the app cannot use the Internal URL)
   - **Instance type:** Free
3. Wait until its status is **Available**, then copy both its **External Database URL** and its
   **Internal Database URL** (**Connect** button).

```powershell
$NEW = "postgresql://salary_manager:NEWPASSWORD@dpg-yyyy-a.oregon-postgres.render.com/salary_manager"
```

### 6. Restore the backup into the new database

```powershell
& "$PG\pg_restore.exe" --dbname $NEW --no-owner --no-privileges --clean --if-exists $FILE
```
`--clean --if-exists` drops any tables that already exist first (for example if the app already started
on the new database and created empty tables), so the restore does not fail on "already exists". On a
brand-new database you may see a few harmless "does not exist" notices.

Check the counts match step 3:
```powershell
& "$PG\psql.exe" $NEW -c "SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM plans) AS plans, (SELECT count(*) FROM plan_items) AS plan_items;"
```
The backup also restores the ID counters, so new plans and users continue numbering after the existing ones.

### 7. Point the app at the new database

Render dashboard → **salary-manager** (the web service) → **Environment** → edit **DATABASE_URL** →
paste the new database's **Internal Database URL** → **Save Changes**. Render redeploys the app.

- Do **not** change `SECRET_KEY`. Recovery codes are encrypted with it; with a new key the restored
  codes can no longer be shown.
- On start the app runs `schema.sql`, which only creates missing tables (`CREATE TABLE IF NOT EXISTS`),
  so the restored data is left as it is.

### 8. Check the live app

Open https://salary-manager-k9nu.onrender.com/, log in with an existing account and check that the plans
are there. Then add a reminder for the new expiry date (30 days from today) to repeat this.

### Restore into a local database instead

To work with production data locally, restore into the local database from "Run locally":
```powershell
& "$PG\pg_restore.exe" -U postgres -h localhost -d salary_manager --no-owner --no-privileges --clean --if-exists $FILE
```
This **replaces** the local `users`, `plans` and `plan_items` tables. The local `server/.env` must use
the same `SECRET_KEY` as Render for the restored recovery codes to be shown; logins and passwords work
either way.
