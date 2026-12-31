// sent.js - record of the days whose edition has already gone out, so a second
// trigger on the same date cannot send the same day's newsletter twice. A late
// scheduled run arriving hours after a manual dispatch is the case this exists
// for; a retried attempt inside the same workflow run is the other.
import { readFileSync, writeFileSync, mkdirSync } from "fs";

const FILE = new URL("./.seen/sent.json", import.meta.url);
const KEEP_DAYS = 45;

export function loadSentRecord() {
  try {
    const data = JSON.parse(readFileSync(FILE, "utf-8"));
    const cutoff = Date.now() - KEEP_DAYS * 86400000;
    const keep = {};
    for (const [k, t] of Object.entries(data || {})) {
      const at = Number(t);
      if (Number.isFinite(at) && at > cutoff) keep[k] = at;
    }
    return keep;
  } catch {
    return {};
  }
}

export function alreadySent(record, dateKey) {
  return Boolean(dateKey && record && record[dateKey]);
}

export function rememberSent(record, dateKey) {
  const next = { ...(record || {}) };
  if (dateKey) next[dateKey] = Date.now();
  return next;
}

export function saveSentRecord(record) {
  try {
    mkdirSync(new URL("./.seen/", import.meta.url), { recursive: true });
    writeFileSync(FILE, JSON.stringify(record || {}));
    return true;
  } catch (err) {
    console.warn("  [warn] could not save sent record:", err.message);
    return false;
  }
}

// A test send and a dry run are not the day's edition: they never count as one,
// and they are never blocked by one.
export function isRealSend(env = process.env) {
  return !env.DRY_RUN && !env.TEST_RECIPIENT;
}

// The one decision the daily path asks: has this date already been sent for real?
export function shouldSkipSend(dateKey, { env = process.env, record = loadSentRecord() } = {}) {
  if (!isRealSend(env)) return { skip: false, reason: "" };
  if (!alreadySent(record, dateKey)) return { skip: false, reason: "" };
  const at = new Date(record[dateKey]).toISOString();
  return { skip: true, reason: `an edition for ${dateKey} was already sent at ${at}` };
}
