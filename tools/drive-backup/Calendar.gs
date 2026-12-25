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
 * Γράφει με τον λογαριασμό υπηρεσίας του Firebase (ίδιο κλειδί SA_KEY με το backup) μέσω του Calendar API,
 * ώστε να μη χρειάζεται νέα έγκριση στον λογαριασμό Google (Ενισχυμένη προστασία).
 * Προϋποθέσεις:
 *  1. Calendar API ενεργό στο project adeies-stratos.
 *  2. Ημερολόγιο «Άδειες & Υπερωρίες» κοινοποιημένο στο email του λογαριασμού υπηρεσίας με «Αλλαγή συμβάντων».
 *  3. Ιδιότητα σεναρίου CAL_ID = το «Αναγνωριστικό ημερολογίου» του.
 * Εγκατάσταση: τρέξε μία φορά τη setupCalendar(). Διακοπή: stopCalendar().
 */
const SHORT_KINDS = ["ΔΙΩ", "ΜΟΝ", "ΥΠΔΙΩ"];
const SKIP_KINDS = ["ΑΡΓ"];
/** Χρώματα γεγονότων Google (1–11) ανά είδος */
const KIND_COLORS = { ΑΔΕ: "10", ΡΕΠ: "9", ΡΕΠΠ: "3", ΑΣΘ: "6", ΑΣΘΥ: "5", ΑΣΘΤΚΝ: "6", ΑΣCOV: "6", ΑΣΘΜ: "6",
  ΓΟΝ: "7", ΔΙΩ: "1", ΥΠΔΙΩ: "1", ΜΟΝ: "1", ΣΕΜ: "2", ΑΙΜ: "4", ΤΗΛ: "8" };
const OT_COLOR = "8";
const TZ = "Europe/Athens";

function setupCalendar() {
  calendarId(); // έλεγχος ότι υπάρχει CAL_ID
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "syncCalendar")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("syncCalendar").timeBased().everyMinutes(15).create();
  syncCalendar();
  Logger.log("Έτοιμο: συγχρονισμός με το Google Ημερολόγιο κάθε 15 λεπτά.");
}

/** Σταματά τον συγχρονισμό (τα γεγονότα μένουν· σβήνεις το ημερολόγιο από το Google Ημερολόγιο αν θέλεις) */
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
    const year = Number(Utilities.formatDate(new Date(), TZ, "yyyy"));
    const from = year + "-01-01", to = (year + 2) + "-12-31";
    // Το σχέδιο ξεκινά 3 μήνες νωρίτερα, ώστε μια άδεια που περνά από τον Δεκέμβριο στον Ιανουάριο
    // να έχει το ίδιο κλειδί με το γεγονός που ήδη υπάρχει (αλλιώς στην αλλαγή του έτους θα σβηνόταν).
    // Γεγονότα που τελειώνουν πριν από το «from» δεν τα αγγίζουμε.
    const plan = planEvents(days, kinds, settings, addDays(from, -92), to).filter((p) => (p.end || p.start) >= from);

    const existing = {};
    listAppEvents(from + "T00:00:00+02:00", addDays(to, 1) + "T00:00:00+02:00").forEach((ev) => {
      const key = ev.extendedProperties.private.adeiesKey;
      if (existing[key]) { calApi("delete", "/events/" + ev.id); return; } // διπλό
      existing[key] = ev;
    });
    let added = 0, changed = 0, removed = 0;
    plan.forEach((p) => {
      const ev = existing[p.key];
      delete existing[p.key];
      if (ev && ev.extendedProperties.private.adeiesSig === p.sig) return;
      const body = eventBody(p);
      if (ev) { calApi("put", "/events/" + ev.id, body); changed++; } else { calApi("post", "/events", body); added++; }
      Utilities.sleep(100); // να μη χτυπήσει το όριο του Google για πολλά γεγονότα στη σειρά
    });
    Object.keys(existing).forEach((k) => { calApi("delete", "/events/" + existing[k].id); removed++; Utilities.sleep(60); });
    if (added || changed || removed) Logger.log("Ημερολόγιο: +%s νέα, %s αλλαγές, -%s διαγραφές", added, changed, removed);
  } finally {
    lock.releaseLock();
  }
}

function eventBody(p) {
  const when = p.allDay
    ? { start: { date: p.start }, end: { date: addDays(p.end, 1) } }
    : { start: { dateTime: p.start + "T" + p.startTime + ":00", timeZone: TZ }, end: { dateTime: p.start + "T" + p.endTime + ":00", timeZone: TZ } };
  return Object.assign({
    summary: p.title, description: p.description, colorId: p.color || undefined,
    reminders: { useDefault: false, overrides: [] }, transparency: p.allDay ? "transparent" : "opaque",
    extendedProperties: { private: { adeiesApp: "1", adeiesKey: p.key, adeiesSig: p.sig } },
  }, when);
}

// ---------------- Calendar API με τον λογαριασμό υπηρεσίας ----------------
function calendarId() {
  const id = PropertiesService.getScriptProperties().getProperty("CAL_ID");
  if (!id) throw new Error("Λείπει η ιδιότητα CAL_ID (το «Αναγνωριστικό ημερολογίου» από τις ρυθμίσεις του Google Ημερολογίου).");
  return id.trim();
}
function calApi(method, path, body) {
  const url = "https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(calendarId()) + path;
  const res = UrlFetchApp.fetch(url, {
    method: method, muteHttpExceptions: true, contentType: "application/json",
    headers: { Authorization: "Bearer " + calendarToken() },
    payload: body ? JSON.stringify(body) : undefined,
  });
  const code = res.getResponseCode();
  if (method === "delete" && (code === 404 || code === 410)) return null; // έχει ήδη σβηστεί
  if (code >= 300) {
    const t = res.getContentText();
    if (code === 404) throw new Error("Το ημερολόγιο δεν βρέθηκε ή δεν έχει κοινοποιηθεί στον λογαριασμό υπηρεσίας (" + serviceEmail() + ") με «Αλλαγή συμβάντων».");
    if (code === 403 && /has not been used|disabled/i.test(t)) throw new Error("Το Calendar API δεν είναι ενεργό στο project " + PROJECT_ID + ".");
    throw new Error("Calendar API " + code + ": " + t.slice(0, 300));
  }
  return code === 204 ? null : JSON.parse(res.getContentText() || "null");
}
function listAppEvents(timeMin, timeMax) {
  const out = [];
  let token = "";
  do {
    const q = "?privateExtendedProperty=" + encodeURIComponent("adeiesApp=1") + "&singleEvents=true&showDeleted=false&maxResults=2500" +
      "&timeMin=" + encodeURIComponent(timeMin) + "&timeMax=" + encodeURIComponent(timeMax) + (token ? "&pageToken=" + encodeURIComponent(token) : "");
    const r = calApi("get", "/events" + q);
    (r.items || []).forEach((e) => out.push(e));
    token = r.nextPageToken || "";
  } while (token);
  return out;
}
function serviceEmail() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty("SA_KEY")).client_email; } catch (e) { return "λογαριασμό υπηρεσίας"; }
}
/** Token του λογαριασμού υπηρεσίας για το Calendar API (ίδιο κλειδί SA_KEY με το backup) */
function calendarToken() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("saCalToken");
  if (cached) return cached;
  const key = JSON.parse(PropertiesService.getScriptProperties().getProperty("SA_KEY"));
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Utilities.base64EncodeWebSafe(typeof o === "string" ? o : JSON.stringify(o)).replace(/=+$/, "");
  const head = b64({ alg: "RS256", typ: "JWT" });
  const claims = b64({ iss: key.client_email, scope: "https://www.googleapis.com/auth/calendar",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(head + "." + claims, key.private_key)).replace(/=+$/, "");
  const res = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", {
    method: "post", muteHttpExceptions: true,
    payload: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + claims + "." + sig },
  });
  const body = JSON.parse(res.getContentText());
  if (!body.access_token) throw new Error("Σύνδεση λογαριασμού υπηρεσίας (Calendar): " + res.getContentText().slice(0, 300));
  cache.put("saCalToken", body.access_token, 50 * 60);
  return body.access_token;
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
      color: KIND_COLORS[block.k] || null, sig: [title, block.from, block.to, desc, KIND_COLORS[block.k] || ""].join("§") });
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
        color: KIND_COLORS[e.k] || null, sig: [title, d, desc, KIND_COLORS[e.k] || ""].join("§") });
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
