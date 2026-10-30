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

// ---------- Helpers ----------

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    credentials: "same-origin",
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== "/api/login") {
    showAuth();
  }
  if (!response.ok) {
    const error = new Error(data.error || "Something went wrong. Please try again.");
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

function setSuccess(form, text) {
  const box = form.querySelector(".form-success");
  box.textContent = text || "";
  box.hidden = !text;
}

function switchTab(name) {
  document.querySelector(".tabs").hidden = name === "reset";
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.tab === name));
  $("login-form").hidden = name !== "login";
  $("register-form").hidden = name !== "register";
  $("reset-form").hidden = name !== "reset";
  setSuccess($("login-form"), "");
}

// Show a message on the login screen (after a password reset or an email link).
function loginMessage(text, ok = true) {
  switchTab("login");
  showAuth();
  const form = $("login-form");
  setSuccess(form, ok ? text : "");
  setError(form, ok ? "" : text);
}

document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => switchTab(tab.dataset.tab)));

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  try {
    const user = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: form.username.value, password: form.password.value }),
    });
    form.reset();
    startApp(user.username);
  } catch (err) {
    const lockedUntil = err.data && err.data.locked_until;
    const until = lockedUntil
      ? ` Try again after ${new Date(lockedUntil).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}.`
      : "";
    setError(form, err.message + until);
  }
});

const USERNAME_RULES = "3–30 characters: letters, numbers, dot, dash or underscore.";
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

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  if (form.password.value !== form.confirm.value) {
    setError(form, "Passwords do not match.");
    return;
  }
  try {
    const user = await api("/api/register", {
      method: "POST",
      body: JSON.stringify({
        first_name: form.first_name.value,
        last_name: form.last_name.value,
        email: form.email.value,
        username: form.username.value,
        password: form.password.value,
      }),
    });
    form.reset();
    usernameHint.className = "hint";
    startApp(user.username);
  } catch (err) {
    setError(form, err.message);
  }
});

$("logout-btn").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  plans = [];
  currentPlan = null;
  switchTab("login");
  showAuth();
});

// ---------- App shell ----------

function setUsername(username) {
  currentUsername = username;
  $("user-name").textContent = username;
  $("user-avatar").textContent = $("profile-avatar").textContent = username.charAt(0).toUpperCase();
}

async function startApp(username) {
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

function renderPlanList() {
  const list = $("plan-list");
  list.replaceChildren();
  $("empty-list").hidden = plans.length > 0;

  plans.forEach((plan) => {
    const balanced = plan.allocated === plan.salary;
    const item = el(
      "li",
      {},
      el(
        "button",
        {
          type: "button",
          className: "plan-item" + (currentPlan && currentPlan.id === plan.id ? " active" : ""),
          onclick: () => openPlan(plan.id),
        },
        el("span", { className: "plan-salary", textContent: formatINR(plan.salary) }),
        el("span", {
          className: "plan-meta",
          textContent: (plan.name ? plan.name + " · " : "") + `${plan.item_count} lines`,
        }),
        el("span", {
          className: "dot " + (balanced ? "ok" : "warn"),
          title: balanced ? "Fully allocated" : "Allocation does not match salary",
        })
      )
    );
    list.append(item);
  });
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

$("find-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const salary = parseAmount($("find-input").value);
  if (Number.isNaN(salary) || salary <= 0) {
    toast("Please enter a valid salary amount.");
    return;
  }
  const match = plans.find((plan) => plan.salary === salary);
  if (match) {
    $("find-input").value = "";
    openPlan(match.id);
  } else {
    toast(`No plan for ${formatINR(salary)} yet — fill in the split below to create one.`);
    openEditor(null, salary);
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
    container.append(
      el(
        "div",
        { className: "tile", "--tile-color": colorFor(key), "--i": index },
        el("div", { className: "name", textContent: labelFor(key) }),
        el("div", { className: "amount", textContent: formatINR(amount) }),
        el("div", { className: "pct", textContent: total ? ((amount / total) * 100).toFixed(1) + "%" : "0%" })
      )
    );
  });
}

function renderPlan(plan) {
  const items = plan.items;
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  const left = plan.salary - total;

  $("plan-title").textContent = formatINR(plan.salary);
  $("plan-name").textContent = plan.name || "Salary plan";
  $("stat-salary").textContent = formatINR(plan.salary);
  $("stat-allocated").textContent = formatINR(total);
  $("stat-left-label").textContent = left < 0 ? "Over-allocated" : "Unallocated";
  $("stat-left").textContent = formatINR(Math.abs(left));
  $("stat-left").className = left === 0 ? "ok" : "warn";

  // Category bar + tiles
  const byCategory = groupBy(items, "category");
  const bar = $("category-bar");
  bar.replaceChildren();
  Object.entries(byCategory).forEach(([key, amount]) => {
    bar.append(
      el("span", {
        style: { width: (total ? (amount / total) * 100 : 0) + "%", background: CATEGORIES[key].color },
        title: `${CATEGORIES[key].label}: ${formatINR(amount)}`,
      })
    );
  });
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
  renderTiles($("bank-summary"), byBank, total, (k) => k, () => "var(--accent)");
}

$("edit-btn").addEventListener("click", () => openEditor(currentPlan));

$("delete-btn").addEventListener("click", async () => {
  if (!currentPlan || !confirm(`Delete the plan for ${formatINR(currentPlan.salary)}? This cannot be undone.`)) return;
  try {
    await api(`/api/plans/${currentPlan.id}`, { method: "DELETE" });
    toast("Plan deleted.");
    currentPlan = null;
    showPanel("welcome");
    await loadPlans();
  } catch (err) {
    toast(err.message);
  }
});

// ---------- Profile ----------

const nameDialog = $("name-dialog");
const emailDialog = $("email-dialog");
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
  $("pd-username").textContent = user.username;
  $("pd-email").textContent = user.email || "Not set";
  const status = $("pd-email-status");
  status.textContent = !user.email ? "" : user.email_verified ? "✓ Confirmed" : "Not confirmed";
  status.className = "status " + (user.email_verified ? "ok" : "warn");
  status.hidden = !user.email;
  profileUser = user;
  renderEmailNotice(user);
  $("pd-created").textContent = new Date(user.created_at).toLocaleDateString("en-IN", { dateStyle: "long" });
  $("pd-plans").textContent = user.plan_count;
}

let profileUser = null;

function renderEmailNotice(user) {
  const notice = $("email-notice");
  const button = $("email-notice-btn");
  notice.hidden = Boolean(user.email && user.email_verified);
  if (!user.email) {
    $("email-notice-text").textContent = "Add an email address so you can reset your password if you ever forget it.";
    button.textContent = "Add email";
  } else if (!user.email_verified) {
    $("email-notice-text").textContent = `Confirm your email: we sent a link to ${user.email}. Only a confirmed email can reset your password.`;
    button.textContent = "Resend email";
  }
}

$("email-notice-btn").addEventListener("click", async () => {
  if (!profileUser || !profileUser.email) {
    openDialog(emailDialog);
    return;
  }
  try {
    await api("/api/resend-verification", { method: "POST" });
    toast(`Confirmation email sent to ${profileUser.email}.`);
  } catch (err) {
    toast(err.message);
  }
});

$("profile-btn").addEventListener("click", openProfile);
$("profile-close-btn").addEventListener("click", () => (currentPlan ? showPanel("plan") : showPanel("welcome")));

// Reset a popup to its empty state and open it.
function openDialog(dialog, prefill) {
  const form = dialog.querySelector("form");
  form.reset();
  if (prefill) prefill(form);
  setError(form, "");
  setSuccess(form, "");
  form.querySelector(".fields").disabled = false;
  form.querySelector("[type=submit]").hidden = false;
  form.querySelector(".actions [data-close]").textContent = "Cancel";
  setHint(newUsernameHint, USERNAME_RULES);
  dialog.showModal();
  const first = form.querySelector("input");
  first.focus();
  first.select();
}

// After a successful change: show the message, lock the fields, offer only "Close".
function showDialogSuccess(form, text) {
  setError(form, "");
  setSuccess(form, text);
  form.querySelector(".fields").disabled = true;
  form.querySelector("[type=submit]").hidden = true;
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
$("open-email-btn").addEventListener("click", () => openDialog(emailDialog));
$("open-username-btn").addEventListener("click", () => openDialog(usernameDialog));
$("forgot-btn").addEventListener("click", () =>
  openDialog(forgotDialog, (form) => (form.login.value = $("login-form").username.value.trim()))
);
$("open-password-btn").addEventListener("click", () => openDialog(passwordDialog));

[nameDialog, emailDialog, forgotDialog, usernameDialog, passwordDialog].forEach((dialog) => {
  dialog.querySelectorAll("[data-close]").forEach((btn) => btn.addEventListener("click", () => dialog.close()));
  // Clicking the dimmed backdrop (outside the box) closes the popup.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
});

async function submitDialog(form, request, successText) {
  setError(form, "");
  setSuccess(form, "");
  const submit = form.querySelector("[type=submit]");
  submit.disabled = true;
  try {
    const result = await request();
    showDialogSuccess(form, successText(result));
  } catch (err) {
    setError(form, err.message);
  } finally {
    submit.disabled = false;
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

$("email-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  submitDialog(
    form,
    () =>
      api("/api/change-email", {
        method: "POST",
        body: JSON.stringify({ email: form.email.value.trim(), current_password: form.current.value }),
      }),
    (result) => {
      loadProfile();
      return `Email changed to ${result.email}. We sent a confirmation link there; click it to confirm the address.`;
    }
  );
});

$("forgot-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  submitDialog(
    form,
    () => api("/api/forgot-password", { method: "POST", body: JSON.stringify({ login: form.login.value.trim() }) }),
    (result) => result.message
  );
});

// ---------- Links from emails (?reset=… / ?verify=…) ----------

let resetToken = null;

$("reset-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  setError(form, "");
  if (form.password.value !== form.confirm.value) {
    setError(form, "Passwords do not match.");
    return;
  }
  try {
    await api("/api/reset-password", {
      method: "POST",
      body: JSON.stringify({ token: resetToken, new_password: form.password.value }),
    });
    form.reset();
    resetToken = null;
    loginMessage("Your password has been changed. Log in with your new password.");
  } catch (err) {
    setError(form, err.message);
  }
});

$("reset-back-btn").addEventListener("click", () => {
  resetToken = null;
  switchTab("login");
});

// Read a one-time token from the URL and remove it, so it does not stay in the address bar or history.
function takeUrlToken(name) {
  const params = new URLSearchParams(location.search);
  const token = params.get(name);
  if (token) history.replaceState(null, "", location.pathname);
  return token;
}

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

function updateEditorTotal() {
  const salary = parseAmount(editor.salary.value);
  const total = readRows().reduce((sum, r) => sum + (Number.isNaN(r.amount) ? 0 : r.amount), 0);
  const box = $("editor-total");
  if (Number.isNaN(salary)) {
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
        : `Allocated ${formatINR(total)} of ${formatINR(salary)} — ${formatINR(-left)} over salary`;
  box.className = "editor-total " + (left === 0 ? "ok" : "warn");
}

function openEditor(plan, presetSalary) {
  editingId = plan ? plan.id : null;
  setError(editor, "");
  $("editor-title").textContent = plan ? "Edit plan" : "New plan";
  editor.salary.value = plan ? plan.salary.toLocaleString("en-IN") : presetSalary ? presetSalary.toLocaleString("en-IN") : "";
  editor.name.value = plan ? plan.name : "";
  rowsBox.replaceChildren();
  (plan ? plan.items : [{ purpose: "", category: "fixed", bank: "", amount: "" }]).forEach((item) => addRow(item));
  updateEditorTotal();
  showPanel("editor");
  (presetSalary ? rowsBox.querySelector("input") : editor.salary).focus();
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
  const badRow = items.findIndex((item) => !item.purpose || Number.isNaN(item.amount));
  if (badRow !== -1) {
    setError(editor, `Line ${badRow + 1}: fill in a purpose and a whole-number amount.`);
    return;
  }
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  if (total !== salary && !confirm(`The lines add up to ${formatINR(total)}, not ${formatINR(salary)}. Save anyway?`)) {
    return;
  }

  try {
    const saved = await api(editingId ? `/api/plans/${editingId}` : "/api/plans", {
      method: editingId ? "PUT" : "POST",
      body: JSON.stringify({ salary, name: editor.name.value.trim(), items }),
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
  resetToken = takeUrlToken("reset");
  if (resetToken) {
    switchTab("reset");
    showAuth();
    $("reset-form").password.focus();
    return;
  }

  let notice = null;
  const verifyToken = takeUrlToken("verify");
  if (verifyToken) {
    try {
      await api("/api/verify-email", { method: "POST", body: JSON.stringify({ token: verifyToken }) });
      notice = { text: "Your email address is confirmed. ✓", ok: true };
    } catch (err) {
      notice = { text: err.message, ok: false };
    }
  }

  try {
    const me = await api("/api/me");
    if (me.username) {
      await startApp(me.username);
      if (notice) toast(notice.text);
    } else if (notice) {
      loginMessage(notice.text, notice.ok);
    } else {
      showAuth();
    }
  } catch {
    $("loading").textContent = "Cannot reach the server. Is it running? (python server/app.py)";
  }
})();
