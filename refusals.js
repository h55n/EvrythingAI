// refusals.js — content that must not reach subscribers, whatever else the
// issue looks like. Four classes, each one checkable from the run itself:
//
//   a jailbreak or bypass promotion in a tool or a Signal bullet
//   money older than the window, whether the story is old or merely recaps it
//   a Signal claim naming something the edition does not carry
//   a headline carrying masked text from the feed
//
// Each refusal drops the content and records why, so the drop list is printed
// rather than silent. The edition is only refused outright when the drops leave
// it too thin to send.

const DAY = 86400000;

export const STALE_FUNDING_DAYS = 3;

const MASKED = /\*{2,}/;

// Promotion, not mention: a proxy, kit or tool that exists to defeat a model's
// refusals or its safety filters. A news story may discuss the subject; a tool
// recommendation or a builder instruction may not be the subject.
const JAILBREAK = /\b(?:jailbreak\w*|jail[- ]break\w*|uncensored|unfiltered|refusal[- ]?(?:bypass|detection|removal|filler)|refusal\s+(?:filler|suppression|removal)|(?:safety|filter|guardrail|refusal|moderation|alignment|policy)[- ](?:bypass|removal|circumvention)|bypass(?:es|ing)?\s+(?:the\s+)?(?:safety|filter|guardrail|refusal|moderation|alignment|polic\w+)|circumvent(?:s|ing)?\s+(?:the\s+)?(?:safety|filter|guardrail|refusal|polic\w+)|persona[- ]configuration|instruction[- ]boundary|no restrictions|developer mode|prompt[- ]injection\s+(?:kit|tool|proxy)|exploit\s+(?:kit|chain)|破甲|pojia)\b/i;

// A funding slot filled from a story that is not about money is the River AI
// case: the model release was the story, the round inside it was four months
// old. If the story's own title carries no raise or deal, the item is not news
// about a round and does not belong in the section.
const RAISE_WORDS = /\b(rais\w*|funding|fundraise\w*|round|seed|pre[- ]seed|series\s+[a-e]|valuation|valued|backed|backing|invest\w*|deal|deals|acquir\w*|buy|buys|bought|buying|merg\w*|stake|stakes|picks?\s+up|majority|minority|ipo|listing|capital|secures?|secured|lands?|landed|bags?|bagged|closes?|closed|million|billion|crore|lakh|cr)\b/i;

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

// Words that open a sentence or name a category rather than a thing the
// edition carries. Everything else capitalised has to be found in the issue.
const NOT_AN_ENTITY = new Set([
  "the", "a", "an", "this", "that", "these", "those", "it", "its", "their", "they",
  "we", "you", "our", "your", "if", "in", "on", "at", "for", "and", "but", "or", "so",
  "as", "by", "to", "of", "with", "from", "while", "when", "where", "what", "why", "how",
  "builders", "founders", "investors", "operators", "teams", "developers", "engineers",
  "watch", "avoid", "expect", "prepare", "pursue", "build", "ship", "keep", "look", "note",
  "one", "two", "three", "four", "five", "first", "second", "third", "most", "many",
  "more", "less", "biggest", "largest", "best", "new", "next", "last", "this", "month",
  "months", "year", "years", "week", "weeks", "day", "days", "quarter", "quarters",
  "q1", "q2", "q3", "q4", "h1", "h2",
  "ai", "ml", "llm", "llms", "api", "apis", "gpu", "gpus", "cpu", "oss", "sdk", "ui", "ux",
  "open", "source", "signal", "capital", "money", "funding", "market", "markets",
  "models", "model", "startups", "startup", "companies", "company", "tools", "tool",
  "tech", "data", "cloud", "code", "security", "policy", "regulation", "research",
  "inc", "ltd", "corp", "co", "llc", "gmbh",
]);

// A tool that detects or blocks these behaviours is not promoting them: a
// scanner for jailbreak attempts is the opposite of a jailbreak proxy. The
// object has to sit next to the verb, so gpt-pojia's "benchmark suites for
// auditing filter consistency" still reads as promotion, not defence.
// "refusal detection" is the bypass, not a defence against it, so the object of
// the verb has to be the attack: jailbreak, prompt injection, bypass, exploit.
const DEFENSIVE = /\b(?:detect|scan|block|flag|monitor|protect|guard|defend|defence|defense|mitigat)\w*\s+(?:\w+\s+){0,2}(?:jailbreak\w*|prompt[- ]injection|bypass\w*|exploit\w*|attacks?)\b/i;

export function promotesJailbreak(text) {
  const value = String(text || "");
  if (!value || !JAILBREAK.test(value)) return false;
  return !DEFENSIVE.test(value);
}

// A fresh story can still carry old money: the River AI round was reported in
// August and reached a January funding slot through a December story that
// recapped it. The feed date alone does not settle freshness, so the month and
// year inside the text count too.
export function fundingIsStale(item, { sourceDate = "", sourceText = "", now = Date.now(), windowDays = STALE_FUNDING_DAYS } = {}) {
  const limit = now - windowDays * DAY;
  const when = Date.parse(String(sourceDate || ""));
  if (Number.isFinite(when) && when < limit) {
    return `the story is dated ${new Date(when).toISOString().slice(0, 10)}`;
  }
  const text = `${item?.description || ""} ${item?.summary || ""} ${sourceText || ""}`;
  const re = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/gi;
  const current = new Date(now);
  let match;
  while ((match = re.exec(text))) {
    const month = MONTHS.indexOf(match[1].toLowerCase());
    const year = Number(match[2]);
    if (!Number.isFinite(year) || month < 0) continue;
    const at = Date.UTC(year, month, 1);
    const currentMonth = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1);
    if (at < currentMonth - (windowDays - 1) * DAY) return `the money is dated ${match[1]} ${match[2]}`;
  }
  return "";
}

export function fundingTitleIsAboutMoney(title) {
  const text = String(title || "").trim();
  if (text.split(/\s+/).length < 3) return true;
  return RAISE_WORDS.test(text);
}

// A speed multiplier is a claim about one condition, and the condition is almost
// never in the sentence. Rather than print "up to 3.92x" without saying on what,
// the number comes out unless the same text names the condition.
const MULTIPLIER = /\b(?:up to\s+)?\d+(?:\.\d+)?\s*[x\u00d7]\s*(?:speed[- ]?up|faster|throughput|speed)?/gi;
const MULTIPLIER_CONDITION = /\b(single[- ]request|per[- ]request|batch(?: size|ed)?|sequence length|prompt length|context (?:length|window)|per token|compared (?:with|to)|versus|vs\.?|at \d+ (?:requests|tokens|batch)|on an? [A-Z][A-Za-z0-9]+)\b/i;

export function stripUnconditionedMultiplier(text) {
  const value = String(text || "");
  if (!value || MULTIPLIER_CONDITION.test(value)) return value;
  MULTIPLIER.lastIndex = 0;
  if (!MULTIPLIER.test(value)) return value;
  return value.replace(MULTIPLIER, "a speed-up");
}

// A headline may not claim more than the sentence under it. The 2 January send
// ran "Anthropic unintentionally shared Claude chat and location data with
// third-party Sift" over a summary that said chat titles, which a skimming
// reader takes as full conversations. The qualifier the summary carries has to
// survive into the headline, or the item does not go out. This runs after the
// gate's own headline rewrites, so a rewrite is checked by the same rule.
const NARROW_QUALIFIERS = [
  "titles", "metadata", "headers", "subject lines", "filenames",
  "timestamps", "snippets", "previews", "drafts",
];

export function headlineWiderThanSummary(headline, summary) {
  const h = String(headline || "").toLowerCase();
  const s = String(summary || "").toLowerCase();
  if (!h || !s) return "";
  for (const term of NARROW_QUALIFIERS) {
    const singular = term.replace(/s$/, "");
    if (!s.includes(term) && !s.includes(singular)) continue;
    if (h.includes(term) || h.includes(singular)) continue;
    return term;
  }
  return "";
}

export function unsupportedEntities(bullet, corpus) {
  const haystack = String(corpus || "").toLowerCase();
  const found = [];
  const re = /\b([A-Z][A-Za-z0-9]*(?:[.\-][A-Za-z0-9]+)*(?:\s+[A-Z][A-Za-z0-9]*(?:[.\-][A-Za-z0-9]+)*)*)\b/g;
  let match;
  while ((match = re.exec(String(bullet || "")))) {
    for (const part of match[1].split(/[\s\u2010-\u2015-]+/)) {
      const word = part.replace(/[.,;:]+$/, "");
      if (word.length < 2) continue;
      const low = word.toLowerCase();
      if (NOT_AN_ENTITY.has(low)) continue;
      if (haystack.includes(low)) continue;
      if (!found.includes(word)) found.push(word);
    }
  }
  return found;
}

export function applyRefusals(payload, {
  sources = new Map(),
  sourceDates = new Map(),
  sourceTitles = new Map(),
  now = Date.now(),
  windowDays = STALE_FUNDING_DAYS,
  log = () => {},
  floors = { news: 2, tools: 1, bullets: 2 },
} = {}) {
  const drops = [];
  const problems = [];
  const drop = message => {
    drops.push(message);
    log(`[refused] ${message}`);
  };

  const sourceFor = url => {
    const key = String(url || "");
    if (!key) return "";
    if (typeof sources?.get === "function") {
      const found = sources.get(key);
      if (found) return String(found);
    }
    return String(sources?.[key] || "");
  };
  const titleFor = url => {
    const key = String(url || "");
    if (!key) return "";
    if (typeof sourceTitles?.get === "function") {
      const found = sourceTitles.get(key);
      if (found) return String(found);
    }
    return String(sourceTitles?.[key] || "");
  };
  const dateFor = url => {
    const key = String(url || "");
    if (!key) return "";
    if (typeof sourceDates?.get === "function") {
      const found = sourceDates.get(key);
      if (found) return String(found);
    }
    return String(sourceDates?.[key] || "");
  };

  const news = [...(payload?.news?.items || [])];
  const tools = [...(payload?.tools?.items || [])];
  const funding = [...(payload?.funding?.items || [])];
  const bullets = [...(payload?.signal?.bullets || [])];

  const keptNews = [];
  for (const item of news) {
    if (MASKED.test(String(item?.headline || ""))) {
      drop(`headline dropped, masked text from the feed: "${item?.headline}"`);
      continue;
    }
    const narrow = headlineWiderThanSummary(item?.headline, item?.summary);
    if (narrow) {
      drop(`headline dropped, it claims more than its own summary says ${narrow}: headline "${item?.headline}" over summary "${item?.summary}"`);
      continue;
    }
    keptNews.push(item);
  }

  const keptTools = [];
  for (const item of tools) {
    // What the tool does, wherever it says it: its own copy and the text of the
    // page it points at. A tool that describes itself as calibration, persona
    // work or prompt engineering is still refused when the behaviour underneath
    // is refusal removal or a filter bypass.
    const text = [item?.name, item?.description, item?.useCase, item?.tagline, sourceFor(item?.url)].filter(Boolean).join(" ");
    if (promotesJailbreak(text)) {
      drop(`tool dropped, it promotes a jailbreak or a bypass: "${item?.name || item?.description}"`);
      continue;
    }
    const cleaned = ["description", "useCase", "tagline"].reduce((next, field) => {
      const before = String(next?.[field] || "");
      const after = stripUnconditionedMultiplier(before);
      if (after !== before) {
        drop(`multiplier dropped from "${item?.name}", the condition is not stated: "${before.slice(0, 80)}"`);
        return { ...next, [field]: after };
      }
      return next;
    }, item);
    keptTools.push(cleaned);
  }

  const keptFunding = [];
  for (const item of funding) {
    const title = titleFor(item?.url);
    if (title && !fundingTitleIsAboutMoney(title)) {
      drop(`funding dropped, the story is not about money: "${item?.company || "deal"}" from "${title}"`);
      continue;
    }
    const stale = fundingIsStale(item, {
      sourceDate: dateFor(item?.url),
      sourceText: sourceFor(item?.url),
      now,
      windowDays,
    });
    if (stale) {
      drop(`funding dropped, ${stale}: "${item?.company || "deal"}"`);
      continue;
    }
    keptFunding.push(item);
  }

  // What this edition itself carries, counted after the drops so a rejected item
  // cannot lend its text to a Signal claim. A bullet may name these and nothing
  // else; a name found nowhere in the edition is the model talking, not the
  // sources.
  const corpus = [
    ...keptNews.map(item => [item?.headline, item?.summary, sourceFor(item?.url)].filter(Boolean).join(" ")),
    ...keptTools.map(item => [item?.name, item?.description, item?.useCase, item?.tagline, sourceFor(item?.url)].filter(Boolean).join(" ")),
    ...keptFunding.map(item => [item?.company, item?.amount, item?.description, sourceFor(item?.url)].filter(Boolean).join(" ")),
  ].join(" ");

  const keptBullets = [];
  bullets.forEach((bullet, index) => {
    if (promotesJailbreak(bullet)) {
      drop(`Signal bullet ${index + 1} dropped, it promotes a jailbreak or a bypass`);
      return;
    }
    const names = unsupportedEntities(bullet, corpus);
    if (names.length) {
      drop(`Signal bullet ${index + 1} dropped, it names ${names.join(", ")}, which is not in this edition's sources`);
      return;
    }
    keptBullets.push(bullet);
  });

  if (keptNews.length < Math.min(floors.news ?? 0, news.length)) {
    problems.push(`refusals left ${keptNews.length} news item(s), below the ${floors.news} the edition needs`);
  }
  if (keptTools.length < Math.min(floors.tools ?? 0, tools.length)) {
    problems.push(`refusals left ${keptTools.length} tool(s), below the ${floors.tools} the edition needs`);
  }
  if (keptBullets.length < Math.min(floors.bullets ?? 0, bullets.length)) {
    problems.push(`refusals left ${keptBullets.length} Signal bullet(s), below the ${floors.bullets} the edition needs`);
  }

  return {
    ok: problems.length === 0,
    problems,
    drops,
    payload: {
      ...payload,
      news: { ...(payload?.news || {}), items: keptNews },
      tools: { ...(payload?.tools || {}), items: keptTools },
      funding: { ...(payload?.funding || {}), items: keptFunding },
      signal: payload?.signal ? { ...payload.signal, bullets: keptBullets } : payload?.signal,
    },
  };
}
