// Reservations' back office panel: the hotel's rooms and bookings. Part of
// Reservations, deployed with the website.

export const title = "Reservations: rooms";

const styles = document.createElement("link");
styles.rel = "stylesheet";
styles.href = new URL("panel.css", import.meta.url);
document.head.append(styles);

// Reservations composes the availability of the next two weeks on the hotel
// page.
const shownNights = 14;

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => new Date(`${s}T00:00`);
const addDays = (d, days) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const nightsBetween = (first, last) => Math.round((parse(last) - parse(first)) / 86_400_000) + 1;
const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const format = (s) => day.format(parse(s));
const rooms = (n) => `${n} ${n === 1 ? "room" : "rooms"}`;

export function create(element) {
  element.innerHTML = `
    <div class="fields">
      <label>Rooms <input type="number" name="rooms" min="1" step="1" required></label>
      <p class="reservations-hint">Every night of the next year has this many rooms. Once the hotel is added, you can change the rooms of any range of nights.</p>
    </div>`;
  return () => ({ rooms: Number(element.querySelector('[name="rooms"]').value) });
}

export function edit(element, hotel, save) {
  const today = new Date();
  const availability = new Map((hotel.availability ?? []).map((n) => [n.night, n]));
  const nights = Array.from({ length: shownNights }, (_, i) => iso(addDays(today, i)));
  const tile = (night) => {
    const n = availability.get(night);
    return n ? `<strong>${n.booked} / ${n.rooms}</strong>booked` : `<strong>No rooms</strong>`;
  };

  element.innerHTML = `
    <p class="reservations-hint">Pick the first and the last night, and how many rooms the hotel has: every night in between gets that many rooms. A night can't have fewer rooms than bookings: it keeps one room per booking. You can also click two nights below.</p>
    <p class="reservations-caption">The next two weeks</p>
    <ol class="reservations-nights">
      ${nights.map((night) => {
        const n = availability.get(night);
        const soldOut = n && n.booked >= n.rooms;
        return `
        <li><button type="button" data-night="${night}" class="${soldOut ? "sold-out" : ""}">
          <span>${format(night)}</span>
          <span class="count">${tile(night)}</span>
        </button></li>`;
      }).join("")}
    </ol>
    <form>
      <div class="reservations-range">
        <label>First night <input type="date" name="first" required min="${iso(today)}" value="${iso(today)}"></label>
        <label>Last night <input type="date" name="last" required min="${iso(today)}" value="${iso(addDays(today, 6))}"></label>
        <label>Rooms <input type="number" name="count" min="1" step="1" required></label>
      </div>
      <p class="reservations-summary" aria-live="polite"></p>
      <div class="actions"><span class="saved" role="status"></span> <button type="submit">Set rooms</button></div>
    </form>`;

  const form = element.querySelector("form");
  const field = (name) => form.querySelector(`[name="${name}"]`);
  const submit = form.querySelector('button[type="submit"]');
  const saved = form.querySelector(".saved");
  const summary = form.querySelector(".reservations-summary");

  // Highlights the picked nights, and says in words what saving does.
  function update() {
    const first = field("first").value;
    const last = field("last").value;
    const count = Number(field("count").value);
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
      const nights = nightsBetween(first, last);
      const range = nights === 1 ? `the night of ${format(first)}` : `${nights} nights, from ${format(first)} to ${format(last)}`;
      summary.textContent = count > 0
        ? `Sets ${rooms(count)} for ${range}.`
        : `Sets the rooms for ${range}.`;
    }
  }

  // The first click picks a night, the second one ends the range there.
  let start = null;
  element.querySelector(".reservations-nights").addEventListener("click", (e) => {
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
    const count = Number(field("count").value);
    submit.disabled = true;
    saved.dataset.kind = "info";
    saved.textContent = "Saving…";
    // Reservations sets rooms from the first night until the check-out day,
    // excluded.
    const error = await save({ from: first, until: iso(addDays(parse(last), 1)), count });
    submit.disabled = false;
    if (error) {
      saved.dataset.kind = "error";
      saved.textContent = error;
      return;
    }

    // Reservations' back end applies the change asynchronously: until then,
    // the picked nights show the rooms they're getting, marked as pending.
    for (const button of element.querySelectorAll(".picked")) {
      const booked = availability.get(button.dataset.night)?.booked ?? 0;
      button.classList.add("pending");
      button.classList.remove("sold-out");
      button.title = "Reservations is applying this change";
      button.querySelector(".count").innerHTML = `<strong>${booked} / ${Math.max(count, booked)}</strong>booked`;
    }
    saved.textContent = "Saved. Reservations applies the change in a moment.";
  });
}
