# Income Manager

**Live app:** https://salary-manager-k9nu.onrender.com/

Plan how each salary is split across Fixed Savings, Investment, Savings, Consumption and Buffer.
Each user logs in with a username and password and only sees their own plans, which are stored in PostgreSQL.

## Features

- Accounts with username + password, a one-time recovery code, and lockout after repeated wrong attempts
- Create, edit and delete salary plans, with a per-category and per-bank breakdown
- Delete one plan with the bin icon on its card (shown on hover on desktop), or the bin icon at the top of an open plan
  (phones: **⋮** → **Edit** / **Delete**)
- Delete several plans at once: tick the checkbox next to **My plans** to select all, untick the ones to keep, click **Delete**
- Import an example plan (₹14,800, dated 01-01-2026) to get started
- Profile page: change name, username, password and recovery code
- Avatar menu (top right). Laptop: Profile, White / Dark Mode, Log Out.
  Phones: Profile, Create Plan, Add Account, White / Dark Mode, Log Out.
  Name, username, password and recovery code are changed on the Profile page
- Bank accounts: several accounts per user, each with its Available Balance (everything in the account), On-Hold Amount and
  Clear Balance (Available − On Hold: what can be used right now). Credits, debits, holds and releases are all entered by hand; nothing is created from plans.
  A debit or hold can't make the clear balance negative, and a release can't exceed the amount on hold.
  Amounts can have paise (up to 2 decimals, e.g. ₹6,700.89) and every bank amount is shown with 2 decimals
  With two or more accounts, **Add Entry** also offers **Transfer** between your own accounts
  Click any transaction to see its details, edit it (pencil icon: type and amount, for a transfer only the amount)
  or **Delete Entry**; editing or deleting a transfer changes both accounts
  **Filter** transactions by period (quick picks, or From / To on a calendar) and by type (Credit includes transfers in,
  Debit includes transfers out). While a filter is on, every transaction has a checkbox: tick some
  (or all, in the table header) and click **Delete** to remove them in one go.
  It is all or nothing: if any balance would go below ₹0 at some point, nothing is deleted
- Bank transactions are kept for this year and the previous one. On the first visit of a new year (India time)
  older ones are **deleted permanently** and each account gets a locked **Opening Balance** (and **Opening Hold**, if money
  was on hold) dated 1 January of the oldest kept year, so no balance changes. Example: in 2027, all of 2025 is
  replaced by its closing balance. Plans are never deleted. Back up the database before 31 December to keep the old year
  Phones: the header shows the Available Balance; its **⋮** menu has **Add Entry**, **Show Balances** (all three) and **Rename Bank**, so the transactions get the screen
  Laptops and tablets: **Add Entry** and **Rename** are buttons in the account's header
  Desktop: **Plans** / **Accounts** links in the header. Phones: the **Plans / Accounts** tabs at the top of the ☰ drawer
- Light and dark mode: follows your system setting by default; the sun/moon button switches it and remembers your choice
- Compact phone layout: plans shown as salary chips, plan date next to the plan name

## Project structure

```
public/              Frontend (HTML/CSS/JS), served by the Flask app
  index.html
  script.js
  style.css
server/
  app.py             Flask API: auth, plans (CRUD), bank accounts; also serves public/
  db.py              PostgreSQL connection helpers
  schema.sql         Tables: users, plans, plan_items, recovery_attempts, bank_accounts, bank_entries (created automatically on start)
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
   - Hold the grip (⠿) of a line and drag it up or down, then save: the breakdown keeps the new order.
     Works with a mouse and with a finger; with the grip focused, the ↑ / ↓ keys also move the line.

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
10. Click your avatar (top right). On a laptop the menu has **Profile**, **Dark / Light Mode** and **Log Out**;
    on a phone it has **Profile**, **Create Plan**, **Add Account**, **White / Dark Mode** and **Log Out**.
    The Profile page has **Edit Name**, **Recovery Code**, **Change Username** and **Change Password**
    (each opens its form with Save and Cancel). On phones Back, theme and Log Out are icon buttons in its corners.
11. **Forgot password:** log out, click **Forgot username or password?**, and use your recovery code to set a
    new password.

### Bank accounts
12. Click **Accounts** in the header (on a phone: ☰ → the **Accounts** tab at the top of the drawer;
    **Plans** switches back). The left column now lists your bank accounts instead of your plans, like **My Plans**.
    With no accounts you see an empty state; click **Add Your First Account** (or **+**) and give it a name.
13. Add a second account: both appear in the list on the left; click one to show it on the right.
    Its name, balances, **Add Entry** and the **Transactions** heading stay put; only the entries scroll.
    The search button at the top of the list filters accounts by name or balance. **Plans** in the header
    (phones: the **Plans** tab) returns to your plans. On phones **Add Entry** is in the **⋮** menu of the bank's header.
14. Click **Add Entry**, pick a type tile and enter an amount:
    **+ Credit (CR)** ₹10,000 → Available ₹10,000, Clear ₹10,000.
    **− Debit (DR)** ₹2,000 → Available ₹8,000, Clear ₹8,000.
    **Place Hold** ₹3,000 → Available ₹8,000, On hold ₹3,000, Clear ₹5,000.
    **Release Hold** ₹1,000 → Available ₹8,000, On hold ₹2,000, Clear ₹6,000.
    (Release Hold is greyed out while nothing is on hold.)
15. Try a debit or hold above the clear balance, a release above the amount on hold, or an amount of 0:
    each is refused with a message and nothing changes.
16. Switch to the other account: its balances are untouched. Log in as another user: they don't see these accounts.
17. **Transfer:** with only one account the **Transfer** tile is not shown. Add a second account, open
    **Add Entry** → **Transfer**, choose the **To Account** and an amount: the money moves from one
    account to the other. The history shows "Transfer out" on one and "Transfer in" on the other; click it to see the other account.
    A transfer above the clear balance is refused.
18. **Delete:** click a transaction: its details open. **Delete Entry** → **Yes, Delete** removes it and every
    balance (and each "Bal ₹…" line) is recalculated. Deleting a transfer from either account also removes the
    other half from the other account. A delete that would push a balance below ₹0 at any point (e.g. the credit
    that a later debit spent) is refused with a message: delete the later entry first.
19. **Decimals:** add a credit of `6700.89`: every tile, list card and "Bal ₹…" line shows ₹6,700.89, and
    whole amounts show as e.g. ₹8,000.00. Three decimals (`10.123`) are refused.
20. **Edit:** click a transaction, then the pencil in the top right corner. Change the type or amount and save with **✓**
    (**✕** closes without saving). The date stays and every balance is recalculated. For a transfer only the amount can
    change, and it changes in both accounts. An edit that would push a balance below ₹0 at any point is refused.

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
| GET / POST | `/api/accounts` | List the user's bank accounts with balances / add one: `{"name": "HDFC Salary"}` (starts at ₹0) |
| GET | `/api/accounts/<id>` | One account: balances (`available`, `on_hold`, `clear`, `credits`, `debits`) and its entries, newest first |
| PUT | `/api/accounts/<id>` | Rename the account: `{"name": "HDFC Salary"}`. Refused (409) if another of the user's accounts has that name |
| POST | `/api/accounts/<id>/transfer` | Move money to another of the user's accounts: `{"to_account_id": 2, "amount": 5000}`; refused above the clear balance. Stored as a `TR_OUT` / `TR_IN` entry pair |
| PUT | `/api/accounts/<id>/entries/<entry_id>` | Edit an entry: `{"kind": "CR", "amount": 500}`. A transfer keeps its kind and changes in both accounts. Refused (409) if any balance would go below ₹0 in the history |
| DELETE | `/api/accounts/<id>/entries/<entry_id>` | Delete an entry (a transfer together with its other half). Refused (409) if any balance would go below ₹0 in the history |
| POST | `/api/accounts/<id>/entries` | Manual entry `{"kind": "CR" \| "DR" \| "HOLD" \| "RELEASE", "amount": 6700.89}` (rupees, up to 2 decimals); refused if it would make the clear balance negative or release more than is on hold |

## Deploy to Render

`render.yaml` is a Render Blueprint that creates a free PostgreSQL database and a Python web service
(gunicorn) wired together. In Render: **New → Blueprint**, pick this repository, click **Apply**.
`DATABASE_URL`, `SECRET_KEY` and `COOKIE_SECURE=1` are set automatically; tables are created on each start.
Recovery codes are stored encrypted with a key derived from `SECRET_KEY`: never change it in production,
or existing codes can no longer be shown (they still work for resetting the password).

---

## Back up and restore the database on Render (every month)

The free Render database expires after 30 days. Every month, **before it expires**, back it up and restore
it into a new free database. You need PostgreSQL 18 installed on your computer (see "Install the tools").

### Part 1: Back up

**Step 1.** Go to the Render Dashboard → click **salary-manager-db** (or your database's name) → click
**Connect** → **External** tab, and copy the **External Database URL**.

**Step 2.** Open a PowerShell window in your project folder.

**Step 3.** Copy and paste this line:

```powershell
$env:Path += ";C:\Program Files\PostgreSQL\18\bin"
```

**Step 4.** Copy and paste this line, with the External Database URL from Step 1 between the quotes:

```powershell
$url = "PASTE_EXTERNAL_DATABASE_URL_HERE"
```

**Step 5.** Make the backup by copying and pasting this line:

```powershell
pg_dump -d $url -Fc --no-owner --no-acl -f backups\mybackup.dump
```

The backup is complete. Check that the file `backups\mybackup.dump` exists before you go on.
It contains salary data, so never commit it (`backups/` and `*.dump` are in `.gitignore`).

### Part 2: Restore into a new database

**Step 6.** Go to **salary-manager-db → Settings**, scroll down and click **Delete Database**.
Only do this after Step 5 succeeded: deleting cannot be undone.

**Step 7.** Create a new database:

1. In Render, click **+ New → Postgres**.
2. Fill in:
   - **Name:** `salary-manager-db`
   - **Database:** `salary_manager`
   - **User:** `salary_manager`
   - **Plan:** Free
   - **Region:** the same region as the `salary-manager` web service (usually **Oregon (US West)**).
     If they differ, the app cannot reach the database.
3. Click **Create Database** and wait until it shows **Available**.

**Step 8.** Stop the app: **salary-manager → Settings → Suspend Web Service**.

**Step 9.** In the PowerShell window, copy and paste this line:

```powershell
$env:Path += ";C:\Program Files\PostgreSQL\18\bin"
```

**Step 10.** Copy and paste this line, with the **new** database's External Database URL between the quotes:

```powershell
$url = "PASTE_NEW_DATABASE_EXTERNAL_URL_HERE"
```

**Step 11.** Copy and paste this line:

```powershell
pg_restore -d $url --clean --if-exists --no-owner --no-acl backups\mybackup.dump
```

A few "does not exist" messages are normal on a new, empty database.

**Step 12.** Point the app at the new database:

1. Go to **salary-manager → Environment**.
2. Find `DATABASE_URL`, click **Edit**, and paste the **Internal Database URL** of the new database
   (new database → **Connect** → **Internal** tab).
3. Click **Save Changes**.

Do **not** change `SECRET_KEY`: recovery codes are encrypted with it, and with a new key the restored
codes can no longer be shown.

**Step 13.** Start the app again: **salary-manager → Settings → Resume Web Service**. Open the site and log in
to check that your data is there.

| Problem | Fix |
| --- | --- |
| `pg_dump` / `pg_restore` is not recognized | Run Step 3 / Step 9 again (needed in every new PowerShell window) |
| Connection or SSL error in PowerShell | You copied the Internal URL; use the **External** Database URL |
| App log: `failed to resolve host 'dpg-...'` | `DATABASE_URL` still points to the old database (redo Step 12), or the database and web service are in different regions (recreate the database in the same region, then redo Steps 10–12) |
