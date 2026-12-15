/**
 * Συγχρονισμός της εφαρμογής «Άδειες & Υπερωρίες» με το Google Ημερολόγιο.
 *
 * Γράφει σε ΞΕΧΩΡΙΣΤΟ ημερολόγιο («Άδειες & Υπερωρίες») — τα δικά σου γεγονότα δεν τα αγγίζει.
 *  - Άδειες: ολοήμερα γεγονότα· συνεχόμενες ημέρες του ίδιου είδους = ένα γεγονός
 *    (Σαββατοκύριακα/αργίες ανάμεσα δεν το «σπάνε»).
 *  - Δίωρη / μονόωρη / υπηρεσιακή δίωρη: ολοήμερο γεγονός τη συγκεκριμένη μέρα.
 *  - Υπερωρίες: γεγονός με ώρες (καθημερινή από 15:00, Σάββατο/Κυριακή/αργία από 07:00 — όπως στις Ρυθμίσεις της εφαρμογής).
 *  - Οι αργίες (ΑΡΓ) δεν γράφονται (το Google έχει ήδη ημερολόγιο αργιών).
 * Παράθυρο: από 1/1 του τρέχοντος έτους και μετά. Κάθε 15 λεπτά προσθέτει/αλλάζει/σβήνει ό,τι χρειάζεται.
 *
 * Χρειάζεται το Code.gs (ίδιο έργο) για την ανάγνωση του Firestore.
 * Εγκατάσταση: τρέξε μία φορά τη setupCalendar().
 */
const CAL_NAME = "Άδειες & Υπερωρίες";
const SHORT_KINDS = ["ΔΙΩ", "ΜΟΝ", "ΥΠΔΙΩ"];
const SKIP_KINDS = ["ΑΡΓ"];
/** Χρώματα γεγονότων Google (1–11) ανά είδος */
const KIND_COLORS = { ΑΔΕ: "10", ΡΕΠ: "9", ΡΕΠΠ: "3", ΑΣΘ: "6", ΑΣΘΥ: "5", ΑΣΘΤΚΝ: "6", ΑΣCOV: "6", ΑΣΘΜ: "6",
  ΓΟΝ: "7", ΔΙΩ: "1", ΥΠΔΙΩ: "1", ΜΟΝ: "1", ΣΕΜ: "2", ΑΙΜ: "4", ΤΗΛ: "8" };
const OT_COLOR = "8";

function setupCalendar() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "syncCalendar")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("syncCalendar").timeBased().everyMinutes(15).create();
  syncCalendar();
  Logger.log("Έτοιμο: συγχρονισμός με το ημερολόγιο «%s» κάθε 15 λεπτά.", CAL_NAME);
}

/** Σταματά τον συγχρονισμό (το ημερολόγιο μένει· το σβήνεις από το Google Ημερολόγιο αν θέλεις) */
function stopCalendar() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "syncCalendar")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  Logger.log("Ο συγχρονισμός σταμάτησε.");
}

function syncCalendar() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // τρέχει ήδη
  try {
    const config = Object.fromEntries(listCollection("config").map((d) => [d.id, d.data]));
    const days = {};
    listCollection("years").forEach((d) => Object.assign(days, d.data.days || {}));
    const kinds = (config.kinds && config.kinds.list) || [];
    const settings = config.settings || {};
    const year = Number(Utilities.formatDate(new Date(), "Europe/Athens", "yyyy"));
    const from = year + "-01-01", to = (year + 2) + "-12-31";
    const plan = planEvents(days, kinds, settings, from, to);

    const cal = calendar();
    const existing = {};
    cal.getEvents(toDate(from), toDate(addDays(to, 1))).forEach((ev) => {
      const key = ev.getTag("adeiesKey");
      if (!key) return; // δικό σου γεγονός — δεν το αγγίζουμε
      if (existing[key]) { ev.deleteEvent(); return; } // διπλό
      existing[key] = ev;
    });
    let added = 0, changed = 0, removed = 0;
    plan.forEach((p) => {
      const ev = existing[p.key];
      delete existing[p.key];
      if (ev && ev.getTag("adeiesSig") === p.sig) return;
      if (ev) { ev.deleteEvent(); changed++; } else added++;
      const opts = { description: p.description };
      const created = p.allDay
        ? cal.createAllDayEvent(p.title, toDate(p.start), toDate(addDays(p.end, 1)), opts)
        : cal.createEvent(p.title, toDate(p.start, p.startTime), toDate(p.start, p.endTime), opts);
      created.setTag("adeiesKey", p.key);
      created.setTag("adeiesSig", p.sig);
      if (p.color) created.setColor(p.color);
      created.removeAllReminders();
      Utilities.sleep(120); // να μη χτυπήσει το όριο του Google για πολλά γεγονότα στη σειρά
    });
    Object.keys(existing).forEach((k) => { existing[k].deleteEvent(); removed++; Utilities.sleep(60); });
    if (added || changed || removed) Logger.log("Ημερολόγιο: +%s νέα, %s αλλαγές, -%s διαγραφές", added, changed, removed);
  } finally {
    lock.releaseLock();
  }
}

/** Το ημερολόγιο «Άδειες & Υπερωρίες» (το δημιουργεί την πρώτη φορά) */
function calendar() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty("CAL_ID");
  let cal = id ? CalendarApp.getCalendarById(id) : null;
  if (!cal) {
    cal = CalendarApp.getCalendarsByName(CAL_NAME)[0] ||
      CalendarApp.createCalendar(CAL_NAME, { color: CalendarApp.Color.BLUE, timeZone: "Europe/Athens" });
    props.setProperty("CAL_ID", cal.getId());
  }
  return cal;
}

// ---------------- Σχέδιο γεγονότων (καθαρή λογική — ελέγχεται και εκτός Apps Script) ----------------
function planEvents(days, kinds, settings, from, to) {
  const names = {};
  (kinds || []).forEach((k) => { names[k.code] = k.name; });
  const ws = (settings && settings.otWorkStart) || "15:00", hs = (settings && settings.otHolStart) || "07:00";
  const isos = Object.keys(days).filter((d) => d >= from && d <= to).sort();
  const free = (d) => { const w = weekdayOf(d); const e = days[d]; return !e || !e.k ? (w === 0 || w === 6) : e.k === "ΑΡΓ"; };
  const out = [];
  // Άδειες
  let block = null;
  const flush = () => {
    if (!block) return;
    const n = block.n, name = names[block.k] || block.k;
    const title = n > 1 ? name + " (" + n + " ημέρες)" : name;
    const desc = (n > 1 ? "Από " + dmyOf(block.from) + " έως " + dmyOf(block.to) + " · " + n + " ημέρες" : dmyOf(block.from)) +
      (block.notes.length ? "\n" + block.notes.join("\n") : "") + "\n\nΑπό την εφαρμογή Άδειες & Υπερωρίες";
    out.push({ key: "L|" + block.k + "|" + block.from, title: title, description: desc, allDay: true, start: block.from, end: block.to,
      color: KIND_COLORS[block.k] || null, sig: [title, block.from, block.to, desc].join("§") });
    block = null;
  };
  isos.forEach((d) => {
    const e = days[d];
    if (!e.k || SKIP_KINDS.indexOf(e.k) >= 0 || weekdayOf(d) === 0) return;
    const note = e.n ? dmyOf(d) + ": " + e.n : null;
    if (SHORT_KINDS.indexOf(e.k) >= 0) {
      const title = names[e.k] || e.k;
      const desc = dmyOf(d) + (e.n ? "\n" + e.n : "") + "\n\nΑπό την εφαρμογή Άδειες & Υπερωρίες";
      out.push({ key: "S|" + d, title: title, description: desc, allDay: true, start: d, end: d,
        color: KIND_COLORS[e.k] || null, sig: [title, d, desc].join("§") });
      return;
    }
    if (block && block.k === e.k) {
      let gap = true;
      for (let x = addDays(block.to, 1); x < d; x = addDays(x, 1)) if (!free(x)) { gap = false; break; }
      if (gap) { block.to = d; block.n++; if (note) block.notes.push(note); return; }
    }
    flush();
    block = { k: e.k, from: d, to: d, n: 1, notes: note ? [note] : [] };
  });
  flush();
  // Υπερωρίες
  isos.forEach((d) => {
    const e = days[d], h = Number(e.o) || 0;
    if (!h) return;
    const w = weekdayOf(d), hol = w === 0 || e.k === "ΑΡΓ";
    const start = hol || w === 6 ? hs : ws, end = addMinutes(start, Math.round(h * 60));
    const title = "Υπερωρία " + h + "ω" + (hol ? " (αργία)" : "");
    const desc = dmyOf(d) + " · " + start + "–" + end + "\n\nΑπό την εφαρμογή Άδειες & Υπερωρίες";
    out.push({ key: "O|" + d, title: title, description: desc, allDay: false, start: d, startTime: start, endTime: end,
      color: OT_COLOR, sig: [title, d, start, end].join("§") });
  });
  return out;
}

// ---------------- Βοηθητικά ημερομηνιών ----------------
function pad2(n) { return (n < 10 ? "0" : "") + n; }
function partsOf(iso) { return iso.split("-").map(Number); }
function weekdayOf(iso) { const p = partsOf(iso); return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); }
function addDays(iso, n) {
  const p = partsOf(iso), t = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return t.getUTCFullYear() + "-" + pad2(t.getUTCMonth() + 1) + "-" + pad2(t.getUTCDate());
}
function dmyOf(iso) { const p = partsOf(iso); return pad2(p[2]) + "/" + pad2(p[1]) + "/" + p[0]; }
function addMinutes(hm, min) {
  const p = hm.split(":").map(Number), t = p[0] * 60 + p[1] + min;
  return pad2(Math.floor(t / 60) % 24) + ":" + pad2(t % 60);
}
/** Τοπική ημερομηνία (ζώνη του έργου: Europe/Athens) */
function toDate(iso, hm) {
  const p = partsOf(iso), t = (hm || "00:00").split(":").map(Number);
  return new Date(p[0], p[1] - 1, p[2], t[0], t[1]);
}
