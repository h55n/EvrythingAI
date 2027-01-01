// index.js — EvrythingAI main pipeline
import "dotenv/config";
import { readFileSync, appendFileSync, mkdirSync, writeFileSync } from "fs";
import { Resend } from "resend";
import { collectNews, collectFunding, collectTools, collectToolPool } from "./sources.js";
import { loadSeen, isSeen, filterUnseen, remember, saveSeen } from "./seen.js";
import { runPipeline, appendDailyTool, generateFinalSignal, pickFunding, generateMonthlyWrap } from "./ai.js";
import { buildEmailHTML, buildEmailText, buildMonthlyHTML, buildMonthlyText } from "./email.js";
import { gateEdition } from "./accuracy.js";
import { loadSentRecord, rememberSent, saveSentRecord, shouldSkipSend, isRealSend } from "./sent.js";
import { applyRefusals } from "./refusals.js";

// ── Pipeline monitor (local only — gitignored) ─────────────────
const MONITOR_FILE = new URL("./pipeline_monitor.json", import.meta.url);
function logMonitor(entry) {
  try {
    const line = JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + "\n";
    appendFileSync(MONITOR_FILE, line, "utf-8");
  } catch { /* monitor logging is best-effort */ }
}

// ── Top-level error boundary ────────────────────────────────────
process.on("uncaughtException", (err) => {
  console.error("\n💥  Uncaught exception:", err.message);
  if (err.stack) console.error(err.stack);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  console.error("\n💥  Unhandled rejection:", err?.message || err);
  if (err?.stack) console.error(err.stack);
  process.exit(1);
});

// ── Env validation ──────────────────────────────────────────────
function validateEnv() {
  const required = [process.env.GROQ_API_KEY ? "GROQ_API_KEY" : process.env.GEMINI_API_KEY ? "GEMINI_API_KEY" : "MISTRAL_API_KEY", "RESEND_API_KEY", "FROM_EMAIL"];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) {
    console.error(`\n❌  Missing env vars: ${missing.join(", ")}`);
    console.error("    Copy .env.example → .env and fill in your keys.\n");
    process.exit(1);
  }
}

function isLastDayOfMonth() {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return tomorrow.getUTCMonth() !== now.getUTCMonth();
}

// ── Subscriber loading with validation ──────────────────────────
function loadAllSubscribers() {
  let raw;
  try {
    raw = readFileSync(new URL("./subscribers.json", import.meta.url), "utf-8");
  } catch (err) {
    console.warn("⚠️  Could not read subscribers.json:", err.message);
    return [];
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.warn("⚠️  subscribers.json is not valid JSON:", err.message);
    return [];
  }

  if (!Array.isArray(parsed)) {
    console.warn("⚠️  subscribers.json must be a JSON array");
    return [];
  }

  const valid = [];
  parsed.forEach((entry, i) => {
    if (typeof entry === "string") {
      if (entry.includes("@")) {
        valid.push({ email: entry });
      } else {
        console.warn(`  [skip] subscribers[${i}]: invalid email string "${entry}"`);
      }
      return;
    }

    if (!entry || typeof entry !== "object") {
      console.warn(`  [skip] subscribers[${i}]: not an object`);
      return;
    }

    if (!entry.email || typeof entry.email !== "string" || !entry.email.includes("@")) {
      console.warn(`  [skip] subscribers[${i}]: missing or invalid email`);
      return;
    }

    valid.push({ email: entry.email });
  });

  return valid;
}

// ── Brevo subscriber loading (primary source; subscribers.json is fallback) ──
async function loadBrevoSubscribers() {
  const apiKey = process.env.BREVO_API_KEY;
  const listId = process.env.BREVO_LIST_ID;
  if (!apiKey || !listId) return null;

  const emails = [];
  const limit = 50;
  let offset = 0;
  try {
    while (true) {
      const res = await fetch(`https://api.brevo.com/v3/contacts/lists/${listId}/contacts?limit=${limit}&offset=${offset}`, {
        headers: { "api-key": apiKey, "accept": "application/json" },
      });
      if (!res.ok) throw new Error(`Brevo API responded ${res.status}`);
      const data = await res.json();
      const contacts = Array.isArray(data.contacts) ? data.contacts : [];
      for (const c of contacts) {
        if (c && typeof c.email === "string" && c.email.includes("@") && !c.emailBlacklisted) {
          emails.push({ email: c.email });
        }
      }
      if (contacts.length < limit) break;
      offset += limit;
    }
    return emails;
  } catch (err) {
    console.warn("⚠️  Could not load subscribers from Brevo:", err.message);
    return null;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getErrorStatus(err) {
  if (typeof err?.status === "number") return err.status;
  if (typeof err?.response?.status === "number") return err.response.status;
  if (typeof err?.raw_status_code === "number") return err.raw_status_code;
  if (typeof err?.body?.raw_status_code === "number") return err.body.raw_status_code;

  if (typeof err?.body === "string") {
    try {
      const parsed = JSON.parse(err.body);
      if (typeof parsed?.raw_status_code === "number") return parsed.raw_status_code;
    } catch { /* ignore parse failure */ }
  }

  const msg = err?.message || "";
  const match = msg.match(/Status\s+(\d{3})/i);
  return match ? Number(match[1]) : undefined;
}

function isRetryableDailyError(err) {
  const status = getErrorStatus(err);
  const message = err?.message || "";
  return (
    err?.code === "NO_EMAIL_SENT" ||
    status === 429 ||
    (typeof status === "number" && status >= 500) ||
    err?.code === "ECONNRESET" ||
    err?.code === "ETIMEDOUT" ||
    err?.code === "EDITION_GATE" ||
    /rate limit/i.test(message) ||
    /fetch failed/i.test(message)
  );
}

function getEnvInt(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

const RETRY_JITTER_MIN_MULTIPLIER = 0.7;
const RETRY_JITTER_RANGE_MULTIPLIER = 0.6;
const MAX_BACKOFF_EXPONENT = 10;
const UNLIMITED_RETRIES = 0;
const DEFAULT_DAILY_MAX_RETRIES = 3;
const DEFAULT_DAILY_MAX_ATTEMPTS = DEFAULT_DAILY_MAX_RETRIES + 1;
const AI_CALLS_PER_RUN_PIPELINE = 1;
const AI_CALLS_PER_APPEND_DAILY_TOOL = 1;
const AI_CALLS_CURRENT_TOTAL = AI_CALLS_PER_RUN_PIPELINE + AI_CALLS_PER_APPEND_DAILY_TOOL;
const AI_CALLS_PREVIOUS_TOTAL = 5;

// ── Send emails with per-subscriber error handling ──────────────
async function sendToSubscribers(resend, subscribers, subject, html, text) {
  if (process.env.DRY_RUN) {
    console.log(`\n🧪  DRY_RUN enabled - skipping all sends. Would send to ${subscribers.length} subscriber(s):`);
    subscribers.forEach(s => console.log(`    • ${s.email}`));
    return { successCount: subscribers.length, failCount: 0 };
  }

  console.log(`\n📧  Sending to ${subscribers.length} subscriber(s) via Resend...`);

  let successCount = 0;
  let failCount = 0;

  for (const sub of subscribers) {
    try {
      const { data, error } = await resend.emails.send({
        from: process.env.FROM_EMAIL,
        to:   [sub.email],
        subject,
        html,
        text,
      });

      if (error) {
        console.error(`   ❌  Failed for ${sub.email}: ${error.message || JSON.stringify(error)}`);
        failCount++;
      } else {
        console.log(`   ✅  Sent to ${sub.email} (ID: ${data?.id})`);
        successCount++;
      }
    } catch (err) {
      console.error(`   ❌  Exception sending to ${sub.email}: ${err.message}`);
      failCount++;
    }
  }

  console.log(`\n📊  Results: ${successCount} sent, ${failCount} failed`);
  return { successCount, failCount };
}


// The drop list belongs where a person looks, not only in the job log: an empty
// section with no explanation reads as a bug.
function writeStepSummary(drops, problems, label) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (!path) return;
  const lines = [`## ${label}`, ""];
  if (!drops?.length) {
    lines.push("No content was dropped by the refusal rules.");
  } else {
    lines.push(`Dropped by the refusal rules (${drops.length}):`, "");
    for (const item of drops) lines.push(`- ${item}`);
  }
  if (problems?.length) lines.push("", `Edition refused: ${problems.join("; ")}`);
  try { appendFileSync(path, `${lines.join("\n")}\n`); } catch (err) { console.warn(`  [warn] could not write the run summary: ${err.message}`); }
}

// ── Daily pipeline ──────────────────────────────────────────────
async function runDaily(resend, subscribers) {
  const date = new Date().toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });

  console.log(`📅  Date: ${date}\n`);

  // One edition per date, whatever the trigger path. A scheduled run can arrive
  // hours late, after a manual dispatch has already sent the same day's edition;
  // a retried attempt inside one run can arrive after a send that already
  // succeeded. Both stop here, before a single feed is fetched.
  const sentRecord = loadSentRecord();
  const sendGuard = shouldSkipSend(date, { record: sentRecord });
  if (sendGuard.skip) {
    console.log(`⏭️   Skipping this run: ${sendGuard.reason}. Nothing was sent.\n`);
    process.exit(0);
  }

  console.log("1/3  Collecting raw data from feeds...");
  const seen = loadSeen();
  const [allNews, rawFunding, allTools, toolPool] = await Promise.all([
    collectNews(),
    collectFunding(),
    collectTools(),
    collectToolPool().catch(err => { console.warn("  [warn] tool pool failed:", err.message); return []; }),
  ]);
  const rawNews = filterUnseen(seen, allNews);
  // mix real builder projects (GitHub, Hugging Face) in with Product Hunt / Show HN so the list is not one source
  const mixedTools = [...allTools.filter(t => !/producthunt/i.test(t.source || t.url || "")).slice(0, 15), ...toolPool.slice(0, 20), ...allTools.filter(t => /producthunt/i.test(t.source || t.url || "")).slice(0, 8)];
  const rawTools = filterUnseen(seen, mixedTools);
  console.log(`     Got ${allNews.length} news (${rawNews.length} unseen), ${rawFunding.length} funding, ${allTools.length} tools (${rawTools.length} unseen), ${toolPool.length} pool\n`);

  if (rawNews.length < 3) {
    const err = new Error(`Only ${rawNews.length} news item(s) fetched; feeds are down or rate-limited`);
    err.code = "ECONNRESET";
    throw err;
  }

  console.log("2/3  AI: running batched pipeline (1 Mistral call)...");
  const { news, tools: toolsBase, funding, signal } = await runPipeline(rawNews, rawFunding, rawTools);
  const aiIntegration = {
    version: "batched-v2",
    mistralCalls: {
      current: AI_CALLS_CURRENT_TOTAL,
      previous: AI_CALLS_PREVIOUS_TOTAL,
      runPipeline: AI_CALLS_PER_RUN_PIPELINE,
      appendDailyTool: AI_CALLS_PER_APPEND_DAILY_TOOL,
    },
  };
  console.log(`     Integration active: ${aiIntegration.version} (${aiIntegration.mistralCalls.previous} → ${aiIntegration.mistralCalls.current} Mistral calls)`);
  logMonitor({
    mode: "daily",
    status: "info",
    event: "ai_pipeline_integration",
    ...aiIntegration,
  });

  console.log("3/3  AI: funding and daily useful tool...");
  const fundingPick = await pickFunding(rawFunding, allNews, seen, isSeen);
  const toolsNoDup = { items: (toolsBase?.items || []) };
  const poolFresh = toolPool.filter(p => !toolsNoDup.items.some(t => t.url === p.url));
  const tools = await appendDailyTool(toolsNoDup, poolFresh, seen, isSeen);
  const fundingFinal = { items: fundingPick.items };

  // One gate over the assembled issue, before anything is written or sent. The
  // three errors that went out on 29 and 30 December were only visible across the
  // whole issue, not in any one item's own source: one company counted twice
  // under two names, an investor printed as the lead of a round it only joined,
  // and a project's own marketing figure printed as a measured result. The gate
  // repairs what it can and refuses the issue when a problem is left, so the run
  // retries instead of sending it.
  const issueSources = new Map(
    [...allNews, ...rawFunding, ...allTools, ...toolPool]
      .filter(i => i?.url)
      .map(i => [i.url, `${i.title || ""} ${i.summary || ""}`.trim()])
  );
  const issueTitles = new Map(
    [...allNews, ...rawFunding, ...allTools, ...toolPool]
      .filter(i => i?.url && i?.title)
      .map(i => [i.url, String(i.title)])
  );
  const issueDates = new Map(
    [...allNews, ...rawFunding, ...allTools, ...toolPool]
      .filter(i => i?.url && i?.date)
      .map(i => [i.url, String(i.date)])
  );
  const logGate = message => console.warn(`  [gate] ${message}`);
  const draft = gateEdition({ news, tools, funding: fundingFinal }, { sources: issueSources, log: logGate });

  // Verbatim headline fallbacks are quiet-day filler, not confirmed raises:
  // keep them out of the Signal so its capital bullet stays as it is today.
  const signalFinal = await generateFinalSignal(draft.payload.news, draft.payload.tools, fundingPick.verbatim ? { items: [] } : draft.payload.funding, signal);
  const gate = gateEdition({ ...draft.payload, signal: signalFinal, date }, { sources: issueSources, log: logGate });
  if (!gate.ok) {
    const err = new Error(`Edition gate rejected the issue: ${gate.problems.join("; ")}`);
    err.code = "EDITION_GATE";
    throw err;
  }
  // Refusals run after the gate's repairs, on the issue the gate would have
  // sent: a jailbreak promotion, money older than the window, a Signal claim the
  // edition does not carry, or a headline carrying masked feed text.
  const refused = applyRefusals(gate.payload, { sources: issueSources, sourceDates: issueDates, sourceTitles: issueTitles, log: logGate });
  writeStepSummary(refused.drops, refused.problems, `EvrythingAI ${date}`);
  if (!refused.ok) {
    const err = new Error(`Edition refused: ${refused.problems.join("; ")}`);
    err.code = "EDITION_REFUSED";
    throw err;
  }
  const issue = refused.payload;
  const html = buildEmailHTML(issue);
  const text = buildEmailText(issue);
  const subject = `EvrythingAI — ${date}`;
  if (process.env.TEST_RECIPIENT || process.env.DRY_RUN) { mkdirSync("out", { recursive: true }); writeFileSync("out/issue.html", html); }

  const { successCount, failCount } = await sendToSubscribers(resend, subscribers, subject, html, text);

  logMonitor({ mode: "daily", status: successCount > 0 ? "success" : "failure", subscribers: subscribers.length, sent: successCount, failed: failCount, feedCounts: { news: rawNews.length, funding: rawFunding.length, tools: rawTools.length } });

  if (successCount === 0) {
    console.log("\n💡  Common fixes:");
    console.log("    • FROM_EMAIL domain must be verified in Resend dashboard");
    console.log("    • Free tier: can only send to account owner email");
    const err = new Error("No emails were sent");
    err.code = "NO_EMAIL_SENT";
    throw err;
  }

  // The day's edition has gone out: record it before anything else can fail, so
  // no later trigger for this date sends it a second time.
  if (isRealSend()) saveSentRecord(rememberSent(sentRecord, date));

  // Remember what went out so tomorrow's issue is different
  for (const n of issue.news?.items || []) remember(seen, n.url, n.headline);
  for (const t of issue.tools?.items || []) remember(seen, t.url, t.name);
  for (const f of issue.funding?.items || []) { remember(seen, f._key, f.company); const c = String(f.company).toLowerCase().trim(); remember(seen, "co:" + c, "co:" + c.split(/\s+/)[0]); }
  saveSeen(seen);

  // Preview
  console.log("\n── CONTENT PREVIEW ─────────────────────────────────────\n");
  console.log("📰  TOP NEWS:");
  (issue.news?.items || []).forEach((item, i) => console.log(`    ${i+1}. ${item.headline}`));
  console.log("\n🔧  TOOLS & MODELS:");
  (issue.tools?.items || []).forEach((item, i) => console.log(`    ${i+1}. ${item.name} — ${item.description}`));
  console.log("\n💰  FUNDING:");
  (issue.funding?.items || []).forEach(item => console.log(`    • ${item.company}${item.amount ? ` (${item.amount})` : ""}`));
  console.log("\n📡  SIGNAL:");
  const sLabels = ["💰", "🔨", "⚠️"];
  // Print the bullets the email carries, not the ones the model produced before
  // the refusals: a log that disagrees with the send is worse than no log.
  (issue.signal?.bullets || []).forEach((b, i) => console.log(`    ${sLabels[i] || "•"} ${b}`));
  console.log("\n────────────────────────────────────────────────────────\n");
}

// ── Monthly wrap pipeline ───────────────────────────────────────
async function runMonthly(resend, subscribers) {
  const forceMonthly = process.argv.includes("--force") || process.env.FORCE_MONTHLY === "true";
  if (!isLastDayOfMonth() && !forceMonthly) {
    console.log("📅  Not the last day of the month. Exiting cleanly.\n");
    process.exit(0);
  }

  const monthLabel = new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const date = new Date().toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });

  console.log(`📅  Monthly Wrap: ${monthLabel}`);
  console.log(`📅  Date: ${date}\n`);

  console.log("1/2  Collecting raw data from feeds...");
  const [rawNews, rawFunding, rawTools] = await Promise.all([
    collectNews(),
    collectFunding(),
    collectTools(),
  ]);
  console.log(`     Got ${rawNews.length} news, ${rawFunding.length} funding, ${rawTools.length} tools\n`);

  console.log("2/2  AI: generating monthly wrap...");
  const wrap = await generateMonthlyWrap(rawNews, rawFunding, rawTools);

  // The wrap is generated text like the daily, so it goes through the same gate
  // and the same refusals. A wrap with no gate is how an unverified claim about
  // a company reached subscribers in December.
  const logGate = message => console.warn(`  [gate] ${message}`);
  const wrapSources = new Map(
    [...rawNews, ...rawFunding, ...rawTools]
      .filter(i => i?.url)
      .map(i => [i.url, `${i.title || ""} ${i.summary || ""}`.trim()])
  );
  const wrapTitles = new Map(
    [...rawNews, ...rawFunding, ...rawTools]
      .filter(i => i?.url && i?.title)
      .map(i => [i.url, String(i.title)])
  );
  const wrapDates = new Map(
    [...rawNews, ...rawFunding, ...rawTools]
      .filter(i => i?.url && i?.date)
      .map(i => [i.url, String(i.date)])
  );
  const wrapPayload = {
    news: { items: [] },
    tools: {
      items: [...(wrap?.breakoutTools || []), ...(wrap?.usefulTools || [])].map(t => ({
        name: t?.name,
        description: `${t?.description || ""} ${t?.why || ""}`.trim(),
        url: t?.url,
      })),
    },
    funding: {
      items: (wrap?.topFunded || []).map(f => ({
        company: f?.company,
        amount: f?.amount,
        description: f?.description,
      })),
    },
    signal: { bullets: [...(wrap?.signal || [])] },
  };
  const wrapGate = gateEdition(wrapPayload, { sources: wrapSources, log: logGate });
  if (!wrapGate.ok) {
    const err = new Error(`Monthly wrap rejected: ${wrapGate.problems.join("; ")}`);
    err.code = "EDITION_GATE";
    throw err;
  }
  const wrapRefused = applyRefusals(wrapGate.payload, {
    sources: wrapSources,
    sourceDates: wrapDates,
    sourceTitles: wrapTitles,
    log: logGate,
    floors: { news: 0, tools: 0, bullets: 1 },
  });
  if (!wrapRefused.ok) {
    const err = new Error(`Monthly wrap refused: ${wrapRefused.problems.join("; ")}`);
    err.code = "EDITION_REFUSED";
    throw err;
  }
  writeStepSummary(wrapRefused.drops, wrapRefused.problems, `EvrythingAI ${monthLabel} Monthly Wrap`);
  const keptToolNames = new Set(wrapRefused.payload.tools.items.map(t => String(t?.name || "")));
  const keptCompanies = new Set(wrapRefused.payload.funding.items.map(f => String(f?.company || "")));
  wrap.breakoutTools = (wrap?.breakoutTools || []).filter(t => keptToolNames.has(String(t?.name || "")));
  wrap.usefulTools = (wrap?.usefulTools || []).filter(t => keptToolNames.has(String(t?.name || "")));
  wrap.topFunded = (wrap?.topFunded || []).filter(f => keptCompanies.has(String(f?.company || "")));
  wrap.signal = [...wrapRefused.payload.signal.bullets];

  const payload = { wrap, monthLabel, date };
  const html = buildMonthlyHTML(payload);
  const text = buildMonthlyText(payload);
  const subject = `EvrythingAI — ${monthLabel} Monthly Wrap`;

  const { successCount, failCount } = await sendToSubscribers(resend, subscribers, subject, html, text);

  logMonitor({ mode: "monthly", status: successCount > 0 ? "success" : "failure", subscribers: subscribers.length, sent: successCount, failed: failCount, feedCounts: { news: rawNews.length, funding: rawFunding.length, tools: rawTools.length } });

  if (successCount === 0) {
    console.log("\n💡  No emails sent. Check Resend configuration.");
    process.exit(1);
  }

  // Preview
  console.log("\n── MONTHLY WRAP PREVIEW ────────────────────────────────\n");
  console.log("📝  REVIEW:");
  console.log(`    ${wrap?.review || "—"}`);
  console.log("\n💰  TOP FUNDED:");
  (wrap?.topFunded || []).forEach(item => console.log(`    • ${item.company} — ${item.amount}`));
  console.log("\n🔧  BREAKOUT TOOLS:");
  (wrap?.breakoutTools || []).forEach(item => console.log(`    • ${item.name} — ${item.description}`));
  console.log("\n📡  SIGNAL:");
  const mLabels = ["💰", "🔨", "👀", "⚠️", "🔮"];
  (wrap?.signal || []).forEach((b, i) => console.log(`    ${mLabels[i] || "•"} ${b}`));
  console.log("\n────────────────────────────────────────────────────────\n");
}

// ── Main ────────────────────────────────────────────────────────
async function run() {
  const isMonthly = process.argv.includes("--monthly");
  const mode = isMonthly ? "MONTHLY WRAP" : "DAILY";

  console.log("\n╔══════════════════════════════════╗");
  console.log(`║    EvrythingAI Pipeline [${mode}]${mode === "DAILY" ? "  " : ""}║`);
  console.log("╚══════════════════════════════════╝\n");

  validateEnv();
  const resend = new Resend(process.env.RESEND_API_KEY);

  let subscribers = loadAllSubscribers();

  if (!process.env.TEST_RECIPIENT) {
    const brevoSubscribers = await loadBrevoSubscribers();
    if (brevoSubscribers && brevoSubscribers.length > 0) {
      console.log(`📋  Loaded ${brevoSubscribers.length} subscriber(s) from Brevo list ${process.env.BREVO_LIST_ID}`);
      subscribers = brevoSubscribers;
    } else if (brevoSubscribers) {
      console.warn("⚠️  Brevo list returned 0 subscribers; falling back to subscribers.json");
    } else {
      console.warn("⚠️  Using subscribers.json fallback");
    }
  }

  if (subscribers.length === 0) {
    console.error("❌  No valid subscribers found (subscribers.json and Brevo)");
    process.exit(1);
  }

  console.log(`📋  Subscribers: ${subscribers.length}`);
  console.log(`📬  Sending to all subscriber(s):`);
  subscribers.forEach(s => console.log(`    • ${s.email}`));
  console.log("");

  if (isMonthly) {
    await runMonthly(resend, subscribers);
  } else {
    const maxAttempts = getEnvInt("DAILY_RETRY_MAX_ATTEMPTS", DEFAULT_DAILY_MAX_ATTEMPTS);
    const baseDelayMs = Math.max(1000, getEnvInt("DAILY_RETRY_BASE_MS", 15000));
    const maxDelayMs = Math.max(baseDelayMs, getEnvInt("DAILY_RETRY_MAX_DELAY_MS", 300000));

    let attempt = 1;
    while (true) {
      try {
        if (attempt > 1) {
          console.log(`\n🔁  Daily pipeline retry attempt ${attempt}${maxAttempts > 0 ? `/${maxAttempts}` : ""}`);
        }
        await runDaily(resend, subscribers);
        break;
      } catch (err) {
        const retryable = isRetryableDailyError(err);
        const canRetry = retryable && (maxAttempts <= UNLIMITED_RETRIES || attempt < maxAttempts);
        if (!canRetry) throw err;

        const exponent = Math.min(attempt - 1, MAX_BACKOFF_EXPONENT);
        const exponentialMs = Math.min(baseDelayMs * Math.pow(2, exponent), maxDelayMs);
        const jitteredMs = Math.round(
          exponentialMs * (RETRY_JITTER_MIN_MULTIPLIER + Math.random() * RETRY_JITTER_RANGE_MULTIPLIER)
        );
        const delayMs = Math.min(jitteredMs, maxDelayMs);
        const status = getErrorStatus(err);
        console.warn(`\n⚠️  Daily run failed (status=${status ?? "unknown"}, message=${err?.message || "unknown"}). Retrying in ${delayMs}ms...`);
        await sleep(delayMs);
        attempt++;
      }
    }
  }
}

run().then(() => process.exit(0)).catch(err => {
  console.error("\n💥  Fatal error:", err.message);
  if (err.stack) console.error(err.stack);
  logMonitor({ mode: "unknown", status: "crash", error: err.message });
  process.exit(1);
});
