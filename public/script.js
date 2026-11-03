// Contribution categories and their display colours (see CSS variables).
const CATEGORIES = {
  fixed: { label: "Fixed Savings", color: "var(--fixed)" },
  investment: { label: "Investment", color: "var(--investment)" },
  savings: { label: "Savings", color: "var(--savings)" },
  consumption: { label: "Consumption", color: "var(--consumption)" },
  buffer: { label: "Buffer", color: "var(--buffer)" },
};

const $ = (id) => document.getElementById(id);
const formatINR = (value) => "₹" + Number(value).toLocaleString("en-IN");

let plans = [];          // summaries of the logged-in user's plans
let currentPlan = null;  // full plan currently shown
let editingId = null;    // id of plan being edited, null for a new plan
let selecting = false;          // header checkbox ticked: plan cards show checkboxes
const selectedIds = new Set(); // plans ticked for deletion

// ---------- Helpers ----------

// ---------- Theme (light / dark) ----------
// No saved choice = follow the system setting. The button switches to the opposite of what
// is shown now and remembers it in localStorage (the inline script in index.html applies it early).
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const SUN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
const MOON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>';

function currentTheme() {
  return document.documentElement.dataset.theme || (darkQuery.matches ? "dark" : "light");
}

function updateThemeButtons({ spin = false } = {}) {
  const dark = currentTheme() === "dark";
  document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
    button.innerHTML = dark ? SUN_SVG : MOON_SVG;
    button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    button.setAttribute("aria-label", button.title);
    if (spin && !reduceMotion.matches) {
      button.firstChild.animate(
        [
          { opacity: 0, transform: "rotate(-90deg) scale(0.6)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 400, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
      );
    }
  });
}

// Fade the whole page softly from the old colours to the new ones. Browsers with View
// Transitions cross-fade a snapshot; others get a short colour transition on every element.
let themeFadeTimer;
function fadeTheme(change) {
  if (reduceMotion.matches) return change();
  if (document.startViewTransition) return document.startViewTransition(change);
  const root = document.documentElement;
  root.classList.add("theme-fade");
  change();
  clearTimeout(themeFadeTimer);
  themeFadeTimer = setTimeout(() => root.classList.remove("theme-fade"), 450);
}

function setTheme(theme) {
  fadeTheme(() => {
    document.documentElement.dataset.theme = theme;
    updateThemeButtons({ spin: true });
  });
  try {
    localStorage.setItem("theme", theme);
  } catch {
    // Storage blocked (private mode): the choice lasts until the page is reloaded.
  }
}

document.querySelectorAll("[data-theme-toggle]").forEach((button) =>
  button.addEventListener("click", () => setTheme(currentTheme() === "dark" ? "light" : "dark"))
);
// System theme changed while following it: fade just like a button click.
darkQuery.addEventListener("change", () => {
  if (document.documentElement.dataset.theme) updateThemeButtons();
  else fadeTheme(() => updateThemeButtons({ spin: true }));
});
updateThemeButtons();

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      credentials: "same-origin",
    });
  } catch {
    throw new Error("Can't reach the server. Try again."); // offline or server down
  }
  const data = await response.json().catch(() => ({}));
  // 401 means "not logged in" (e.g. logged out on another device), except for the
  // login and forgot-password forms, where it means wrong credentials.
  if (response.status === 401 && !["/api/login", "/api/forgot-password", "/api/find-account"].includes(path)) {
    showAuth();
  }
  if (!response.ok) {
    const error = new Error(data.error || "Something went wrong. Try again.");
    error.data = data;
    throw error;
  }
  return data;
}

// Small DOM builder; text is always set via textContent so user data is never parsed as HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (key === "style") Object.assign(node.style, value);
    else if (key.startsWith("--")) node.style.setProperty(key, value);
    else node[key] = value;
  });
  children.forEach((child) => node.append(child));
  return node;
}

// Gross credit = salary + any other money credited with it (bonus, reimbursement, ...).
function grossOf(plan) {
  return plan.salary + (plan.other_amount || 0);
}

function todayISO() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function parseAmount(text) {
  const cleaned = String(text).replace(/[₹,\s]/g, "");
  return /^\d+$/.test(cleaned) ? Number(cleaned) : NaN;
}

function setError(form, text) {
  const box = form.querySelector(".form-error");
  box.textContent = text || "";
  box.hidden = !text;
}

let toastTimer;
function toast(text) {
  const box = $("toast");
  box.textContent = text;
  box.classList.remove("leaving");
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.classList.add("leaving"); // fade out, then hide
    toastTimer = setTimeout(() => (box.hidden = true), 250);
  }, 3500);
}

// Restart the entrance animation, e.g. when switching between plans.
function replayEnter(node) {
  node.classList.remove("enter");
  void node.offsetWidth;
  node.classList.add("enter");
}

function groupBy(items, key) {
  const totals = {};
  items.forEach((item) => {
    totals[item[key]] = (totals[item[key]] || 0) + item.amount;
  });
  return totals;
}

// ---------- Auth ----------

function showAuth() {
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  $("loading").hidden = true;
  $("app-view").hidden = true;
  $("auth-view").hidden = false;
}

// Switch between the login and register forms with the same soft cross-fade as the
// theme switch: View Transitions where supported, a plain fade-in otherwise.
function showAuthForm(name, { animate = true, focus = false } = {}) {
  const forms = [$("login-form"), $("register-form")];
  const from = forms.find((form) => !form.hidden);
  const to = $(name + "-form");

  const show = () => {
    forms.forEach((form) => (form.hidden = form !== to));
    if (focus) to.querySelector("input").focus({ preventScroll: true });
  };
  if (from === to || !animate || reduceMotion.matches || $("auth-view").hidden) {
    show();
    return;
  }

  setError(from, "");
  if (document.startViewTransition) {
    document.startViewTransition(show);
  } else {
    show();
    to.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  }
}

// "Create an account" / "Log in" links at the bottom of each form.
document.querySelectorAll("[data-switch-to]").forEach((button) =>
  button.addEventListener("click", () => showAuthForm(button.dataset.switchTo, { focus: true }))
);

// Show/hide toggle on every password field; Caps Lock warning while typing.
const EYE_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.17 4.19"/><path d="M6.61 6.61A17.4 17.4 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/></svg>';

function setPasswordVisible(button, input, visible) {
  input.type = visible ? "text" : "password";
  button.innerHTML = visible ? EYE_OFF_SVG : EYE_SVG;
  button.setAttribute("aria-pressed", visible);
  button.title = visible ? "Hide password" : "Show password";
  button.setAttribute("aria-label", button.title);
}

document.querySelectorAll(".password-field").forEach((field) => {
  const input = field.querySelector("input");
  const button = el("button", { type: "button", className: "password-toggle" });
  setPasswordVisible(button, input, false);
  button.addEventListener("click", () => {
    setPasswordVisible(button, input, input.type === "password");
    input.focus();
  });
  field.append(button);

  const caps = el("span", { className: "hint bad caps-hint", hidden: true }, "Caps Lock is on.");
  field.after(caps);
  const checkCaps = (event) => {
    if (event.getModifierState) caps.hidden = !event.getModifierState("CapsLock");
  };
  input.addEventListener("keydown", checkCaps);
  input.addEventListener("keyup", checkCaps);
  input.addEventListener("blur", () => (caps.hidden = true));
  // A reset form hides typed passwords again.
  input.form.addEventListener("reset", () => setPasswordVisible(button, input, false));
});

// Disable the submit button and show a spinner while the request runs.
async function withBusy(form, task) {
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  submit.classList.add("busy");
  try {
    return await task();
  } finally {
    submit.disabled = false;
    submit.classList.remove("busy");
  }
}

function shakeCard() {
  if (reduceMotion.matches) return;
  document.querySelector(".auth-card").animate(
    [0, -6, 6, -4, 4, 0].map((x) => ({ transform: `translateX(${x}px)` })),
    { duration: 360, easing: "ease-out" }
  );
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  form.querySelectorAll("[aria-invalid]").forEach((input) => input.removeAttribute("aria-invalid"));
  try {
    const user = await withBusy(form, () =>
      api("/api/login", {
        method: "POST",
        body: JSON.stringify({ username: form.username.value, password: form.password.value }),
      })
    );
    form.reset();
    startApp(user.username);
  } catch (err) {
    // Locked: show when it opens again, kept short enough for one line, e.g. "3 Nov, 10:20 pm".
    const lockedUntil = err.data && err.data.locked_until;
    const until =
      lockedUntil &&
      new Date(lockedUntil).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    setError(form, until ? `Account locked until ${until}.` : err.message);
    // Highlight the wrong field ("Username not found" / "Invalid password") and put the cursor there.
    const field = err.data && form[err.data.field];
    if (field) {
      field.setAttribute("aria-invalid", "true");
      if (field === form.password) field.value = "";
      field.focus();
    }
    shakeCard();
  }
});

// Typing again clears the red highlight on that field.
$("login-form").addEventListener("input", (event) => event.target.removeAttribute("aria-invalid"));

const USERNAME_RULES = "3–30 letters, numbers, dot, dash or _.";
let currentUsername = "";

function setHint(hint, text, state = "") {
  hint.className = "hint" + (state ? " " + state : "");
  hint.textContent = text;
}

// Live username availability check while typing (register form and profile rename).
function watchUsername(input, hint, { allowOwnName = false } = {}) {
  let timer;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const value = input.value.trim();
    setHint(hint, USERNAME_RULES);
    if (value.length < 3) return;
    if (allowOwnName && value === currentUsername) {
      setHint(hint, "This is already your username.", "bad");
      return;
    }
    if (allowOwnName && value.toLowerCase() === currentUsername.toLowerCase()) {
      setHint(hint, "Only the capitalisation changes.", "ok"); // the taken-check would match our own name
      return;
    }
    timer = setTimeout(async () => {
      try {
        const result = await api("/api/username-available?username=" + encodeURIComponent(value));
        if (input.value.trim() !== value) return; // user kept typing
        setHint(hint, result.available ? `“${value}” is available.` : result.error, result.available ? "ok" : "bad");
      } catch {
        /* ignore; the server re-checks on submit */
      }
    }, 350);
  });
}

const registerForm = $("register-form");
const usernameHint = $("username-hint");
watchUsername(registerForm.username, usernameHint);

// Rough password strength: length plus variety of character types. Only a guide;
// the server still enforces the real rule (at least 8 characters).
const STRENGTH_LABELS = ["At least 8 characters.", "Weak password.", "Fair password.", "Good password.", "Strong password."];

function passwordScore(password) {
  if (password.length < 8) return password ? 1 : 0;
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  let score = 1 + (variety >= 2) + (variety >= 3 || password.length >= 12);
  if (variety >= 3 && password.length >= 12) score = 4;
  return Math.min(score, 4);
}

function updatePasswordHints() {
  const { password, confirm } = registerForm;
  const score = passwordScore(password.value);
  $("strength-meter").dataset.score = score;
  const short = password.value && password.value.length < 8;
  setHint($("strength-hint"), short ? "Too short (min. 8)." : STRENGTH_LABELS[score],
    short || score === 1 ? "bad" : score >= 3 ? "ok" : "");

  const confirmHint = $("confirm-hint");
  confirmHint.hidden = !confirm.value;
  if (confirm.value) {
    const match = confirm.value === password.value;
    setHint(confirmHint, match ? "Passwords match." : "Doesn't match yet.", match ? "ok" : "bad");
  }
}

registerForm.password.addEventListener("input", updatePasswordHints);
registerForm.confirm.addEventListener("input", updatePasswordHints);
registerForm.addEventListener("reset", () => setTimeout(updatePasswordHints));

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  if (form.password.value !== form.confirm.value) {
    setError(form, "Passwords do not match.");
    shakeCard();
    form.confirm.focus();
    return;
  }
  try {
    const user = await withBusy(form, () =>
      api("/api/register", {
        method: "POST",
        body: JSON.stringify({
          first_name: form.first_name.value,
          last_name: form.last_name.value,
          username: form.username.value,
          password: form.password.value,
        }),
      })
    );
    form.reset();
    setHint(usernameHint, USERNAME_RULES);
    await startApp(user.username);
    showNewRecoveryCode(user.recovery_code, user.username);
  } catch (err) {
    setError(form, err.message);
    shakeCard();
  }
});

$("logout-btn").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  setWindowFlag(false);
  plans = [];
  currentPlan = null;
  showAuthForm("login");
  showAuth();
});

// ---------- Log out when the window is closed ----------
// sessionStorage lives exactly as long as the browser window/tab (it survives a refresh).
// The app starting without our flag means the window was closed and reopened -> log out,
// unless another open tab of the app answers, so opening a second tab keeps you logged in.

const WINDOW_FLAG = "salary-manager-open";
const tabChannel = "BroadcastChannel" in window ? new BroadcastChannel("salary-manager-tabs") : null;

function storageWorks() {
  try {
    sessionStorage.setItem("salary-manager-test", "1");
    sessionStorage.removeItem("salary-manager-test");
    return true;
  } catch {
    return false; // e.g. storage blocked: skip the feature rather than logging out on every refresh
  }
}

function hasWindowFlag() {
  try {
    return sessionStorage.getItem(WINDOW_FLAG) === "1";
  } catch {
    return false;
  }
}

function setWindowFlag(on) {
  try {
    if (on) sessionStorage.setItem(WINDOW_FLAG, "1");
    else sessionStorage.removeItem(WINDOW_FLAG);
  } catch {
    /* storage unavailable */
  }
}

if (tabChannel) {
  tabChannel.addEventListener("message", (event) => {
    if (event.data === "anyone-open?" && hasWindowFlag()) tabChannel.postMessage("yes-open");
  });
}

function anotherTabOpen() {
  return new Promise((resolve) => {
    if (!tabChannel) return resolve(false);
    const onMessage = (event) => {
      if (event.data !== "yes-open") return;
      clearTimeout(timer);
      tabChannel.removeEventListener("message", onMessage);
      resolve(true);
    };
    const timer = setTimeout(() => {
      tabChannel.removeEventListener("message", onMessage);
      resolve(false);
    }, 300);
    tabChannel.addEventListener("message", onMessage);
    tabChannel.postMessage("anyone-open?");
  });
}

// True when this is a reopened window whose login should be ended.
async function windowWasClosed() {
  return storageWorks() && !hasWindowFlag() && !(await anotherTabOpen());
}

// ---------- App shell ----------

function setUsername(username) {
  currentUsername = username;
  $("user-name").textContent = username;
  $("user-avatar").textContent = $("profile-avatar").textContent = username.charAt(0).toUpperCase();
}

async function startApp(username) {
  setWindowFlag(true);
  setUsername(username);
  $("loading").hidden = true;
  $("auth-view").hidden = true;
  $("app-view").hidden = false;
  showPanel("welcome");
  await loadPlans();
}

function showPanel(name) {
  const panels = { welcome: $("welcome"), plan: $("plan-view"), editor: $("editor"), profile: $("profile") };
  Object.entries(panels).forEach(([key, panel]) => (panel.hidden = key !== name));
  replayEnter(panels[name]);
}

async function loadPlans() {
  try {
    plans = (await api("/api/plans")).plans;
  } catch (err) {
    toast(err.message);
    plans = [];
  }
  renderPlanList();
}

const TRASH_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';

function renderPlanList() {
  const list = $("plan-list");
  list.replaceChildren();
  $("empty-list").hidden = plans.length > 0;
  // Drop selections for plans that no longer exist.
  const ids = new Set(plans.map((p) => p.id));
  selectedIds.forEach((id) => ids.has(id) || selectedIds.delete(id));
  if (!plans.length) selecting = false;

  plans.forEach((plan) => {
    const balanced = plan.allocated === grossOf(plan);
    const checked = selecting && selectedIds.has(plan.id);
    const label = formatINR(grossOf(plan));
    const trash = el("button", {
      type: "button",
      className: "trash-btn",
      title: "Delete plan",
      ariaLabel: `Delete plan ${label}`,
      onclick: () => deletePlans([plan.id]),
    });
    trash.innerHTML = TRASH_SVG;
    const item = el(
      "li",
      { className: "plan-row" + (selecting ? " selecting" : "") + (checked ? " checked" : "") },
      selecting
        ? el("input", {
            type: "checkbox",
            className: "plan-check",
            checked,
            ariaLabel: `Select plan ${label}`,
            onchange: (event) => {
              if (event.target.checked) selectedIds.add(plan.id);
              else selectedIds.delete(plan.id);
              if (!selectedIds.size) selecting = false; // unticked the last one: back to normal
              renderPlanList();
            },
          })
        : "",
      el(
        "button",
        {
          type: "button",
          className: "plan-item" + (currentPlan && currentPlan.id === plan.id ? " active" : ""),
          onclick: () => openPlan(plan.id),
        },
        el("span", { className: "plan-salary", textContent: label }),
        el("span", {
          className: "plan-date",
          textContent: plan.plan_date ? plan.plan_date.split("-").reverse().join("-") : "",
        }),
        el("span", { className: "plan-meta", textContent: plan.name || "Untitled plan", title: plan.name || "" }),
        el("span", {
          className: "dot " + (balanced ? "ok" : "warn"),
          title: balanced ? "Fully allocated" : "Allocation does not match total credit",
        })
      ),
      trash
    );
    list.append(item);
  });
  updateSidebarHead();
}

// ---------- Selecting and deleting plans ----------

// Normal header: [ ] My plans [+ New]. Ticked: [x] My plans [Delete (N)], with a checkbox on every card.
function updateSidebarHead() {
  const count = selectedIds.size;
  const all = $("select-all");
  all.hidden = plans.length === 0;
  all.checked = selecting;
  all.indeterminate = selecting && count < plans.length; // some cards unticked
  $("new-plan-btn").hidden = selecting;
  const del = $("bulk-delete-btn");
  del.hidden = !selecting;
  del.disabled = count === 0;
  $("bulk-delete-count").textContent = String(count).padStart(2, "0"); // 01..09, then 10, 11, ...
}

function setSelecting(on) {
  selecting = on && plans.length > 0;
  selectedIds.clear();
  if (selecting) plans.forEach((p) => selectedIds.add(p.id));
  renderPlanList();
}

$("select-all").addEventListener("change", (event) => setSelecting(event.target.checked));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && selecting && !document.querySelector("dialog[open]")) setSelecting(false);
});

$("bulk-delete-btn").addEventListener("click", () => deletePlans([...selectedIds]));

async function deletePlans(ids) {
  if (!ids.length) return;
  const one = ids.length === 1 && plans.find((p) => p.id === ids[0]);
  const label = one ? `the plan for ${formatINR(grossOf(one))}` : `these ${ids.length} plans`;
  if (!confirm(`Delete ${label}? This cannot be undone.`)) return;
  $("bulk-delete-btn").disabled = true;
  try {
    const result = await api("/api/plans/delete", { method: "POST", body: JSON.stringify({ ids }) });
    const gone = new Set(result.deleted);
    gone.forEach((id) => selectedIds.delete(id));
    if (!selectedIds.size) selecting = false;
    // If the plan on screen (or being edited) was deleted, go back to the welcome screen.
    if ((currentPlan && gone.has(currentPlan.id)) || (editingId && gone.has(editingId))) {
      currentPlan = null;
      editingId = null;
      showPanel("welcome");
    }
    toast(gone.size === 1 ? "Plan deleted." : `Deleted ${gone.size} plans.`);
    await loadPlans();
  } catch (err) {
    toast(err.message);
    updateSidebarHead();
  }
}

$("import-btn").addEventListener("click", async () => {
  try {
    const result = await api("/api/plans/samples", { method: "POST" });
    toast(`Imported ${result.added} example plan${result.added === 1 ? "" : "s"}.`);
    await loadPlans();
  } catch (err) {
    toast(err.message);
  }
});

// ---------- Plan view ----------

async function openPlan(id) {
  try {
    currentPlan = await api(`/api/plans/${id}`);
  } catch (err) {
    toast(err.message);
    return;
  }
  renderPlan(currentPlan);
  renderPlanList();
  showPanel("plan");
}

function renderTiles(container, totals, total, labelFor, colorFor) {
  container.replaceChildren();
  Object.entries(totals).forEach(([key, amount], index) => {
    const label = labelFor(key);
    const share = total ? (amount / total) * 100 : 0;
    container.append(
      el(
        "div",
        { className: "tile", "--tile-color": colorFor(key), "--i": index },
        el(
          "div",
          { className: "tile-head" },
          el("span", { className: "tile-badge", textContent: label.trim().charAt(0).toUpperCase(), ariaHidden: "true" }),
          el("span", { className: "name", textContent: label, title: label })
        ),
        // Amount with its share alongside in small muted text: "₹8,000 (44.0%)".
        el(
          "div",
          { className: "amount" },
          formatINR(amount),
          el("span", { className: "pct", textContent: `(${share.toFixed(1)}%)` })
        ),
        // Thin bar showing the share of the total at a glance.
        el("div", { className: "tile-bar", ariaHidden: "true" }, el("span", { "--share": share.toFixed(1) + "%" }))
      )
    );
  });
}

// Known banks get their brand colour (brightened a little where the real one is
// too dark to read on the dark theme). Matched on the name the user typed, so
// "HDFC", "HDFC Bank" and "hdfc salary a/c" all hit. First match wins, so the
// longer names come before the shorter ones they contain.
const BANK_BRANDS = [
  [/\bhdfc\b/, "#2563c9"], // HDFC: blue
  [/\b(sbi|state bank)\b/, "#1fa8e0"], // SBI: light blue
  [/\bkotak\b/, "#e5323b"], // Kotak: red
  [/\bicici\b/, "#f37021"], // ICICI: orange
  [/\baxis\b/, "#b8285f"], // Axis: burgundy
  [/\b(pnb|punjab national)\b/, "#c4243f"], // PNB: maroon
  [/\b(bob|bank of baroda|baroda)\b/, "#f15a22"], // Bank of Baroda: orange
  [/\bcanara\b/, "#1a8fd0"], // Canara: blue
  [/\byes\s*bank\b/, "#1e5bb8"], // Yes Bank: blue
  [/\bidfc\b/, "#b52b35"], // IDFC First: maroon
  [/\bindusind\b/, "#a12a52"], // IndusInd: wine
  [/\bunion bank\b/, "#e21f26"], // Union Bank: red
  [/\b(boi|bank of india)\b/, "#f58220"], // Bank of India: orange
  [/\bfederal\b/, "#2b5fc4"], // Federal Bank: blue
  [/\bpaytm\b/, "#00a8e8"], // Paytm Payments Bank: sky blue
  [/\bcash\b/, "#12b886"], // Cash: money green
];

// Any other bank: pick from this palette by hashing the name, so it keeps the
// same colour across plans.
const BANK_COLORS = ["#4c6ef5", "#12b886", "#f59f00", "#e64980", "#7950f2", "#15aabf", "#fd7e14", "#82c91e"];
function bankColor(name) {
  const key = name.toLowerCase();
  const brand = BANK_BRANDS.find(([pattern]) => pattern.test(key));
  if (brand) return brand[1];
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return BANK_COLORS[hash % BANK_COLORS.length];
}

function renderPlan(plan) {
  const items = plan.items;
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  const gross = grossOf(plan);
  const left = gross - total;

  $("plan-title").textContent = formatINR(gross);
  $("plan-name").textContent = plan.name || "Salary plan";
  $("stat-income").textContent = formatINR(plan.salary);
  $("stat-other").textContent = formatINR(plan.other_amount || 0);
  $("stat-total").textContent = formatINR(gross);
  $("stat-allocated").textContent = formatINR(total);
  $("stat-left-label").textContent = left < 0 ? "Over-allocated" : "Unallocated";
  $("stat-left").textContent = formatINR(Math.abs(left));
  $("stat-left").className = left === 0 ? "ok" : "warn";

  // Category tiles (each has its own share bar)
  const byCategory = groupBy(items, "category");
  renderTiles($("category-summary"), byCategory, total, (k) => CATEGORIES[k].label, (k) => CATEGORIES[k].color);

  // Detailed table
  const body = $("breakdown-body");
  body.replaceChildren();
  items.forEach((item, index) => {
    const cat = CATEGORIES[item.category];
    body.append(
      el(
        "tr",
        { "--i": index },
        el("td", { textContent: item.purpose }),
        el("td", {}, el("span", { className: "badge", style: { background: cat.color }, textContent: cat.label })),
        el("td", { textContent: item.bank || "—" }),
        el("td", { className: "num", textContent: formatINR(item.amount) })
      )
    );
  });
  $("breakdown-total").textContent = formatINR(total);

  // Per-bank tiles
  const byBank = groupBy(items.map((i) => ({ ...i, bank: i.bank || "Unspecified" })), "bank");
  renderTiles($("bank-summary"), byBank, total, (k) => k, bankColor);
}

$("edit-btn").addEventListener("click", () => openEditor(currentPlan));

$("delete-btn").addEventListener("click", () => currentPlan && deletePlans([currentPlan.id]));

// ---------- Profile ----------

const nameDialog = $("name-dialog");
const recoveryDialog = $("recovery-dialog");
const newCodeDialog = $("new-code-dialog");
const forgotDialog = $("forgot-dialog");
const usernameDialog = $("username-dialog");
const passwordDialog = $("password-dialog");
const usernameForm = $("username-form");
const passwordForm = $("password-form");
const newUsernameHint = $("new-username-hint");
watchUsername(usernameForm.username, newUsernameHint, { allowOwnName: true });

function openProfile() {
  showPanel("profile");
  loadProfile();
}

async function loadProfile() {
  try {
    renderProfile(await api("/api/profile"));
  } catch (err) {
    toast(err.message);
  }
}

function renderProfile(user) {
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ");
  setUsername(user.username);
  $("profile-greeting").textContent = `Hello, ${fullName || user.username} 👋`;
  $("profile-handle").textContent = "@" + user.username;
  $("pd-first").textContent = user.first_name || "Not set";
  $("pd-last").textContent = user.last_name || "Not set";
  $("pd-created").textContent = new Date(user.created_at).toLocaleDateString("en-IN", { dateStyle: "long" });
  $("pd-plans").textContent = user.plan_count;
  $("pd-recovery").textContent = user.has_recovery_code ? "✓ Saved" : "Not created";
  $("recovery-notice").hidden = user.has_recovery_code;
  profileUser = user;
}

let profileUser = null;

$("profile-btn").addEventListener("click", openProfile);
$("profile-close-btn").addEventListener("click", () => (currentPlan ? showPanel("plan") : showPanel("welcome")));

function setSuccess(form, text) {
  const box = form.querySelector(".form-success");
  box.textContent = text || "";
  box.hidden = !text;
}

// Reset a popup to its empty state and open it.
function openDialog(dialog, prefill) {
  const form = dialog.querySelector("form");
  form.reset();
  setError(form, "");
  setSuccess(form, "");
  form.querySelectorAll(".fields").forEach((fields) => (fields.disabled = false));
  form.querySelectorAll("[type=submit]").forEach((btn) => (btn.hidden = false));
  form.querySelector(".actions [data-close]").textContent = "Cancel";
  setHint(newUsernameHint, USERNAME_RULES);
  if (prefill) prefill(form);
  dialog.showModal();
  form.querySelector("input").focus();
}

// After a successful change: show the message, lock the fields, offer only "Close".
function showDialogSuccess(form, text) {
  setError(form, "");
  setSuccess(form, text);
  form.querySelectorAll(".fields").forEach((fields) => (fields.disabled = true));
  form.querySelectorAll("[type=submit]").forEach((btn) => (btn.hidden = true));
  const close = form.querySelector(".actions [data-close]");
  close.textContent = "Close";
  close.focus();
}

$("open-name-btn").addEventListener("click", () =>
  openDialog(nameDialog, (form) => {
    form.first_name.value = (profileUser && profileUser.first_name) || "";
    form.last_name.value = (profileUser && profileUser.last_name) || "";
  })
);
$("open-username-btn").addEventListener("click", () => openDialog(usernameDialog));
$("open-recovery-btn").addEventListener("click", openRecoveryDialog);
$("recovery-notice-btn").addEventListener("click", openRecoveryDialog);
$("forgot-btn").addEventListener("click", () =>
  openDialog(forgotDialog, () => {
    foundAccount = null;
    $("forgot-step2").hidden = true;
    $("forgot-submit").textContent = "Find my account";
  })
);
$("open-password-btn").addEventListener("click", () => openDialog(passwordDialog));

[nameDialog, recoveryDialog, forgotDialog, usernameDialog, passwordDialog].forEach((dialog) => {
  dialog.querySelectorAll("[data-close]").forEach((btn) => btn.addEventListener("click", () => dialog.close()));
  // Clicking the dimmed backdrop (outside the box) closes the popup.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
});

async function submitDialog(form, request, successText) {
  setError(form, "");
  setSuccess(form, "");
  const buttons = form.querySelectorAll("[type=submit]");
  buttons.forEach((btn) => (btn.disabled = true));
  try {
    const result = await request();
    showDialogSuccess(form, successText(result));
  } catch (err) {
    setError(form, err.message);
  } finally {
    buttons.forEach((btn) => (btn.disabled = false));
  }
}

$("name-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  submitDialog(
    form,
    () =>
      api("/api/update-name", {
        method: "POST",
        body: JSON.stringify({ first_name: form.first_name.value, last_name: form.last_name.value }),
      }),
    (user) => {
      loadProfile();
      return `Name saved: ${user.first_name} ${user.last_name}.`;
    }
  );
});

// ---------- Recovery code ----------

function fillCodeBox(container, code, username) {
  container.querySelector("[data-code]").textContent = code;
  container.querySelector("[data-copy]").onclick = async (event) => {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(code);
      button.textContent = "Copied ✓";
    } catch {
      button.textContent = "Copy failed";
    }
    setTimeout(() => (button.textContent = "Copy"), 2000);
  };
  container.querySelector("[data-download]").onclick = () => {
    const text =
      `Salary Manager - recovery code\n\nUsername: ${username}\nRecovery code: ${code}\n\n` +
      "Keep this file safe. Use it on the login page under \"Forgot password?\" to set a new password.\n";
    const link = el("a", {
      href: URL.createObjectURL(new Blob([text], { type: "text/plain" })),
      download: "salary-manager-recovery-code.txt",
    });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
}

// Right after registration. Cannot be dismissed until the user confirms they saved the code.
function showNewRecoveryCode(code, username) {
  const form = $("new-code-form");
  form.reset();
  fillCodeBox(form, code, username);
  newCodeDialog.showModal();
}

newCodeDialog.addEventListener("cancel", (event) => event.preventDefault()); // ignore Esc
$("new-code-form").addEventListener("submit", (event) => {
  event.preventDefault();
  newCodeDialog.close();
  toast("Welcome! Your account is ready.");
});

function openRecoveryDialog() {
  const hasCode = Boolean(profileUser && profileUser.has_recovery_code);
  openDialog(recoveryDialog, (form) => {
    form.querySelector(".recovery-result").hidden = true;
    $("recovery-intro").textContent = hasCode
      ? "Enter your password to see your recovery code, or generate a new one (the old code then stops working)."
      : "Enter your password to create your recovery code.";
    $("recovery-show-btn").hidden = !hasCode;
    $("recovery-new-btn").textContent = hasCode ? "Generate new code" : "Create code";
  });
}

$("recovery-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const makeNew = event.submitter && event.submitter.value === "new";
  submitDialog(
    form,
    () =>
      api(makeNew ? "/api/recovery-code/new" : "/api/recovery-code", {
        method: "POST",
        body: JSON.stringify({ current_password: form.current.value }),
      }),
    (result) => {
      const box = form.querySelector(".recovery-result");
      fillCodeBox(box, result.recovery_code, currentUsername);
      box.hidden = false;
      if (makeNew) loadProfile();
      return makeNew ? "New recovery code created. Your old code no longer works." : "This is your recovery code.";
    }
  );
});

// Forgot username or password: step 1 finds the account from the recovery code,
// step 2 shows it and can set a new password.
let foundAccount = null;

async function findAccount(form) {
  setError(form, "");
  const submit = $("forgot-submit");
  submit.disabled = true;
  try {
    foundAccount = await api("/api/find-account", {
      method: "POST",
      body: JSON.stringify({ recovery_code: form.code.value }),
    });
  } catch (err) {
    setError(form, err.message);
    return;
  } finally {
    submit.disabled = false;
  }
  $("found-first").textContent = foundAccount.first_name || "Not set";
  $("found-last").textContent = foundAccount.last_name || "Not set";
  $("found-username").textContent = foundAccount.username;
  $("forgot-step1").disabled = true;
  $("forgot-step2").hidden = false;
  submit.textContent = "Set new password";
  form.querySelector(".actions [data-close]").textContent = "Close";
  // Ready to log in with the username, whether or not a new password is set.
  $("login-form").username.value = foundAccount.username;
  form.password.focus();
}

$("forgot-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  if (!foundAccount) {
    findAccount(form);
    return;
  }
  if (form.password.value.length < 8) {
    setError(form, "Password must be at least 8 characters.");
    return;
  }
  if (form.password.value !== form.confirm.value) {
    setError(form, "New passwords do not match.");
    return;
  }
  submitDialog(
    form,
    () =>
      api("/api/forgot-password", {
        method: "POST",
        body: JSON.stringify({
          username: foundAccount.username,
          recovery_code: form.code.value,
          new_password: form.password.value,
        }),
      }),
    () => {
      $("login-form").password.value = "";
      return `Password changed for “${foundAccount.username}”. You were logged out everywhere; log in with your new password.`;
    }
  );
});

usernameForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  submitDialog(
    form,
    () =>
      api("/api/change-username", {
        method: "POST",
        body: JSON.stringify({ username: form.username.value.trim(), current_password: form.current.value }),
      }),
    (user) => {
      loadProfile(); // refresh the details behind the popup
      return `Username changed to “${user.username}”. Use it the next time you log in.`;
    }
  );
});

passwordForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.password.value !== form.confirm.value) {
    setError(form, "New passwords do not match.");
    return;
  }
  if (form.password.value === form.current.value) {
    setError(form, "The new password must be different from the current one.");
    return;
  }
  submitDialog(
    form,
    () =>
      api("/api/change-password", {
        method: "POST",
        body: JSON.stringify({ current_password: form.current.value, new_password: form.password.value }),
      }),
    () => "Password updated successfully. Other devices have been logged out."
  );
});

// ---------- Plan editor ----------

const editor = $("editor");
const rowsBox = $("editor-rows");

function addRow(item = { purpose: "", category: "consumption", bank: "", amount: "" }) {
  const row = $("row-template").content.firstElementChild.cloneNode(true);
  const select = row.querySelector("select");
  Object.entries(CATEGORIES).forEach(([key, cat]) => select.append(el("option", { value: key, textContent: cat.label })));
  row.querySelector("[name=purpose]").value = item.purpose;
  select.value = item.category;
  row.querySelector("[name=bank]").value = item.bank;
  row.querySelector("[name=amount]").value = item.amount === "" ? "" : Number(item.amount).toLocaleString("en-IN");
  row.querySelector(".remove").addEventListener("click", () => {
    row.classList.add("removing"); // let the fade-out play before removing
    setTimeout(() => {
      row.remove();
      if (!rowsBox.children.length) addRow();
      updateEditorTotal();
    }, 180);
  });
  rowsBox.append(row);
  return row;
}

function readRows() {
  return [...rowsBox.children].map((row) => ({
    purpose: row.querySelector("[name=purpose]").value.trim(),
    category: row.querySelector("[name=category]").value,
    bank: row.querySelector("[name=bank]").value.trim(),
    amount: parseAmount(row.querySelector("[name=amount]").value),
  }));
}

function readOther() {
  const text = editor.other_amount.value.trim();
  return text === "" ? 0 : parseAmount(text);
}

function updateEditorTotal() {
  const base = parseAmount(editor.salary.value);
  const other = readOther();
  const salary = base + (Number.isNaN(other) ? 0 : other);
  const total = readRows().reduce((sum, r) => sum + (Number.isNaN(r.amount) ? 0 : r.amount), 0);
  const box = $("editor-total");
  if (Number.isNaN(base)) {
    box.textContent = `Allocated ${formatINR(total)}`;
    box.className = "editor-total";
    return;
  }
  const left = salary - total;
  box.textContent =
    left === 0
      ? `Allocated ${formatINR(total)} of ${formatINR(salary)} — fully allocated ✓`
      : left > 0
        ? `Allocated ${formatINR(total)} of ${formatINR(salary)} — ${formatINR(left)} left to allocate`
        : `Allocated ${formatINR(total)} of ${formatINR(salary)} — ${formatINR(-left)} over total credit`;
  box.className = "editor-total " + (left === 0 ? "ok" : "warn");
}

function openEditor(plan) {
  editingId = plan ? plan.id : null;
  setError(editor, "");
  $("editor-title").textContent = plan ? "Edit plan" : "New plan";
  editor.salary.value = plan ? plan.salary.toLocaleString("en-IN") : "";
  editor.name.value = plan ? plan.name : "";
  editor.plan_date.value = plan && plan.plan_date ? plan.plan_date : todayISO();
  editor.other_amount.value = plan && plan.other_amount ? plan.other_amount.toLocaleString("en-IN") : "";
  rowsBox.replaceChildren();
  (plan ? plan.items : [{ purpose: "", category: "fixed", bank: "", amount: "" }]).forEach((item) => addRow(item));
  updateEditorTotal();
  showPanel("editor");
  editor.salary.focus();
}

$("new-plan-btn").addEventListener("click", () => openEditor(null));
$("add-row-btn").addEventListener("click", () => addRow().querySelector("input").focus());
$("cancel-btn").addEventListener("click", () => (currentPlan ? showPanel("plan") : showPanel("welcome")));
editor.addEventListener("input", updateEditorTotal);

editor.addEventListener("submit", async (event) => {
  event.preventDefault();
  setError(editor, "");
  const salary = parseAmount(editor.salary.value);
  const items = readRows();
  if (Number.isNaN(salary) || salary <= 0) {
    setError(editor, "Please enter a valid salary amount.");
    return;
  }
  const other = readOther();
  if (Number.isNaN(other)) {
    setError(editor, "Other amount must be a whole number.");
    return;
  }
  const gross = salary + other;
  const badRow = items.findIndex((item) => !item.purpose || Number.isNaN(item.amount));
  if (badRow !== -1) {
    setError(editor, `Line ${badRow + 1}: fill in a purpose and a whole-number amount.`);
    return;
  }
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  if (total !== gross && !confirm(`The lines add up to ${formatINR(total)}, not ${formatINR(gross)}. Save anyway?`)) {
    return;
  }

  try {
    const saved = await api(editingId ? `/api/plans/${editingId}` : "/api/plans", {
      method: editingId ? "PUT" : "POST",
      body: JSON.stringify({
        salary,
        other_amount: other,
        plan_date: editor.plan_date.value,
        name: editor.name.value.trim(),
        items,
      }),
    });
    toast("Plan saved.");
    currentPlan = saved;
    await loadPlans();
    renderPlan(saved);
    showPanel("plan");
  } catch (err) {
    setError(editor, err.message);
  }
});

// ---------- Boot ----------

(async function boot() {
  try {
    const me = await api("/api/me");
    if (me.username && (await windowWasClosed())) {
      await api("/api/logout", { method: "POST" }).catch(() => {});
      showAuth();
    } else if (me.username) startApp(me.username);
    else showAuth();
  } catch {
    $("loading").textContent = "Cannot reach the server. Is it running? (python server/app.py)";
  }
})();
