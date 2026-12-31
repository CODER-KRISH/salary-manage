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
    // Buttons with data-label (the phone drawer) also say what they switch to.
    if ("label" in button.dataset) button.insertAdjacentHTML("beforeend", `<span>${dark ? "White Mode" : "Dark Mode"}</span>`);
    button.title = dark ? "Switch to White Mode" : "Switch to Dark Mode";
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
  button.title = visible ? "Hide Password" : "Show Password";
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
  // Every submit button (Entry details has one for laptops and one for phones).
  const submits = [...form.querySelectorAll('[type="submit"]')];
  submits.forEach((submit) => {
    submit.disabled = true;
    submit.classList.add("busy");
  });
  try {
    return await task();
  } finally {
    submits.forEach((submit) => {
      submit.disabled = false;
      submit.classList.remove("busy");
    });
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

async function logOut() {
  closeDrawer();
  closePopMenu();
  currentAvatar = null;
  await api("/api/logout", { method: "POST" }).catch(() => {});
  setWindowFlag(false);
  plans = [];
  currentPlan = null;
  accounts = [];
  currentAccount = null;
  clearEntryFilter();
  accountsLoaded = false;
  accountsLoadId++; // drop any account load still in flight for the old login
  showAuthForm("login");
  showAuth();
}

$("profile-logout-btn").addEventListener("click", logOut);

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

// Top bar height as a CSS variable, so the plan editor can size itself to the screen under it.
const topbar = document.querySelector(".topbar");
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--topbar-h", topbar.offsetHeight + "px");
}).observe(topbar);

function setUsername(username) {
  currentUsername = username;
  $("top-handle").textContent = "@" + username;
  setAvatar(currentAvatar);
}

// Profile photo (top bar + profile card), or the username's first letter when there is none.
let currentAvatar = null;
function setAvatar(url) {
  currentAvatar = url || null;
  [$("user-avatar"), $("profile-avatar")].forEach((node) => {
    node.style.backgroundImage = currentAvatar ? `url("${currentAvatar}")` : "";
    node.classList.toggle("has-photo", Boolean(currentAvatar));
    node.textContent = currentAvatar ? "" : currentUsername.charAt(0).toUpperCase();
  });
}

async function startApp(username) {
  setWindowFlag(true);
  setUsername(username);
  $("loading").hidden = true;
  $("auth-view").hidden = true;
  $("app-view").hidden = false;
  showPanel("welcome");
  // Profile in the background: the photo for the top bar, and the details the dialogs use.
  api("/api/profile").then(renderProfile).catch(() => {});
  await loadPlans();
  prefetchAccounts();
}

function showPanel(name) {
  const panels = {
    welcome: $("welcome"),
    plan: $("plan-view"),
    editor: $("editor"),
    profile: $("profile"),
    accounts: $("accounts"),
  };
  Object.entries(panels).forEach(([key, panel]) => (panel.hidden = key !== name));
  replayEnter(panels[name]);
  // The left column follows the section; Profile keeps whichever list was showing.
  if (name !== "profile") setSection(name === "accounts" ? "accounts" : "plans");
  // Header links: the open section is highlighted.
  const accountsOn = document.body.classList.contains("section-accounts");
  [[$("nav-plans"), !accountsOn], [$("nav-accounts"), accountsOn]].forEach(([link, on]) => {
    link.classList.toggle("active", on);
    if (on) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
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

// ---------- Search plans ----------
// Matches the plan name, the total (with or without commas) and the date (dd-mm-yyyy).
let planQuery = "";

function matchesSearch(plan) {
  const q = planQuery.trim().toLowerCase();
  if (!q) return true;
  const date = plan.plan_date ? plan.plan_date.split("-").reverse().join("-") : "";
  const amount = formatINR(grossOf(plan));
  const text = [plan.name || "Untitled Plan", amount, amount.replace(/[^0-9]/g, ""), date].join(" ").toLowerCase();
  return text.includes(q);
}

function setSearchOpen(open) {
  const input = $("plan-search");
  const button = $("search-btn");
  $("sidebar-head").classList.toggle("searching", open);
  button.setAttribute("aria-expanded", String(open));
  button.title = open ? "Close Search" : "Search Plans";
  button.setAttribute("aria-label", button.title);
  input.tabIndex = open ? 0 : -1;
  if (open) {
    input.focus({ preventScroll: true });
  } else {
    input.value = "";
    if (planQuery) {
      planQuery = "";
      renderPlanList();
    }
  }
}

$("search-btn").addEventListener("click", () =>
  setSearchOpen(!$("sidebar-head").classList.contains("searching"))
);

$("plan-search").addEventListener("input", (event) => {
  planQuery = event.target.value;
  renderPlanList();
});

$("plan-search").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.stopPropagation();
    setSearchOpen(false);
    $("search-btn").focus();
  }
});

// "Salary ₹14,800" and "Other ₹2,000" pills (plan cards, and the open plan's header on phones).
function incomeChips(plan) {
  return [["Salary", plan.salary], ["Other", plan.other_amount]].map(([label, amount]) =>
    el("span", { className: "income-chip" }, el("span", { textContent: label }), el("strong", { textContent: formatINR(amount) }))
  );
}

function renderPlanList() {
  const list = $("plan-list");
  list.replaceChildren();
  $("empty-list").hidden = plans.length > 0;
  // Drop selections for plans that no longer exist.
  const ids = new Set(plans.map((p) => p.id));
  selectedIds.forEach((id) => ids.has(id) || selectedIds.delete(id));
  if (!plans.length) selecting = false;

  const shown = plans.filter(matchesSearch);
  if (plans.length && !shown.length) {
    list.append(el("li", { className: "no-match", textContent: "No plans match your search." }));
  }

  shown.forEach((plan) => {
    const balanced = plan.allocated === grossOf(plan);
    const checked = selecting && selectedIds.has(plan.id);
    const label = formatINR(grossOf(plan));
    const trash = el("button", {
      type: "button",
      className: "trash-btn",
      title: "Delete Plan",
      ariaLabel: `Delete Plan ${label}`,
      onclick: () => deletePlans([plan.id]),
    });
    trash.innerHTML = TRASH_SVG;
    // Phones: three-dot button with Edit / Delete instead of the bin.
    const more = el("button", { type: "button", className: "row-more", title: "Plan Options" });
    more.innerHTML = DOTS_SVG;
    more.setAttribute("aria-label", `Options for plan ${label}`);
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.addEventListener("click", () =>
      openPopMenu(more, [
        { label: "Edit", icon: EDIT_SVG, action: () => editPlan(plan.id) },
        { label: "Delete", icon: TRASH_SVG, danger: true, action: () => deletePlans([plan.id]) },
      ])
    );
    const item = el(
      "li",
      { className: "plan-row" + (selecting ? " selecting" : "") + (checked ? " checked" : "") },
      selecting
        ? el("input", {
            type: "checkbox",
            className: "plan-check",
            checked,
            ariaLabel: `Select Plan ${label}`,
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
        // Salary above Other, as pills under the total. Salary only: the total already says it all.
        plan.other_amount
          ? el(
              "span",
              { className: "plan-income" },
              ...incomeChips(plan)
            )
          : "",
        el("span", {
          className: "plan-date",
          textContent: plan.plan_date ? plan.plan_date.split("-").reverse().join("-") : "",
        }),
        el("span", { className: "plan-meta", textContent: plan.name || "Untitled Plan", title: plan.name || "" }),
        el("span", {
          className: "dot " + (balanced ? "ok" : "warn"),
          title: balanced ? "Fully allocated" : "Allocation does not match total credit",
        })
      ),
      trash,
      more
    );
    list.append(item);
  });
  updateSidebarHead();
}

// ---------- Three-dot pop-up menus ----------
// One shared menu, placed next to the button that opened it (flips above when there is no room).
const DOTS_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';
const EDIT_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const USER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>';
const PLUS_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const LOGOUT_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>';
const AT_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>';
const LOCK_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const BANK_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10 12 4l9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8"/><path d="M3 21h18"/></svg>';
const UPLOAD_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/></svg>';

const popMenu = el("div", { className: "pop-menu", hidden: true });
popMenu.setAttribute("role", "menu");
document.body.append(popMenu);
let popAnchor = null;

function openPopMenu(anchor, items) {
  if (popAnchor === anchor) return closePopMenu(true); // second tap on the same button closes it
  closePopMenu();
  popMenu.replaceChildren(
    ...items.map((item) => {
      const button = el("button", { type: "button", className: "pop-item" + (item.danger ? " danger" : "") });
      button.setAttribute("role", "menuitem");
      button.innerHTML = item.icon || "";
      button.append(el("span", { textContent: item.label }));
      button.addEventListener("click", () => {
        closePopMenu();
        item.action();
      });
      return button;
    })
  );
  popMenu.hidden = false;
  popAnchor = anchor;
  anchor.setAttribute("aria-expanded", "true");
  const box = anchor.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = popMenu;
  const top = box.bottom + 6 + height > innerHeight - 8 ? box.top - height - 6 : box.bottom + 6;
  const left = Math.min(Math.max(8, box.right - width), innerWidth - width - 8);
  popMenu.style.top = Math.max(8, top) + "px";
  popMenu.style.left = left + "px";
  popMenu.querySelector("button").focus({ preventScroll: true });
}

function closePopMenu(returnFocus = false) {
  if (!popAnchor) return;
  const anchor = popAnchor;
  popAnchor = null;
  popMenu.hidden = true;
  anchor.setAttribute("aria-expanded", "false");
  if (returnFocus) anchor.focus({ preventScroll: true });
}

// Tap outside, scroll or resize closes it; Esc closes it and returns to its button.
document.addEventListener("pointerdown", (event) => {
  if (popAnchor && !popMenu.contains(event.target) && !popAnchor.contains(event.target)) closePopMenu();
});
window.addEventListener("scroll", () => closePopMenu(), true);
// Only a real width change (rotation, window resize): phones also fire "resize" when the
// address bar slides in or out, which must not close a menu the user just opened.
let popWidth = innerWidth;
window.addEventListener("resize", () => {
  if (innerWidth !== popWidth) closePopMenu();
  popWidth = innerWidth;
});
document.addEventListener(
  "keydown",
  (event) => {
    if (!popAnchor) return;
    const items = [...popMenu.querySelectorAll(".pop-item")];
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.stopPropagation(); // don't also close the drawer
      closePopMenu(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(index + step + items.length) % items.length].focus();
    } else if (event.key === "Tab") {
      closePopMenu();
    }
  },
  true
);

// Edit straight from a plan card's menu.
async function editPlan(id) {
  closeDrawer();
  try {
    currentPlan = await api(`/api/plans/${id}`);
  } catch (err) {
    toast(err.message);
    return;
  }
  renderPlan(currentPlan);
  renderPlanList();
  openEditor(currentPlan);
}

// Avatar menu. Name, username and password are changed on the Profile page.
//   Laptop / tablet: Profile, White / Dark Mode, Log Out.
//   Phones: Profile, Create Plan, Add Account, White / Dark Mode, Log Out.
$("profile-btn").addEventListener("click", () => {
  // Says what it switches to: White Mode while dark, Dark Mode while white.
  const theme =
    currentTheme() === "dark"
      ? { label: "White Mode", icon: SUN_SVG, action: () => setTheme("light") }
      : { label: "Dark Mode", icon: MOON_SVG, action: () => setTheme("dark") };
  const profile = { label: "Profile", icon: USER_SVG, action: openProfile };
  const logout = { label: "Log Out", icon: LOGOUT_SVG, danger: true, action: logOut };
  openPopMenu(
    $("profile-btn"),
    phoneQuery.matches
      ? [
          profile,
          { label: "Create Plan", icon: PLUS_SVG, action: () => openEditor(null) },
          { label: "Add Account", icon: BANK_SVG, action: addAccountFromMenu },
          theme,
          logout,
        ]
      : [profile, theme, logout]
  );
});

// Phones, avatar menu → Add Account: go to the accounts section, then ask for the name.
async function addAccountFromMenu() {
  await openAccounts();
  openAccountDialog();
}

// ---------- Profile photo ----------
// The photo is cropped to a centred square and shrunk to 256 px JPEG in the browser,
// so the upload stays small (the server accepts at most 40 KB).
async function photoToDataURL(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = el("canvas", { width: 256, height: 256 });
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // transparent PNGs: white instead of black
    ctx.fillRect(0, 0, 256, 256);
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    let quality = 0.85;
    let data = canvas.toDataURL("image/jpeg", quality);
    while (data.length > 50000 && quality > 0.4) {
      quality -= 0.15;
      data = canvas.toDataURL("image/jpeg", quality);
    }
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

$("avatar-input").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = ""; // picking the same file again still fires "change"
  if (!file) return;
  if (!file.type.startsWith("image/")) return toast("Please choose an image.");
  try {
    const image = await photoToDataURL(file);
    const result = await api("/api/avatar", { method: "POST", body: JSON.stringify({ image }) });
    setAvatar(result.avatar);
    toast("Profile photo updated.");
  } catch (err) {
    toast(err.message || "That image could not be used.");
  }
});

$("avatar-edit-btn").addEventListener("click", () => {
  const items = [{ label: currentAvatar ? "Change Photo" : "Upload Photo", icon: UPLOAD_SVG, action: () => $("avatar-input").click() }];
  if (currentAvatar) {
    items.push({
      label: "Remove Photo",
      icon: TRASH_SVG,
      danger: true,
      action: async () => {
        try {
          await api("/api/avatar", { method: "DELETE" });
          setAvatar(null);
          toast("Profile photo removed.");
        } catch (err) {
          toast(err.message);
        }
      },
    });
  }
  openPopMenu($("avatar-edit-btn"), items);
});

// ---------- Plan view: Contributions / By bank placement ----------
// Wide screens: their own column beside the plan card. Narrower: inside the plan card,
// so they scroll under its fixed header together with the Breakdown.
const wideQuery = window.matchMedia("(min-width: 1200px)");
const planSide = document.querySelector(".plan-side");

function placePlanSide() {
  const target = wideQuery.matches ? $("plan-view") : document.querySelector(".plan-main .plan-body");
  if (planSide.parentElement !== target) target.appendChild(planSide);
}

wideQuery.addEventListener("change", placePlanSide);
placePlanSide();

// ---------- Phone: My plans drawer ----------
// On phones the plans list is a slide-in drawer opened by the hamburger in the top bar.
const phoneQuery = window.matchMedia("(max-width: 600px)");

function openDrawer() {
  document.body.classList.add("drawer-open");
  $("drawer-backdrop").hidden = false;
  $("menu-btn").setAttribute("aria-expanded", "true");
  const drawer = activeSidebar();
  const target = drawer.querySelector(".plan-item.active") || drawer.querySelector(".plan-item");
  (target || drawer.querySelector("[data-drawer-close]")).focus({ preventScroll: true });
}

// Two sections share the left column: My Plans, or (Bank Accounts section) the accounts list.
function activeSidebar() {
  return document.body.classList.contains("section-accounts") ? $("accounts-drawer") : $("plans-drawer");
}

function setSection(name) {
  const accountsOn = name === "accounts";
  document.body.classList.toggle("section-accounts", accountsOn);
  const menu = $("menu-btn");
  menu.setAttribute("aria-controls", accountsOn ? "accounts-drawer" : "plans-drawer");
  menu.title = accountsOn ? "Bank Accounts" : "My Plans";
  menu.setAttribute("aria-label", accountsOn ? "Open Bank Accounts" : "Open My Plans");
  document.querySelectorAll("[data-section-tab]").forEach((tab) => {
    const on = tab.dataset.sectionTab === name;
    tab.classList.toggle("active", on);
    tab.setAttribute("aria-selected", String(on));
  });
}

// Phone drawer tabs: Plans / Accounts. The drawer stays open and now lists that section;
// the page behind switches with it.
document.querySelectorAll("[data-section-tab]").forEach((tab) =>
  tab.addEventListener("click", async () => {
    const accountsOn = document.body.classList.contains("section-accounts");
    if ((tab.dataset.sectionTab === "accounts") === accountsOn) return;
    if (tab.dataset.sectionTab === "accounts") {
      await showAccountsSection();
    } else {
      showPanel(currentPlan ? "plan" : "welcome");
    }
    activeSidebar().querySelector(`[data-section-tab="${tab.dataset.sectionTab}"]`).focus({ preventScroll: true });
  })
);

function closeDrawer() {
  if (!document.body.classList.contains("drawer-open")) return;
  document.body.classList.remove("drawer-open");
  $("drawer-backdrop").hidden = true;
  $("menu-btn").setAttribute("aria-expanded", "false");
  if (phoneQuery.matches) $("menu-btn").focus({ preventScroll: true });
}

$("menu-btn").addEventListener("click", openDrawer);
document.querySelectorAll("[data-drawer-close]").forEach((button) => button.addEventListener("click", closeDrawer));
$("drawer-backdrop").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.body.classList.contains("drawer-open") && !selecting && !popAnchor) closeDrawer();
});
// Rotated to a wider screen: the drawer becomes the normal sidebar again.
phoneQuery.addEventListener("change", () => {
  document.body.classList.remove("drawer-open");
  $("drawer-backdrop").hidden = true;
  $("menu-btn").setAttribute("aria-expanded", "false");
});

// ---------- Selecting and deleting plans ----------

// Normal header: [ ] My plans [+ New]. Ticked: [x] My plans [Delete (N)], with a checkbox on every card.
function updateSidebarHead() {
  const count = selectedIds.size;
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
  closeDrawer();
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
    // The tile itself is the progress bar: its background fills to the share of the total.
    container.append(
      el(
        "div",
        {
          className: "tile",
          "--tile-color": colorFor(key),
          "--share": share.toFixed(1) + "%",
          "--i": index,
          title: `${label}: ${formatINR(amount)} (${share.toFixed(1)}%)`,
        },
        el("span", { className: "tile-badge", textContent: label.trim().charAt(0).toUpperCase(), ariaHidden: "true" }),
        el("span", { className: "name", textContent: label }),
        el("span", { className: "amount", textContent: formatINR(amount) }),
        el("span", { className: "pct", textContent: share.toFixed(1) + "%" })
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

  $("plan-title").textContent = formatINR(gross);
  $("plan-name").textContent = plan.name || "Salary Plan";
  // Plan date = the day the plan was created (set automatically), shown as dd-mm-yyyy.
  $("plan-created").textContent = plan.plan_date ? plan.plan_date.split("-").reverse().join("-") : "";
  $("plan-created").dateTime = plan.plan_date || "";
  $("plan-created-wrap").hidden = !plan.plan_date;
  $("plan-head-income").hidden = !plan.other_amount; // salary only: the total already says it all
  $("plan-head-income").replaceChildren(...(plan.other_amount ? incomeChips(plan) : []));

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
        { "--i": index, title: cat.label },
        el("td", { textContent: item.purpose }),
        el("td", {}, el("span", { className: "badge", style: { background: cat.color }, textContent: cat.label })),
        el("td", {}, el("span", { className: "bank-chip", "--bank": bankColor(item.bank || "Unspecified"), textContent: item.bank || "—" })),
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

// Phones: Edit / Delete as plain text items under three dots.
$("plan-more-btn").addEventListener("click", () =>
  openPopMenu($("plan-more-btn"), [
    { label: "Edit", action: () => openEditor(currentPlan) },
    { label: "Delete", danger: true, action: () => currentPlan && deletePlans([currentPlan.id]) },
  ])
);

// ---------- Profile ----------

const nameDialog = $("name-dialog");
const recoveryDialog = $("recovery-dialog");
const newCodeDialog = $("new-code-dialog");
const forgotDialog = $("forgot-dialog");
const usernameDialog = $("username-dialog");
const passwordDialog = $("password-dialog");
const revealDialog = $("reveal-dialog");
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
  $("profile-fullname").textContent = fullName || user.username;
  $("add-name-btn").hidden = Boolean(fullName);
  $("profile-handle").textContent = "@" + user.username;
  $("pd-created").textContent = new Date(user.created_at).toLocaleDateString("en-IN", { dateStyle: "long" });
  hideRecoveryCode(user.has_recovery_code);
  $("recovery-notice").hidden = user.has_recovery_code;
  setAvatar(user.avatar);
  profileUser = user;
}

let profileUser = null;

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
  const cancel = form.querySelector(".actions [data-close]"); // Add Entry only has the ✕
  if (cancel) cancel.textContent = "Cancel";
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
    $("forgot-submit").textContent = "Find My Account";
  })
);
// Change password: step 1 verifies the recovery code, step 2 (new password) unlocks after that.
let passwordCodeVerified = false;

$("open-password-btn").addEventListener("click", () =>
  openDialog(passwordDialog, (form) => {
    const hasCode = !profileUser || profileUser.has_recovery_code;
    passwordCodeVerified = false;
    form.code.readOnly = false;
    $("pw-no-code").hidden = hasCode;
    $("pw-step1").hidden = !hasCode;
    $("pw-step2").hidden = !hasCode;
    $("pw-step2").disabled = true;
    $("pw-verify-btn").hidden = false;
    $("pw-verified-hint").hidden = true;
    $("pw-submit-btn").hidden = !hasCode;
    $("pw-submit-btn").disabled = true;
  })
);

$("pw-create-code-btn").addEventListener("click", () => {
  passwordDialog.close();
  openRecoveryDialog();
});

async function verifyPasswordCode() {
  const form = passwordForm;
  const button = $("pw-verify-btn");
  setError(form, "");
  if (!form.code.value.trim()) {
    setError(form, "Enter your recovery code.");
    form.code.focus();
    return;
  }
  button.disabled = true;
  button.classList.add("busy");
  try {
    await api("/api/verify-recovery-code", {
      method: "POST",
      body: JSON.stringify({ recovery_code: form.code.value }),
    });
    passwordCodeVerified = true;
    form.code.readOnly = true;
    button.hidden = true;
    $("pw-verified-hint").hidden = false;
    $("pw-step2").disabled = false;
    $("pw-submit-btn").disabled = false;
    form.password.focus();
  } catch (err) {
    setError(form, err.message);
    form.code.select();
  } finally {
    button.disabled = false;
    button.classList.remove("busy");
  }
}

$("pw-verify-btn").addEventListener("click", verifyPasswordCode);

[nameDialog, recoveryDialog, forgotDialog, usernameDialog, passwordDialog, revealDialog, $("account-dialog"), $("entry-dialog"), $("detail-dialog"), $("filter-dialog"), $("bulk-entries-dialog"), $("balances-dialog")].forEach((dialog) => {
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

// ---------- Recovery code: eye button on the profile tile ----------
// Eye -> password prompt -> the code replaces "Saved" in the tile and the eye makes way for a copy icon.
// Opening the profile again shows "Saved" with the eye again.
const EYE_ON_SVG = EYE_SVG;
const COPY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
let recoveryVisible = false;
let copyResetTimer;

function hideRecoveryCode(hasCode = Boolean(profileUser && profileUser.has_recovery_code)) {
  recoveryVisible = false;
  const text = $("pd-recovery");
  text.textContent = hasCode ? "✓ Saved" : "Not created";
  text.classList.remove("code");
  const eye = $("recovery-eye");
  eye.hidden = !hasCode;
  eye.innerHTML = EYE_ON_SVG;
  eye.title = "Show Recovery Code";
  eye.setAttribute("aria-label", eye.title);
  const copy = $("recovery-copy");
  copy.hidden = true; // only while the code is shown
  clearTimeout(copyResetTimer);
  copy.innerHTML = COPY_SVG;
  copy.classList.remove("copied");
}

$("recovery-eye").addEventListener("click", () => {
  if (recoveryVisible) hideRecoveryCode();
  else openDialog(revealDialog);
});

async function copyRecoveryCode() {
  const copy = $("recovery-copy");
  try {
    await navigator.clipboard.writeText($("pd-recovery").textContent);
    toast("Recovery code copied.");
    copy.innerHTML = CHECK_SVG; // brief tick on the button
    copy.classList.add("copied");
    clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      copy.innerHTML = COPY_SVG;
      copy.classList.remove("copied");
    }, 1500);
  } catch {
    toast("Couldn't copy. Select the code and copy it manually.");
  }
}

$("recovery-copy").addEventListener("click", copyRecoveryCode);

$("reveal-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  try {
    const result = await withBusy(form, () =>
      api("/api/recovery-code", { method: "POST", body: JSON.stringify({ current_password: form.current.value }) })
    );
    revealDialog.close();
    recoveryVisible = true;
    const text = $("pd-recovery");
    text.textContent = result.recovery_code;
    text.classList.add("code");
    $("recovery-eye").hidden = true; // code shown: only the copy icon (hidden again when the profile reloads)
    $("recovery-copy").hidden = false;
  } catch (err) {
    setError(form, err.message);
    form.current.select();
  }
});

$("add-name-btn").addEventListener("click", () => $("open-name-btn").click());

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
      `Income Manager - recovery code\n\nUsername: ${username}\nRecovery code: ${code}\n\n` +
      "Keep this file safe. Use it on the login page under \"Forgot password?\" to set a new password.\n";
    const link = el("a", {
      href: URL.createObjectURL(new Blob([text], { type: "text/plain" })),
      download: "income-manager-recovery-code.txt",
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
    $("recovery-new-btn").textContent = hasCode ? "Generate New Code" : "Create Code";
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
  submit.textContent = "Set New Password";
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
  // Enter in the recovery code field verifies it first.
  if (!passwordCodeVerified) {
    verifyPasswordCode();
    return;
  }
  if (form.password.value !== form.confirm.value) {
    setError(form, "New passwords do not match.");
    return;
  }
  submitDialog(
    form,
    () =>
      api("/api/change-password", {
        method: "POST",
        body: JSON.stringify({ recovery_code: form.code.value, new_password: form.password.value }),
      }),
    () => "Password updated successfully. Other devices have been logged out."
  );
});

// ---------- Bank accounts ----------
// Bank amounts are rupees with paise (6700.89): always shown with two decimals.
const formatMoney = (value) =>
  "₹" + Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toPaise = (value) => Math.round(Number(value) * 100);

function parseMoney(text) {
  const cleaned = String(text).replace(/[₹,\s]/g, "");
  return /^\d+(\.\d{1,2})?$/.test(cleaned) ? Number(cleaned) : NaN;
}

// A user can have several accounts. Every credit (CR), debit (DR), hold and release is entered
// by hand; the server computes the balances from those entries and refuses anything that would
// make the clear balance negative (no overdraft).
// Available = everything in the account; clear = available - on hold, what can be used right now.

let accounts = [];          // the user's accounts with their balances
let currentAccount = null;  // selected account, with its entries

const ENTRY_TYPES = {
  CR: { label: "Credit", short: "CR", sign: "+", className: "cr" },
  DR: { label: "Debit", short: "DR", sign: "−", className: "dr" },
  HOLD: { label: "Hold", short: "Hold", sign: "", className: "hold" },
  RELEASE: { label: "Release", short: "Release", sign: "", className: "release" },
  TR_OUT: { label: "Transfer out", short: "Transfer out", sign: "−", className: "dr", prefix: "To" },
  TR_IN: { label: "Transfer in", short: "Transfer in", sign: "+", className: "cr", prefix: "From" },
  // Written by the server when old years are deleted: the closing balance carried forward.
  OPENING: { label: "Opening Balance", short: "Opening Balance", sign: "+", className: "opening", locked: true },
  OP_HOLD: { label: "Opening Hold", short: "Opening Hold", sign: "", className: "hold", locked: true },
};

let accountsLoaded = false; // true once the accounts have been fetched for this login
let accountsLoadId = 0;     // only the newest load may render, so a slow old response can't overwrite it

// Switching to Bank Accounts: show what we already have at once (it was prefetched after login),
// so the panel animates in with its content, then refresh it quietly in the background.
function showAccountsSection(accountId) {
  if (accountsLoaded) renderAccounts();
  showPanel("accounts");
  return loadAccounts(accountId || (currentAccount && currentAccount.id));
}

async function openAccounts({ accountId } = {}) {
  closeDrawer();
  await showAccountsSection(accountId);
}

function backToPlans() {
  closeDrawer();
  showPanel(currentPlan ? "plan" : "welcome");
}

async function loadAccounts(selectId, { silent = false } = {}) {
  const loadId = ++accountsLoadId;
  const stale = () => loadId !== accountsLoadId;
  const report = (message) => silent || toast(message);
  let list;
  let detail = null;
  let failed = false;
  try {
    // The list and the selected account's entries are fetched together, not one after the other.
    const [listRes, detailRes] = await Promise.all([
      api("/api/accounts"),
      selectId ? api(`/api/accounts/${selectId}`).catch(() => null) : null,
    ]);
    list = listRes.accounts;
    detail = detailRes;
  } catch (err) {
    if (stale()) return;
    report(err.message);
    failed = true;
    list = accountsLoaded ? accounts : [];
  }
  if (stale()) return;
  const keep = list.find((a) => a.id === selectId) || list[0];
  if (keep && (!detail || detail.id !== keep.id)) {
    try {
      detail = await api(`/api/accounts/${keep.id}`);
    } catch (err) {
      if (stale()) return;
      report(err.message);
      detail = currentAccount && currentAccount.id === keep.id ? currentAccount : null;
    }
    if (stale()) return;
  }
  // Nothing changed since the last render: leave the page alone (no rows blinking in again).
  const unchanged =
    accountsLoaded && JSON.stringify([list, detail]) === JSON.stringify([accounts, keep ? currentAccount : null]);
  accounts = list;
  currentAccount = keep ? detail : null;
  // A failed first load is not "no accounts": the next switch fetches again.
  if (!failed) accountsLoaded = true;
  if (!unchanged) renderAccounts();
}

// Fetch the accounts in the background after login, so the first switch to them is instant.
function prefetchAccounts() {
  if (!accountsLoaded) loadAccounts(null, { silent: true }).catch(() => {});
}

async function selectAccount(id, { quiet = false } = {}) {
  const changed = !currentAccount || currentAccount.id !== id;
  try {
    currentAccount = await api(`/api/accounts/${id}`);
  } catch (err) {
    toast(err.message);
    return;
  }
  if (quiet) return;
  closeDrawer();
  renderAccounts();
  if (changed) replayEnter($("account-detail"));
  // Tablets: the list sits above the card, so bring the chosen account into view.
  if (window.matchMedia("(min-width: 601px) and (max-width: 860px)").matches) {
    $("accounts").scrollIntoView({ block: "start", behavior: reduceMotion.matches ? "auto" : "smooth" });
  }
}

// Left column: one card per account, like the plan cards.
function renderAccountList() {
  const list = $("account-list");
  list.replaceChildren();
  $("accounts-list-empty").hidden = accounts.length > 0;
  const shown = accounts.filter(matchesAccountSearch);
  if (accounts.length && !shown.length) {
    list.append(el("li", { className: "no-match", textContent: "No accounts match your search." }));
  }
  shown.forEach((account) => {
    const selected = Boolean(currentAccount && currentAccount.id === account.id);
    const button = el(
      "button",
      {
        type: "button",
        className: "plan-item account-item" + (selected ? " active" : ""),
        "--bank": bankColor(account.name),
        title: account.name,
        onclick: () => selectAccount(account.id),
      },
      el("span", { className: "account-item-name", textContent: account.name }),
      el("span", { className: "plan-salary", textContent: formatMoney(account.available) }),
      el("span", {
        className: "plan-meta",
        textContent: account.on_hold ? `${formatMoney(account.on_hold)} on hold` : "Available balance",
      })
    );
    if (selected) button.setAttribute("aria-current", "true");
    list.append(el("li", { className: "plan-row" }, button));
  });
}

function renderAccounts() {
  renderAccountList();
  $("accounts-empty").hidden = accounts.length > 0;
  const detail = $("account-detail");
  detail.hidden = !currentAccount;
  if (!currentAccount) return;
  const acc = currentAccount;
  detail.style.setProperty("--bank", bankColor(acc.name));
  $("account-name").textContent = acc.name;
  // Long figures (lakhs, crores) get a smaller font so they fit the tile instead of being cut off.
  [
    ["strip-available", acc.available], ["strip-hold", acc.on_hold], ["strip-clear", acc.clear],
    ["bal-available", acc.available], ["bal-hold", acc.on_hold], ["bal-clear", acc.clear],
    ["head-available", acc.available],
  ].forEach(([id, value]) => {
    const text = formatMoney(value);
    $(id).textContent = text;
    $(id).classList.toggle("long", text.length > 11);
    $(id).classList.toggle("longer", text.length > 14);
  });

  // Clear balance (usable money) after each entry, worked out from the oldest entry forward.
  const CLEAR_CHANGE = { CR: 1, TR_IN: 1, RELEASE: 1, OPENING: 1, DR: -1, TR_OUT: -1, HOLD: -1, OP_HOLD: -1 };
  const balanceAfter = new Map();
  let running = 0;
  [...acc.entries].reverse().forEach((entry) => {
    running += CLEAR_CHANGE[entry.kind] * toPaise(entry.amount); // whole paise: no 0.1 + 0.2 drift
    balanceAfter.set(entry.id, running / 100);
  });

  const body = $("entries-body");
  body.replaceChildren();
  resetFilterForAccount(acc.id);
  const filtering = filterActive();
  const visible = acc.entries.filter((entry) => matchesFilter(entry, entryFilter));
  // Only entries on screen can stay ticked, so nothing hidden is ever deleted.
  const visibleIds = new Set(visible.map((entry) => entry.id));
  selectedEntryIds.forEach((id) => visibleIds.has(id) || selectedEntryIds.delete(id));
  visible.forEach((entry, index) => {
    const type = ENTRY_TYPES[entry.kind];
    const when = new Date(entry.created_at);
    const row = el(
        "tr",
        {
          "--i": Math.min(index, 10), // stagger only the first rows; long histories appear at once
          className: "entry-row",
          tabIndex: 0,
          title: "Show details",
          onclick: () => openEntryDetail(entry, balanceAfter.get(entry.id)),
          onkeydown: (event) => {
            if (event.target !== row) return; // Space on the row's checkbox only ticks it
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openEntryDetail(entry, balanceAfter.get(entry.id));
            }
          },
        },
        el(
          "td",
          { className: "entry-date" },
          el("time", {
            dateTime: entry.created_at,
            textContent: when.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "-"),
          }),
          el("span", { className: "entry-time", textContent: when.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) })
        ),
        // The other account of a transfer is shown in the entry's details (click the row).
        el(
          "td",
          {},
          el("span", { className: "entry-badge " + type.className, textContent: type.label + (type.short !== type.label ? ` (${type.short})` : "") })
        ),
        el(
          "td",
          { className: "num entry-amount " + type.className },
          type.sign + formatMoney(entry.amount),
          el("span", { className: "entry-balance" }, "Bal ", el("span", { textContent: formatMoney(balanceAfter.get(entry.id)) }))
        )
      );
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `${type.label} ${formatMoney(entry.amount)}: show details`);
    if (filtering) row.prepend(entrySelectCell(entry, row));
    body.append(row);
  });
  $("entries-table").hidden = !visible.length;
  $("entries-empty").hidden = visible.length > 0;
  $("entries-empty").textContent = acc.entries.length
    ? "No transactions match these filters."
    : "No transactions yet. Click Add Entry to record a credit.";
  renderActiveFilters(visible.length);
  updateEntrySelection();
}

// Phones: the three balances sit in a popup behind Show Balances in the three-dot menu, so the transactions get the
// screen. Wider screens: on the page, above the transactions.
const balancesDialog = $("balances-dialog");

function placeBalances() {
  if (phoneQuery.matches) balancesDialog.append($("balance-grid"));
  else {
    if (balancesDialog.open) balancesDialog.close();
    document.querySelector(".entries-head").before($("balance-grid"));
  }
}
phoneQuery.addEventListener("change", placeBalances);
placeBalances();

function showBalances() {
  $("balances-title").textContent = currentAccount.name;
  balancesDialog.showModal();
  $("balances-title").focus();
}

// Phones: the account's three-dot menu, instead of the Add Entry and Rename buttons.
$("account-more-btn").addEventListener("click", () =>
  openPopMenu($("account-more-btn"), [
    { label: "Add Entry", icon: PLUS_SVG, action: () => openEntryDialog() },
    { label: "Show Balances", icon: EYE_SVG, action: showBalances },
    { label: "Rename Bank", icon: EDIT_SVG, action: () => openAccountDialog(currentAccount) },
  ])
);

// Add account
const accountDialog = $("account-dialog");
const entryDialog = $("entry-dialog");

// The same popup adds an account and renames one (Rename in the account header).
let renamingAccount = null; // the account being renamed, null when adding

function openAccountDialog(account = null) {
  renamingAccount = account;
  openDialog(accountDialog, (form) => {
    $("account-dialog-title").textContent = account ? "Rename Bank Account" : "Add Bank Account";
    $("account-submit").textContent = account ? "Save" : "Add Account";
    $("account-hint").hidden = Boolean(account);
    if (account) form.name.value = account.name;
  });
}

["add-account-btn", "empty-add-account-btn", "list-add-account-btn"].forEach((id) =>
  $(id).addEventListener("click", () => openAccountDialog())
);
$("rename-account-btn").addEventListener("click", () => openAccountDialog(currentAccount));
$("nav-accounts").addEventListener("click", () => openAccounts());
$("nav-plans").addEventListener("click", backToPlans);

// ---------- Search accounts ----------
// Same search box as My Plans: matches the account name and its available balance.
let accountQuery = "";

function matchesAccountSearch(account) {
  const q = accountQuery.trim().toLowerCase();
  if (!q) return true;
  const amount = formatMoney(account.available);
  return [account.name, amount, amount.replace(/[^0-9]/g, "")].join(" ").toLowerCase().includes(q);
}

function setAccountSearchOpen(open) {
  const input = $("account-search");
  const button = $("account-search-btn");
  $("accounts-head").classList.toggle("searching", open);
  button.setAttribute("aria-expanded", String(open));
  button.title = open ? "Close Search" : "Search Accounts";
  button.setAttribute("aria-label", button.title);
  input.tabIndex = open ? 0 : -1;
  if (open) {
    input.focus({ preventScroll: true });
  } else {
    input.value = "";
    if (accountQuery) {
      accountQuery = "";
      renderAccountList();
    }
  }
}

$("account-search-btn").addEventListener("click", () =>
  setAccountSearchOpen(!$("accounts-head").classList.contains("searching"))
);

$("account-search").addEventListener("input", (event) => {
  accountQuery = event.target.value;
  renderAccountList();
});

$("account-search").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.stopPropagation();
    setAccountSearchOpen(false);
    $("account-search-btn").focus();
  }
});

$("account-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  try {
    const renaming = renamingAccount;
    const account = await withBusy(form, () =>
      api(renaming ? `/api/accounts/${renaming.id}` : "/api/accounts", {
        method: renaming ? "PUT" : "POST",
        body: JSON.stringify({ name: form.name.value.trim() }),
      })
    );
    accountDialog.close();
    closeDrawer();
    toast(renaming ? `Account renamed to “${account.name}”.` : `Account “${account.name}” added.`);
    await loadAccounts(account.id);
  } catch (err) {
    setError(form, err.message);
  }
});

// Manual entries: one "Add Entry" popup; the user picks Credit, Debit, Place Hold or
// Release Hold from four tiles, then enters the amount.
// The same popup edits an existing entry (pencil in Entry Details): type and amount, or only the
// amount for a transfer.
let editingEntry = null; // the entry being edited, null when adding
const isTransferEntry = (entry) => entry.kind === "TR_OUT" || entry.kind === "TR_IN";

function entryHint(kind) {
  if (!currentAccount) return "";
  if (editingEntry) {
    return isTransferEntry(editingEntry)
      ? "Changes the transfer in both accounts and recalculates their balances."
      : "The date stays the same. All balances are recalculated.";
  }
  if (!kind) return "Choose a type above.";
  if (kind === "CR") return `Adds to the available balance (now ${formatMoney(currentAccount.available)}).`;
  if (kind === "DR") return `At most the clear balance: ${formatMoney(currentAccount.clear)}.`;
  if (kind === "HOLD") return `Sets money aside: it leaves the clear balance. At most ${formatMoney(currentAccount.clear)}.`;
  if (kind === "TRANSFER") return `Moves money from ${currentAccount.name} to the account above. At most ${formatMoney(currentAccount.clear)}.`;
  return `Moves money back to the clear balance. At most ${formatMoney(currentAccount.on_hold)} (on hold).`;
}

function openEntryDialog(entry = null) {
  if (!currentAccount) return;
  editingEntry = entry;
  openDialog(entryDialog, (form) => {
    $("entry-dialog-title").textContent = entry ? "Edit Entry" : "Add Entry";
    $("entry-account").textContent = `Account: ${currentAccount.name}`;
    $("entry-kinds").hidden = Boolean(entry) && isTransferEntry(entry);
    // Nothing on hold: Release Hold can't be used yet. (Editing: the server checks the whole history.)
    const release = form.querySelector("[name=kind][value=RELEASE]");
    release.disabled = !entry && currentAccount.on_hold <= 0;
    release.closest(".kind-tile").title = release.disabled ? "Nothing is on hold" : "";
    // Transfer: only with more than one account; the list holds the user's other accounts.
    const others = accounts.filter((a) => a.id !== currentAccount.id);
    $("transfer-tile").hidden = Boolean(entry) || others.length === 0;
    $("transfer-to").replaceChildren(
      ...others.map((a) => el("option", { value: a.id, textContent: `${a.name} (${formatMoney(a.available)})` }))
    );
    $("transfer-to-field").hidden = true;
    $("entry-hint").textContent = entryHint(null);
    if (!entry) return;
    form.amount.value = entry.amount.toLocaleString("en-IN", { maximumFractionDigits: 2 });
    if (isTransferEntry(entry)) {
      const other = entry.counterpart || "a deleted account";
      $("entry-account").textContent = entry.kind === "TR_OUT"
        ? `Transfer: ${currentAccount.name} → ${other}`
        : `Transfer: ${other} → ${currentAccount.name}`;
    } else {
      form.querySelector(`[name=kind][value=${entry.kind}]`).checked = true;
    }
  });
  // Start on the title, not the first tile: a focus ring there looked like Credit was chosen.
  $("entry-dialog-title").focus();
}

$("add-entry-btn").addEventListener("click", () => openEntryDialog());

$("entry-form").addEventListener("change", (event) => {
  if (event.target.name !== "kind") return;
  $("entry-hint").textContent = entryHint(event.target.value);
  $("transfer-to-field").hidden = event.target.value !== "TRANSFER";
});

$("entry-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  const picked = form.querySelector("[name=kind]:checked");
  const editingTransfer = editingEntry && isTransferEntry(editingEntry);
  if (!picked && !editingTransfer) {
    setError(form, "Choose the type of entry.");
    form.querySelector("[name=kind]").focus();
    return;
  }
  const kind = editingTransfer ? editingEntry.kind : picked.value;
  const amount = parseMoney(form.amount.value);
  if (Number.isNaN(amount) || amount <= 0) {
    setError(form, "Enter an amount greater than 0, with at most 2 decimals (e.g. 6700.89).");
    form.amount.focus();
    return;
  }
  if (editingEntry) return submitEntryEdit(form, editingEntry, kind, amount);
  // Same checks as the server, so the message shows without a round trip.
  const limit = ["DR", "HOLD", "TRANSFER"].includes(kind)
    ? currentAccount.clear
    : kind === "RELEASE" ? currentAccount.on_hold : Infinity;
  if (amount > limit) {
    setError(form, kind === "RELEASE"
      ? `Only ${formatMoney(limit)} is on hold.`
      : `That is more than the clear balance (${formatMoney(limit)}).`);
    form.amount.focus();
    return;
  }
  if (kind === "TRANSFER") return submitTransfer(form, amount);
  try {
    const account = await withBusy(form, () =>
      api(`/api/accounts/${currentAccount.id}/entries`, { method: "POST", body: JSON.stringify({ kind, amount }) })
    );
    entryDialog.close();
    currentAccount = account;
    $("entries-scroll").scrollTop = 0; // the new entry is at the top
    const index = accounts.findIndex((a) => a.id === account.id);
    if (index !== -1) accounts[index] = { ...accounts[index], ...account };
    renderAccounts();
    const done = { CR: "Credit added", DR: "Debit added", HOLD: "Amount placed on hold", RELEASE: "Hold released" }[kind];
    toast(`${done}: ${formatMoney(amount)}.`);
  } catch (err) {
    setError(form, err.message);
  }
});

// Save a changed entry. Later balances (and for a transfer the other account) change too, so reload.
async function submitEntryEdit(form, entry, kind, amount) {
  try {
    await withBusy(form, () =>
      api(`/api/accounts/${currentAccount.id}/entries/${entry.id}`, { method: "PUT", body: JSON.stringify({ kind, amount }) })
    );
    entryDialog.close();
    await loadAccounts(currentAccount.id);
    toast(isTransferEntry(entry) ? "Transfer updated in both accounts." : "Entry updated.");
  } catch (err) {
    setError(form, err.message); // refused (e.g. a balance would go below ₹0): nothing was changed
  }
}

// Transfer between two of the user's accounts: both balances change, so reload the list too.
async function submitTransfer(form, amount) {
  const to = accounts.find((a) => a.id === Number(form.to_account.value));
  if (!to) {
    setError(form, "Choose the account to transfer to.");
    return;
  }
  try {
    await withBusy(form, () =>
      api(`/api/accounts/${currentAccount.id}/transfer`, {
        method: "POST",
        body: JSON.stringify({ to_account_id: to.id, amount }),
      })
    );
    entryDialog.close();
    $("entries-scroll").scrollTop = 0;
    await loadAccounts(currentAccount.id);
    toast(`Transferred ${formatMoney(amount)} to ${to.name}.`);
  } catch (err) {
    setError(form, err.message);
  }
}

// ---------- Filter transactions ----------
// Works on the entries already loaded. Dates are local "yyyy-mm-dd" days, like the ones shown in
// the table; either end can be left open. No kinds ticked = every type.
// Credit includes transfers in and Debit includes transfers out.
// Deleting several entries at once is only offered while a filter is on: every row then has a checkbox.
const FILTER_KIND = { TR_IN: "CR", TR_OUT: "DR" };
const emptyFilter = () => ({ from: null, to: null, kinds: [] });
let entryFilter = emptyFilter();
let filterAccountId = null;          // the filter belongs to this account
const selectedEntryIds = new Set();  // entries ticked for deletion

const isoDay = (date) =>
  [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
const showDay = (iso) => iso.split("-").reverse().join("-"); // dd-mm-yyyy
const filterSet = (filter) => Boolean(filter.from || filter.to || filter.kinds.length);
const filterActive = () => filterSet(entryFilter);

function matchesFilter(entry, filter) {
  const day = isoDay(new Date(entry.created_at));
  return (!filter.from || day >= filter.from) && (!filter.to || day <= filter.to) &&
    (!filter.kinds.length || filter.kinds.includes(FILTER_KIND[entry.kind] || entry.kind));
}

function clearEntryFilter() {
  entryFilter = emptyFilter();
  selectedEntryIds.clear();
}

// Another account was opened: start without a filter or ticked entries.
function resetFilterForAccount(accountId) {
  if (filterAccountId !== accountId) clearEntryFilter();
  filterAccountId = accountId;
}

function applyFilter(filter) {
  entryFilter = filter;
  selectedEntryIds.clear();
  $("entries-scroll").scrollTop = 0;
  renderAccounts();
}

function periodText({ from, to }) {
  if (from && to) return from === to ? showDay(from) : `${showDay(from)} to ${showDay(to)}`;
  return from ? `From ${showDay(from)}` : `Until ${showDay(to)}`;
}

// Line under "Transactions": one removable chip per filter, the number of matches, Clear All.
function renderActiveFilters(shown) {
  const on = filterActive();
  const button = $("entries-filter-btn");
  button.hidden = !currentAccount.entries.length && !on;
  button.classList.toggle("on", on);
  const box = $("active-filters");
  box.hidden = !on;
  box.replaceChildren();
  if (!on) return;
  const chip = (text, filter) => {
    const node = el("button", {
      type: "button",
      className: "active-filter",
      title: "Remove Filter",
      onclick: () => {
        applyFilter(filter);
        button.focus({ preventScroll: true }); // the chip is gone
      },
    }, text, el("span", { textContent: "✕" }));
    node.setAttribute("aria-label", `Remove filter: ${text}`);
    box.append(node);
  };
  if (entryFilter.from || entryFilter.to) chip(periodText(entryFilter), { ...entryFilter, from: null, to: null });
  entryFilter.kinds.forEach((kind) =>
    chip(ENTRY_TYPES[kind].label, { ...entryFilter, kinds: entryFilter.kinds.filter((k) => k !== kind) })
  );
  box.append(
    el("span", { className: "active-filters-count", textContent: `${shown} of ${currentAccount.entries.length}` }),
    el("button", {
      type: "button",
      className: "link-btn",
      textContent: "Clear All",
      onclick: () => {
        applyFilter(emptyFilter());
        button.focus({ preventScroll: true });
      },
    })
  );
}

// ---------- Filter popup ----------
const filterDialog = $("filter-dialog");
let draft = emptyFilter();  // what is picked in the popup, until Show is clicked
let pickingEnd = "from";    // the date the next click on the calendar sets
let calMonth = new Date();  // first day of the month on screen
let calFocus = null;        // the day arrow keys start from
let entryDays = new Set();  // days with transactions: a dot in the calendar

function presetRange(name) {
  const now = new Date();
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const [from, to] = {
    today: [now, now],
    week: [new Date(y, m, d - 6), now],
    month: [new Date(y, m, 1), now],
    "last-month": [new Date(y, m - 1, 1), new Date(y, m, 0)],
    year: [new Date(y, 0, 1), now],
  }[name];
  return { from: isoDay(from), to: isoDay(to) };
}

const monthOf = (iso) => {
  const [y, m] = iso.split("-").map(Number);
  return new Date(y, m - 1, 1);
};

function renderFilterDialog() {
  ["from", "to"].forEach((end) => {
    const text = $(`filter-${end}-text`);
    const name = end === "from" ? "From" : "To"; // the placeholder until a date is picked
    text.textContent = draft[end] ? showDay(draft[end]) : name;
    text.classList.toggle("unset", !draft[end]);
    $(`filter-${end}`).setAttribute("aria-label", `${name}: ${draft[end] ? showDay(draft[end]) : "any date"}`);
    $(`filter-${end}`).setAttribute("aria-pressed", String(pickingEnd === end));
    $(`filter-${end}-clear`).hidden = !draft[end];
  });
  $("filter-presets").querySelectorAll("button").forEach((btn) => {
    const range = presetRange(btn.dataset.preset);
    btn.setAttribute("aria-pressed", String(range.from === draft.from && range.to === draft.to));
  });
  $("filter-kinds").querySelectorAll("button").forEach((btn) =>
    btn.setAttribute("aria-pressed", String(draft.kinds.includes(btn.dataset.kind)))
  );
  const count = currentAccount.entries.filter((entry) => matchesFilter(entry, draft)).length;
  $("filter-apply").textContent = filterSet(draft)
    ? `Show ${count} Transaction${count === 1 ? "" : "s"}`
    : "Show All Transactions";
  $("filter-reset").disabled = !filterSet(draft);
  renderCalendar();
}

function renderCalendar() {
  const [y, m] = [calMonth.getFullYear(), calMonth.getMonth()];
  const today = todayISO();
  const thisMonth = monthOf(today);
  $("cal-title").textContent = calMonth.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  $("cal-next").disabled = calMonth >= thisMonth; // entries are never in the future
  $("cal-next-year").disabled = calMonth >= thisMonth;
  const count = new Date(y, m + 1, 0).getDate();
  const days = Array.from({ length: count }, (_, i) => isoDay(new Date(y, m, i + 1)));
  // One day can be reached with Tab; the arrow keys move from there.
  const tabStop = [calFocus, draft[pickingEnd], today].find((day) => days.includes(day)) || days[0];
  $("cal-days").replaceChildren(
    ...days.map((day, i) => {
      const button = el("button", {
        type: "button",
        className: "cal-day" + (day === today ? " today" : "") + (entryDays.has(day) ? " has-entries" : ""),
        textContent: i + 1,
        disabled: day > today,
        tabIndex: day === tabStop ? 0 : -1,
      });
      button.dataset.day = day;
      const long = new Date(y, m, i + 1).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      button.setAttribute("aria-label", long + (entryDays.has(day) ? ", has transactions" : ""));
      button.setAttribute("aria-pressed", String(day === draft.from || day === draft.to));
      if (day === today) button.setAttribute("aria-current", "date");
      if (i === 0) button.style.gridColumnStart = ((new Date(y, m, 1).getDay() + 6) % 7) + 1; // Monday first
      return button;
    })
  );
  paintRange();
}

// Colour the chosen range. While the To date is being picked, `hover` previews it.
function paintRange(hover = null) {
  const from = draft.from;
  const to = pickingEnd === "to" && from && !draft.to && hover >= from ? hover : draft.to;
  $("cal-days").querySelectorAll(".cal-day").forEach((btn) => {
    const day = btn.dataset.day;
    btn.classList.toggle("range-start", day === from || (!from && day === to));
    btn.classList.toggle("range-end", day === to || (!to && day === from));
    btn.classList.toggle("in-range", Boolean(from && to && day > from && day < to));
  });
}

function pickDay(day) {
  if (pickingEnd === "from") {
    draft.from = day;
    if (draft.to && draft.to < day) draft.to = null;
    pickingEnd = "to";
  } else if (draft.from && day < draft.from) {
    draft.from = day; // before the start: take it as a new start
    draft.to = null;
  } else {
    draft.to = day;
    pickingEnd = "from";
  }
  calFocus = day;
  renderFilterDialog();
  focusDay(day);
}

function focusDay(day) {
  const button = $("cal-days").querySelector(`[data-day="${day}"]`);
  if (button) button.focus();
}

function openFilterDialog() {
  if (!currentAccount) return;
  draft = { ...entryFilter, kinds: [...entryFilter.kinds] };
  pickingEnd = "from";
  calFocus = null;
  calMonth = monthOf(draft.to || draft.from || todayISO());
  entryDays = new Set(currentAccount.entries.map((entry) => isoDay(new Date(entry.created_at))));
  renderFilterDialog();
  filterDialog.showModal();
  $("filter-title").focus();
}

$("entries-filter-btn").addEventListener("click", openFilterDialog);

$("filter-presets").addEventListener("click", (event) => {
  const button = event.target.closest("[data-preset]");
  if (!button) return;
  const on = button.getAttribute("aria-pressed") === "true"; // second click takes it off again
  Object.assign(draft, on ? { from: null, to: null } : presetRange(button.dataset.preset));
  pickingEnd = "from";
  calFocus = null;
  if (draft.to) calMonth = monthOf(draft.to);
  renderFilterDialog();
});

$("filter-kinds").addEventListener("click", (event) => {
  const button = event.target.closest("[data-kind]");
  if (!button) return;
  const kind = button.dataset.kind;
  draft.kinds = draft.kinds.includes(kind) ? draft.kinds.filter((k) => k !== kind) : [...draft.kinds, kind];
  renderFilterDialog();
});

["from", "to"].forEach((end) => {
  $(`filter-${end}`).addEventListener("click", () => {
    pickingEnd = end;
    calFocus = null;
    if (draft[end]) calMonth = monthOf(draft[end]);
    renderFilterDialog();
  });
  $(`filter-${end}-clear`).addEventListener("click", () => {
    draft[end] = null;
    pickingEnd = end;
    renderFilterDialog();
    $(`filter-${end}`).focus();
  });
});

function turnCalendar(months) {
  const target = new Date(calMonth.getFullYear(), calMonth.getMonth() + months, 1);
  const last = monthOf(todayISO());
  calMonth = target > last ? last : target;
  calFocus = null;
  renderCalendar();
}

$("cal-prev").addEventListener("click", () => turnCalendar(-1));
$("cal-next").addEventListener("click", () => turnCalendar(1));
$("cal-prev-year").addEventListener("click", () => turnCalendar(-12));
$("cal-next-year").addEventListener("click", () => turnCalendar(12));

$("cal-days").addEventListener("click", (event) => {
  const button = event.target.closest(".cal-day");
  if (button) pickDay(button.dataset.day);
});
$("cal-days").addEventListener("pointerover", (event) => {
  const button = event.target.closest(".cal-day");
  if (button && !button.disabled && event.pointerType === "mouse") paintRange(button.dataset.day);
});
$("cal-days").addEventListener("pointerleave", () => paintRange());
$("cal-days").addEventListener("keydown", (event) => {
  const button = event.target.closest(".cal-day");
  if (!button) return;
  const [y, m, d] = button.dataset.day.split("-").map(Number);
  const lastDay = (month) => new Date(y, month, 0).getDate(); // month: 1 = January
  const target = {
    ArrowLeft: () => new Date(y, m - 1, d - 1),
    ArrowRight: () => new Date(y, m - 1, d + 1),
    ArrowUp: () => new Date(y, m - 1, d - 7),
    ArrowDown: () => new Date(y, m - 1, d + 7),
    Home: () => new Date(y, m - 1, 1),
    End: () => new Date(y, m, 0),
    PageUp: () => new Date(y, m - 2, Math.min(d, lastDay(m - 1))),
    PageDown: () => new Date(y, m, Math.min(d, lastDay(m + 1))),
  }[event.key];
  if (!target) return;
  event.preventDefault();
  const day = isoDay(target());
  calFocus = day > todayISO() ? todayISO() : day;
  calMonth = monthOf(calFocus);
  renderCalendar();
  focusDay(calFocus);
  paintRange(calFocus);
});

$("filter-reset").addEventListener("click", () => {
  draft = emptyFilter();
  pickingEnd = "from";
  renderFilterDialog();
  $("filter-title").focus();
});

$("filter-form").addEventListener("submit", (event) => {
  event.preventDefault();
  filterDialog.close();
  applyFilter(draft);
});

// ---------- Select and delete filtered transactions ----------
function entrySelectCell(entry, row) {
  if (ENTRY_TYPES[entry.kind].locked) return el("td", { className: "select-cell" }); // can't be deleted
  const box = el("input", { type: "checkbox", className: "plan-check", checked: selectedEntryIds.has(entry.id) });
  box.setAttribute("aria-label", `Select ${ENTRY_TYPES[entry.kind].label} ${formatMoney(entry.amount)}, ${showDay(isoDay(new Date(entry.created_at)))}`);
  box.addEventListener("change", () => {
    if (box.checked) selectedEntryIds.add(entry.id);
    else selectedEntryIds.delete(entry.id);
    updateEntrySelection();
  });
  row.dataset.entryId = entry.id;
  // Ticking must not open the entry's details.
  return el("td", { className: "select-cell", onclick: (event) => event.stopPropagation() }, el("label", {}, box));
}

function updateEntrySelection() {
  const rows = [...$("entries-body").querySelectorAll(".entry-row[data-entry-id]")];
  rows.forEach((row) => {
    const on = selectedEntryIds.has(Number(row.dataset.entryId));
    row.classList.toggle("checked", on);
    row.querySelector(".plan-check").checked = on;
  });
  const count = selectedEntryIds.size;
  $("entries-select-head").hidden = !filterActive();
  $("entries-select-all").checked = count > 0 && count === rows.length;
  $("entries-select-all").indeterminate = count > 0 && count < rows.length;
  const button = $("entries-delete-btn");
  button.hidden = count === 0;
  button.title = `Delete (${count})`; // phones show only the icon
  button.setAttribute("aria-label", button.title);
  $("entries-delete-label").textContent = button.title;
}

$("entries-select-all").addEventListener("change", (event) => {
  selectedEntryIds.clear();
  if (event.target.checked) {
    $("entries-body").querySelectorAll(".entry-row[data-entry-id]").forEach((row) => selectedEntryIds.add(Number(row.dataset.entryId)));
  }
  updateEntrySelection();
});

const bulkEntriesDialog = $("bulk-entries-dialog");
const selectedEntries = () => currentAccount.entries.filter((entry) => selectedEntryIds.has(entry.id));

$("entries-delete-btn").addEventListener("click", () => {
  const picked = selectedEntries();
  if (!filterActive() || !picked.length) return;
  setError($("bulk-entries-form"), "");
  $("bulk-entries-title").textContent = picked.length === 1 ? "Delete 1 Transaction?" : `Delete ${picked.length} Transactions?`;
  $("bulk-entries-summary").replaceChildren(
    ...Object.entries(ENTRY_TYPES).flatMap(([kind, type]) => {
      const entries = picked.filter((entry) => entry.kind === kind);
      if (!entries.length) return [];
      const total = entries.reduce((sum, entry) => sum + toPaise(entry.amount), 0) / 100;
      return el("li", {},
        el("span", { className: "entry-badge " + type.className, textContent: `${entries.length} × ${type.label}` }),
        el("strong", { className: "entry-amount " + type.className, textContent: type.sign + formatMoney(total) }));
    })
  );
  const transfers = picked.some((entry) => entry.kind === "TR_OUT" || entry.kind === "TR_IN");
  $("bulk-entries-warning").textContent =
    (transfers ? "Transfers are deleted from both accounts. " : "") + "The balances are recalculated. This can't be undone.";
  bulkEntriesDialog.showModal();
  $("bulk-entries-title").focus();
});

$("bulk-entries-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const ids = selectedEntries().map((entry) => entry.id);
  if (!ids.length) return bulkEntriesDialog.close();
  setError(form, "");
  try {
    await withBusy(form, () =>
      api(`/api/accounts/${currentAccount.id}/entries/delete`, { method: "POST", body: JSON.stringify({ ids }) })
    );
    bulkEntriesDialog.close();
    selectedEntryIds.clear();
    updateEntrySelection();
    await loadAccounts(currentAccount.id);
    toast(ids.length === 1 ? "Transaction deleted." : `Deleted ${ids.length} transactions.`);
  } catch (err) {
    setError(form, err.message); // refused: nothing was deleted
  }
});

// ---------- Entry details / delete ----------
// Click a transaction: everything about it, and Delete Entry. The first click on Delete
// explains what will happen; the second deletes. A transfer is deleted from both accounts.
const detailDialog = $("detail-dialog");
let detailEntry = null;
let deleteArmed = false;

// Two Delete buttons: the bottom one (laptop) and a trash icon in the header (phone). Keep them
// in step; returns the one on screen, to focus.
function setDeleteButtons(armed) {
  const label = armed ? "Yes, Delete" : "Delete Entry";
  const head = $("detail-delete-head");
  $("detail-delete").textContent = label;
  head.setAttribute("aria-label", label);
  head.title = label;
  const buttons = [$("detail-delete"), head];
  buttons.forEach((btn) => {
    btn.classList.toggle("btn-danger", armed);
    btn.classList.toggle("btn-danger-ghost", !armed);
  });
  return buttons.find((btn) => btn.offsetParent !== null) || buttons[0];
}

function openEntryDetail(entry, balance) {
  detailEntry = entry;
  deleteArmed = false;
  const type = ENTRY_TYPES[entry.kind];
  const form = $("detail-form");
  const when = new Date(entry.created_at);
  setError(form, "");
  $("detail-warning").hidden = true;
  setDeleteButtons(false);

  // The opening balance can't be edited or deleted.
  [$("detail-edit"), $("detail-delete"), $("detail-delete-head")].forEach((btn) => (btn.hidden = Boolean(type.locked)));

  $("detail-badge").className = "entry-badge " + type.className;
  $("detail-badge").textContent = type.label + (type.short !== type.label ? ` (${type.short})` : "");
  $("detail-type").className = "detail-type entry-amount " + type.className;
  $("detail-type").textContent = type.label;
  $("detail-amount").className ="detail-amount entry-amount " + type.className;
  $("detail-amount").textContent = type.sign + formatMoney(entry.amount);

  // "December 29, 2026 • 09:40 AM"
  const dateTime =
    when.toLocaleDateString("en-US", { month: "long", day: "2-digit", year: "numeric" }) + " • " +
    when.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
  const rows = [
    ["Account", currentAccount.name],
    ["Date & Time", dateTime],
    ["Clear Balance After", formatMoney(balance)],
  ];
  if (type.locked) {
    const year = Number(when.toLocaleDateString("en-US", { year: "numeric", timeZone: "Asia/Kolkata" })) - 1;
    rows.splice(1, 0, ["Carried Forward", `Closing ${entry.kind === "OP_HOLD" ? "amount on hold" : "balance"} of 31 December ${year}`]);
  }
  if (type.prefix) {
    const other = entry.counterpart || "A deleted account";
    const isOut = type.prefix === "To";
    if (phoneQuery.matches) {
      // Phones: [From] [To] side by side, in the direction the money moved.
      const [from, to] = isOut ? [currentAccount.name, other] : [other, currentAccount.name];
      rows.splice(0, 1, ["From", from], ["To", to]);
    } else {
      rows.splice(1, 0, [isOut ? "Transferred To" : "Received From", other]);
    }
  }
  $("detail-list").replaceChildren(
    ...rows.map(([label, value]) =>
      el("div", { className: label === "From" || label === "To" ? "" : "wide" },
        el("dt", { textContent: label }),
        el("dd", { textContent: value }))
    )
  );
  detailDialog.showModal();
  $("detail-title").focus();
}

$("detail-edit").addEventListener("click", () => {
  detailDialog.close();
  openEntryDialog(detailEntry);
});

$("detail-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const entry = detailEntry;
  if (!entry) return;
  const isTransfer = isTransferEntry(entry);
  if (!deleteArmed) {
    deleteArmed = true;
    const warning = $("detail-warning");
    warning.textContent = isTransfer
      ? `This deletes the transfer from both accounts: this entry and the matching “${entry.kind === "TR_OUT" ? "Transfer in" : "Transfer out"}” entry in ${entry.counterpart || "the other account"}. Both balances are recalculated. This can't be undone.`
      : "This deletes the entry and recalculates the balances. This can't be undone.";
    warning.hidden = false;
    setDeleteButtons(true).focus();
    return;
  }
  setError(form, "");
  try {
    await withBusy(form, () => api(`/api/accounts/${currentAccount.id}/entries/${entry.id}`, { method: "DELETE" }));
    detailDialog.close();
    await loadAccounts(currentAccount.id);
    toast(isTransfer ? "Transfer deleted from both accounts." : "Entry deleted.");
  } catch (err) {
    // Refused (e.g. a balance would go below ₹0): show why, and go back to the first step.
    deleteArmed = false;
    $("detail-warning").hidden = true;
    setDeleteButtons(false);
    setError(form, err.message);
  }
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
  const handle = row.querySelector(".drag-handle");
  handle.addEventListener("pointerdown", (event) => startRowDrag(event, row));
  handle.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    if (rowsBox.classList.contains("sorting")) return;
    const rows = [...rowsBox.children];
    const from = rows.indexOf(row);
    const to = from + (event.key === "ArrowUp" ? -1 : 1);
    if (to < 0 || to >= rows.length) return;
    moveRow(row, to);
    handle.focus(); // moving the element drops its focus
    row.scrollIntoView({ block: "nearest" });
  });
  rowsBox.append(row);
  return row;
}

// Put a line at position `to`, with every line gliding from where it is on screen now.
function moveRow(row, to) {
  const rows = [...rowsBox.children];
  const from = rows.indexOf(row);
  const before = rows.map((r) => r.getBoundingClientRect().top);
  rowsBox.classList.remove("sorting");
  row.classList.remove("dragging");
  rows.forEach((r) => {
    r.style.transform = "";
    r.classList.add("settled");
  });
  if (to !== from) rowsBox.insertBefore(row, to > from ? rows[to].nextSibling : rows[to]);
  if (reduceMotion.matches) return;
  rows.forEach((r, i) => {
    const shift = before[i] - r.getBoundingClientRect().top;
    if (Math.abs(shift) < 1) return;
    r.animate([{ transform: `translateY(${shift}px)` }, { transform: "none" }], { duration: 180, easing: "ease-out" });
  });
}

// Drag a line by its grip (mouse, pen or finger). The page order only changes on release;
// until then the other lines just slide aside to show where the line will land.
function startRowDrag(event, row) {
  const rows = [...rowsBox.children];
  if (event.button !== 0 || !event.isPrimary || rows.length < 2) return;
  if (rowsBox.classList.contains("sorting") || rowsBox.querySelector(".removing")) return;
  event.preventDefault(); // no text selection
  const handle = event.currentTarget;
  handle.focus({ preventScroll: true });
  handle.setPointerCapture(event.pointerId);

  const scroller = rowsBox.closest(".editor-body");
  rows.forEach((r) => r.classList.add("settled"));
  // Positions inside the list, so scrolling during the drag doesn't matter.
  const listTop = () => rowsBox.getBoundingClientRect().top;
  const origin = listTop();
  const boxes = rows.map((r) => {
    const { top, height } = r.getBoundingClientRect();
    return { top: top - origin, height };
  });
  const from = rows.indexOf(row);
  const own = boxes[from];
  const step = own.height + (parseFloat(getComputedStyle(rowsBox).rowGap) || 0);
  const last = boxes[boxes.length - 1];
  const maxTop = last.top + last.height - own.height;
  const grab = event.clientY - origin - own.top; // where on the line it was grabbed
  let pointerY = event.clientY;
  let to = from;
  let frame = 0;

  rowsBox.classList.add("sorting");
  row.classList.add("dragging");

  function update() {
    const top = Math.min(Math.max(pointerY - listTop() - grab, 0), maxTop);
    row.style.transform = `translateY(${top - own.top}px)`;
    to = from;
    rows.forEach((r, i) => {
      if (i === from) return;
      const middle = boxes[i].top + boxes[i].height / 2;
      let shift = 0;
      if (i < from && top < middle) {
        shift = step;
        to -= 1;
      } else if (i > from && top + own.height > middle) {
        shift = -step;
        to += 1;
      }
      r.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  }

  // Near the top or bottom edge of the editor: keep scrolling while the line is held there.
  function tick() {
    const view = scroller.getBoundingClientRect();
    const edge = 56;
    // Only towards the edge it is moved to: a grip that already sits near an edge can be held still.
    const moved = pointerY - event.clientY;
    let over = 0;
    if (moved > 8) over = Math.max(pointerY - (view.bottom - edge), 0);
    else if (moved < -8) over = Math.min(pointerY - (view.top + edge), 0);
    if (over) scroller.scrollTop += Math.max(-14, Math.min(14, over / 4));
    update();
    frame = requestAnimationFrame(tick);
  }

  function onMove(e) {
    if (e.pointerId === event.pointerId) pointerY = e.clientY;
  }

  function finish(target) {
    cancelAnimationFrame(frame);
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", onUp);
    handle.removeEventListener("lostpointercapture", onCancel);
    document.removeEventListener("keydown", onKey, true);
    moveRow(row, target);
    if (row.isConnected) handle.focus({ preventScroll: true });
  }

  function onUp(e) {
    if (e.pointerId !== event.pointerId) return;
    pointerY = e.clientY;
    update();
    finish(to);
  }

  // Interrupted (e.g. a call comes in) or Esc: the line goes back where it was.
  function onCancel() {
    finish(from);
  }

  function onKey(e) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    finish(from);
  }

  handle.addEventListener("pointermove", onMove);
  handle.addEventListener("pointerup", onUp);
  handle.addEventListener("lostpointercapture", onCancel);
  document.addEventListener("keydown", onKey, true);
  frame = requestAnimationFrame(tick);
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
  $("editor-title").textContent = plan ? "Edit Plan" : "New Plan";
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

$("new-plan-btn").addEventListener("click", () => {
  closeDrawer();
  openEditor(null);
});
$("welcome-new-btn").addEventListener("click", () => openEditor(null));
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
  // The whole credit must be split: no money left unallocated, none over-allocated.
  if (total !== gross) {
    const diff = gross - total;
    setError(
      editor,
      diff > 0
        ? `${formatINR(diff)} is still unallocated. The lines must add up to ${formatINR(gross)} before the plan can be saved.`
        : `The lines are ${formatINR(-diff)} over the total credit. They must add up to exactly ${formatINR(gross)}.`
    );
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
