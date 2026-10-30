// Contribution categories and their display colours (see CSS variables).
const CATEGORIES = {
  fixed: { label: "Fixed Savings", color: "var(--fixed)" },
  investment: { label: "Investment", color: "var(--investment)" },
  savings: { label: "Savings", color: "var(--savings)" },
  consumption: { label: "Consumption", color: "var(--consumption)" },
  buffer: { label: "Buffer", color: "var(--buffer)" },
};

// Predefined salary splits. Add new salaries (e.g. 20800, 24800) here.
const SALARY_PLANS = {
  14800: [
    { purpose: "Fixed Savings", category: "fixed", bank: "HDFC Bank", amount: 5000 },
    { purpose: "Mutual Fund SIP", category: "investment", bank: "HDFC Bank", amount: 3000 },
    { purpose: "Bus Pass (withdrawal)", category: "consumption", bank: "Cash", amount: 1000 },
    { purpose: "PPF", category: "investment", bank: "SBI Bank", amount: 100 },
    { purpose: "Emergency Savings", category: "savings", bank: "SBI Bank", amount: 1000 },
    { purpose: "Consumption", category: "consumption", bank: "Jio Payments Bank", amount: 1500 },
    { purpose: "Emergency Consumption Buffer", category: "buffer", bank: "ICICI Bank", amount: 3200 },
  ],

  20800: [
    { purpose: "Fixed Savings", category: "fixed", bank: "HDFC Bank", amount: 10000 },
    { purpose: "Mutual Fund SIP", category: "investment", bank: "HDFC Bank", amount: 5000 },
    { purpose: "Bus Pass (withdrawal)", category: "consumption", bank: "Cash", amount: 1000 },
    { purpose: "PPF", category: "investment", bank: "SBI Bank", amount: 500 },
    { purpose: "Emergency Savings", category: "savings", bank: "SBI Bank", amount: 1000 },
    { purpose: "Consumption", category: "consumption", bank: "Jio Payments Bank", amount: 1500 },
    { purpose: "Emergency Consumption Buffer", category: "buffer", bank: "ICICI Bank", amount: 1800 },
  ],

  24800: [
    { purpose: "Fixed Savings", category: "fixed", bank: "HDFC Bank", amount: 10000 },
    { purpose: "Mutual Fund SIP", category: "investment", bank: "HDFC Bank", amount: 7000 },
    { purpose: "Bus Pass (withdrawal)", category: "consumption", bank: "Cash", amount: 1000 },
    { purpose: "PPF", category: "investment", bank: "SBI Bank", amount: 1000 },
    { purpose: "Emergency Savings", category: "savings", bank: "SBI Bank", amount: 2000 },
    { purpose: "Consumption", category: "consumption", bank: "Jio Payments Bank", amount: 1500 },
    { purpose: "Emergency Consumption Buffer", category: "buffer", bank: "ICICI Bank", amount: 2300 },
  ],

  29800: [
    { purpose: "Fixed Savings", category: "fixed", bank: "HDFC Bank", amount: 10000 },
    { purpose: "Mutual Fund SIP", category: "investment", bank: "HDFC Bank", amount: 10000 },
    { purpose: "Bus Pass (withdrawal)", category: "consumption", bank: "Cash", amount: 1000 },
    { purpose: "PPF", category: "investment", bank: "SBI Bank", amount: 1000 },
    { purpose: "Emergency Savings", category: "savings", bank: "SBI Bank", amount: 3000 },
    { purpose: "Consumption", category: "consumption", bank: "Jio Payments Bank", amount: 2000 },
    { purpose: "Emergency Consumption Buffer", category: "buffer", bank: "ICICI Bank", amount: 2800 },
  ]
};

const form = document.getElementById("salary-form");
const input = document.getElementById("salary-input");
const message = document.getElementById("message");
const results = document.getElementById("results");
const presetList = document.getElementById("preset-list");

const formatINR = (value) => "₹" + value.toLocaleString("en-IN");

function parseAmount(text) {
  const cleaned = text.replace(/[₹,\s]/g, "");
  return /^\d+$/.test(cleaned) ? Number(cleaned) : NaN;
}

function showMessage(text) {
  message.textContent = text;
  message.hidden = false;
  results.hidden = true;
}

function groupBy(plan, key) {
  const totals = {};
  plan.forEach((item) => {
    totals[item[key]] = (totals[item[key]] || 0) + item.amount;
  });
  return totals;
}

function renderTiles(container, totals, total, colorFor) {
  container.innerHTML = "";
  Object.entries(totals).forEach(([name, amount]) => {
    const tile = document.createElement("div");
    tile.className = "tile";
    tile.style.setProperty("--tile-color", colorFor(name));
    tile.innerHTML = `
      <div class="name">${colorFor === categoryColor ? CATEGORIES[name].label : name}</div>
      <div class="amount">${formatINR(amount)}</div>
      <div class="pct">${((amount / total) * 100).toFixed(1)}%</div>
    `;
    container.appendChild(tile);
  });
}

function categoryColor(key) {
  return CATEGORIES[key].color;
}

function render(salary) {
  const plan = SALARY_PLANS[salary];
  const total = plan.reduce((sum, item) => sum + item.amount, 0);

  // Category bar + tiles
  const byCategory = groupBy(plan, "category");
  const bar = document.getElementById("category-bar");
  bar.innerHTML = "";
  Object.entries(byCategory).forEach(([key, amount]) => {
    const segment = document.createElement("span");
    segment.style.width = (amount / total) * 100 + "%";
    segment.style.background = categoryColor(key);
    segment.title = `${CATEGORIES[key].label}: ${formatINR(amount)}`;
    bar.appendChild(segment);
  });
  renderTiles(document.getElementById("category-summary"), byCategory, total, categoryColor);

  // Detailed table
  const body = document.getElementById("breakdown-body");
  body.innerHTML = "";
  plan.forEach((item) => {
    const cat = CATEGORIES[item.category];
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${item.purpose}</td>
      <td><span class="badge" style="background:${cat.color}">${cat.label}</span></td>
      <td>${item.bank}</td>
      <td class="num">${formatINR(item.amount)}</td>
    `;
    body.appendChild(row);
  });
  document.getElementById("breakdown-total").textContent = formatINR(total);

  // Per-bank tiles
  renderTiles(document.getElementById("bank-summary"), groupBy(plan, "bank"), total, () => "var(--accent)");

  message.hidden = true;
  results.hidden = false;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const salary = parseAmount(input.value);

  if (Number.isNaN(salary) || salary <= 0) {
    showMessage("Please enter a valid salary amount.");
    return;
  }
  if (!SALARY_PLANS[salary]) {
    const available = Object.keys(SALARY_PLANS).map((s) => formatINR(Number(s))).join(", ");
    showMessage(`No split is configured for ${formatINR(salary)}. Available: ${available}.`);
    return;
  }
  input.value = salary.toLocaleString("en-IN");
  render(salary);
});

// Quick-select buttons for every configured salary
Object.keys(SALARY_PLANS).forEach((salary) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "preset";
  btn.textContent = formatINR(Number(salary));
  btn.addEventListener("click", () => {
    input.value = salary;
    form.requestSubmit();
  });
  presetList.appendChild(btn);
});
