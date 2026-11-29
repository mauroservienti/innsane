// Sales' back office panel: the hotel's nightly rates. Part of Sales,
// deployed with the website.

export const title = "Sales: nightly rates";

const styles = document.createElement("link");
styles.rel = "stylesheet";
styles.href = new URL("panel.css", import.meta.url);
document.head.append(styles);

// Sales composes the rates of the next two weeks on the hotel page.
const shownNights = 14;

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => new Date(`${s}T00:00`);
const addDays = (d, days) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const nightsBetween = (first, last) => Math.round((parse(last) - parse(first)) / 86_400_000) + 1;
const euros = new Intl.NumberFormat(undefined, { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const format = (s) => day.format(parse(s));

export function create(element) {
  element.innerHTML = `
    <div class="fields">
      <label>Rate per night, in euros <input type="number" name="nightlyRate" min="1" step="1" required></label>
      <p class="sales-hint">Every night of the next year gets this rate. Once the hotel is added, you can change the rate of any range of nights.</p>
    </div>`;
  return () => ({ nightlyRate: Number(element.querySelector('[name="nightlyRate"]').value) });
}

export function edit(element, hotel, save) {
  const today = new Date();
  const rates = new Map((hotel.nightlyRates ?? []).map((r) => [r.night, r.rate]));
  const nights = Array.from({ length: shownNights }, (_, i) => iso(addDays(today, i)));

  element.innerHTML = `
    <p class="sales-hint">Pick the first and the last night, and the rate: every night in between gets that rate, replacing the one it has. You can also click two nights below.</p>
    <p class="sales-caption">The next two weeks</p>
    <ol class="sales-nights">
      ${nights.map((night) => `
        <li><button type="button" data-night="${night}">
          <span>${format(night)}</span>
          <strong>${rates.has(night) ? euros.format(rates.get(night)) : "No rate"}</strong>
        </button></li>`).join("")}
    </ol>
    <form>
      <div class="sales-range">
        <label>First night <input type="date" name="first" required min="${iso(today)}" value="${iso(today)}"></label>
        <label>Last night <input type="date" name="last" required min="${iso(today)}" value="${iso(addDays(today, 6))}"></label>
        <label>Rate per night, in euros <input type="number" name="rate" min="1" step="1" required></label>
      </div>
      <p class="sales-summary" aria-live="polite"></p>
      <div class="actions"><span class="saved" role="status"></span> <button type="submit">Set rates</button></div>
    </form>`;

  const form = element.querySelector("form");
  const field = (name) => form.querySelector(`[name="${name}"]`);
  const submit = form.querySelector('button[type="submit"]');
  const saved = form.querySelector(".saved");
  const summary = form.querySelector(".sales-summary");

  // Highlights the picked nights, and says in words what saving does.
  function update() {
    const first = field("first").value;
    const last = field("last").value;
    const rate = Number(field("rate").value);
    const valid = Boolean(first && last && last >= first);
    for (const button of element.querySelectorAll("[data-night]")) {
      button.classList.toggle("picked", valid && button.dataset.night >= first && button.dataset.night <= last);
    }

    submit.disabled = !valid;
    summary.dataset.kind = valid || !first || !last ? "info" : "error";
    if (!first || !last) {
      summary.textContent = "";
    } else if (!valid) {
      summary.textContent = "The last night can't come before the first one.";
    } else {
      const count = nightsBetween(first, last);
      const range = count === 1 ? `the night of ${format(first)}` : `${count} nights, from ${format(first)} to ${format(last)}`;
      summary.textContent = rate > 0
        ? `Sets ${euros.format(rate)} per night for ${range}.`
        : `Sets the rate for ${range}.`;
    }
  }

  // The first click picks a night, the second one ends the range there.
  let start = null;
  element.querySelector(".sales-nights").addEventListener("click", (e) => {
    const night = e.target.closest("[data-night]")?.dataset.night;
    if (!night) {
      return;
    }
    if (start === null) {
      start = night;
      field("first").value = night;
      field("last").value = night;
    } else {
      field("first").value = night < start ? night : start;
      field("last").value = night < start ? start : night;
      start = null;
    }
    update();
  });

  form.addEventListener("input", () => {
    start = null;
    update();
  });
  update();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const first = field("first").value;
    const last = field("last").value;
    const rate = Number(field("rate").value);
    submit.disabled = true;
    saved.dataset.kind = "info";
    saved.textContent = "Saving…";
    // Sales sets rates from the first night until the check-out day, excluded.
    const error = await save({ from: first, until: iso(addDays(parse(last), 1)), rate });
    submit.disabled = false;
    if (error) {
      saved.dataset.kind = "error";
      saved.textContent = error;
      return;
    }

    // Sales' back end applies the rates asynchronously: until then, the
    // picked nights show the rate they're getting, marked as pending.
    for (const button of element.querySelectorAll(".picked")) {
      button.classList.add("pending");
      button.title = "Sales is applying this rate";
      button.querySelector("strong").textContent = euros.format(rate);
    }
    saved.textContent = "Saved. Sales applies the new rates in a moment.";
  });
}
