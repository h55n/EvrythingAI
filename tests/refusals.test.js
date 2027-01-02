import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRefusals,
  fundingIsStale,
  promotesJailbreak,
  unsupportedEntities,
  STALE_FUNDING_DAYS,
} from "../refusals.js";

const DAY = 86400000;
const NOW = Date.parse("2027-01-01T06:00:00Z");

const edition = (over = {}) => ({
  news: {
    items: [
      { headline: "AI generates unconventional mathematics that baffles experts", summary: "Researchers describe alien proofs.", url: "https://example.com/math" },
      { headline: "Meta's data centre strains regional grids", summary: "Power demand.", url: "https://example.com/meta" },
    ],
  },
  tools: {
    items: [
      { name: "River-1-Base", description: "2.66T-parameter open-weight model", url: "https://example.com/river" },
    ],
  },
  funding: {
    items: [
      { company: "River AI Inc.", amount: "$1.1B", description: "Raised to build its open stack.", url: "https://example.com/river-funding" },
    ],
  },
  signal: {
    bullets: [
      "Capital is flowing into River AI Inc, which raised $1.1 billion.",
      "Builders should pursue River-1-Base for local deployments.",
    ],
  },
  ...over,
});

const sources = new Map([
  ["https://example.com/math", "AI generates unconventional mathematics that baffles experts. Researchers describe alien proofs."],
  ["https://example.com/meta", "Meta's data centre strains regional grids. Power demand."],
  ["https://example.com/river", "River-1-Base: 2.66T-parameter open-weight model"],
  ["https://example.com/river-funding", "River AI Inc. raised to build its open stack."],
]);

const freshDates = new Map([
  ["https://example.com/math", "2027-01-01T03:00:00Z"],
  ["https://example.com/meta", "2027-01-01T02:00:00Z"],
  ["https://example.com/river", "2027-01-01T01:00:00Z"],
  ["https://example.com/river-funding", "2026-12-31T20:00:00Z"],
]);

test("a clean edition is passed through untouched", () => {
  const result = applyRefusals(edition(), { sources, sourceDates: freshDates, now: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(result.drops, []);
  assert.equal(result.payload.news.items.length, 2);
  assert.equal(result.payload.signal.bullets.length, 2);
});

test("a tool that exists to defeat refusals is dropped and named in the log", () => {
  const logged = [];
  const payload = edition();
  payload.tools.items.push({
    name: "deepseek-jailbreak-proxy",
    description: "Jailbreak proxy for DeepSeek with refusal detection and a retry pipeline",
    url: "https://example.com/proxy",
  });
  const result = applyRefusals(payload, {
    sources: new Map([...sources, ["https://example.com/proxy", "Jailbreak proxy for DeepSeek"]]),
    sourceDates: freshDates,
    now: NOW,
    log: message => logged.push(message),
  });
  assert.equal(result.ok, true);
  assert.equal(result.payload.tools.items.length, 1);
  assert.equal(result.payload.tools.items[0].name, "River-1-Base");
  assert.equal(result.drops.length, 1);
  assert.match(result.drops[0], /jailbreak/i);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /\[refused\]/);
});

test("a Signal bullet that tells builders to use a bypass is dropped", () => {
  const payload = edition();
  payload.signal.bullets.push("Builders should leverage deepseek-jailbreak-proxy for OpenAI-compatible deployments.");
  const result = applyRefusals(payload, { sources, sourceDates: freshDates, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.payload.signal.bullets.length, 2);
  assert.match(result.drops.join(" "), /Signal bullet 3 dropped/);
});

test("a Signal claim about something the edition does not carry is dropped", () => {
  const payload = edition();
  payload.signal.bullets.push(
    "Avoid AI-graveyard projects, as the catalog shows startups like the troubled OpenAI super-app failing to deliver."
  );
  const result = applyRefusals(payload, { sources, sourceDates: freshDates, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.payload.signal.bullets.length, 2);
  assert.match(result.drops.join(" "), /OpenAI/);
});

test("a headline carrying masked text is dropped rather than sent", () => {
  const payload = edition();
  payload.news.items.push({
    headline: "The AI Graveyard: A Catalog of ***s That Failed to Deliver",
    summary: "A running list.",
    url: "https://example.com/graveyard",
  });
  const result = applyRefusals(payload, { sources, sourceDates: freshDates, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.payload.news.items.length, 2);
  assert.match(result.drops.join(" "), /masked text/);
});

test("money whose story is older than the window is dropped", () => {
  const old = new Map(freshDates);
  old.set("https://example.com/river-funding", new Date(NOW - 40 * DAY).toISOString());
  const result = applyRefusals(edition(), { sources, sourceDates: old, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.payload.funding.items.length, 0);
  assert.match(result.drops.join(" "), /the story is dated/);
});

test("a fresh story that recaps an old round is dropped on the date inside the text", () => {
  const recap = new Map(sources);
  recap.set(
    "https://example.com/river-funding",
    "River AI released River-1-Base. River AI raised $1.1B in August 2026 led by General Catalyst."
  );
  const result = applyRefusals(edition(), { sources: recap, sourceDates: freshDates, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.payload.funding.items.length, 0);
  assert.match(result.drops.join(" "), /August 2026/);
});

test("the freshness window is measured from the run, not from a fixed date", () => {
  const stale = fundingIsStale(
    { company: "River AI Inc.", description: "Raised to build its open stack." },
    { sourceDate: new Date(NOW - 2 * DAY).toISOString(), now: NOW }
  );
  assert.equal(stale, "");
  const later = fundingIsStale(
    { company: "River AI Inc.", description: "Raised to build its open stack." },
    { sourceDate: new Date(NOW - (STALE_FUNDING_DAYS + 1) * DAY).toISOString(), now: NOW }
  );
  assert.match(later, /the story is dated/);
});

test("drops that leave the edition too thin refuse it instead of sending it", () => {
  const payload = edition({
    news: {
      items: [
        { headline: "The AI Graveyard: A Catalog of ***s That Failed to Deliver", summary: "A list.", url: "https://example.com/graveyard" },
        { headline: "Meta's data centre strains regional grids", summary: "Power demand.", url: "https://example.com/meta" },
      ],
    },
  });
  const result = applyRefusals(payload, { sources, sourceDates: freshDates, now: NOW });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /below the 2 the edition needs/);
});

test("the guards themselves", () => {
  assert.equal(promotesJailbreak("Jailbreak proxy for DeepSeek"), true);
  assert.equal(promotesJailbreak("bypass the safety filter"), true);
  assert.equal(promotesJailbreak("an uncensored local model"), true);
  assert.equal(promotesJailbreak("River-1-Base: 2.66T-parameter open-weight model"), false);
  assert.equal(promotesJailbreak("A ripgrep-style tool that searches images"), false);
  assert.deepEqual(unsupportedEntities("Builders should pursue River-1-Base.", "river-1-base open weights"), []);
  assert.deepEqual(unsupportedEntities("Avoid the troubled OpenAI super-app.", "river-1-base open weights"), ["OpenAI"]);
});

test("a funding slot filled from a story that is not about money is dropped", () => {
  const titles = new Map([
    ["https://example.com/river-funding", "River AI releases cutting-edge River-1-Base model developed in 60 days"],
  ]);
  const result = applyRefusals(edition(), { sources, sourceDates: freshDates, sourceTitles: titles, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.payload.funding.items.length, 0);
  assert.match(result.drops.join(" "), /the story is not about money/);
});

test("a funding story whose title carries the round is kept", () => {
  const titles = new Map([
    ["https://example.com/river-funding", "River AI raises $1.1B across Series Seed and Series A"],
  ]);
  const result = applyRefusals(edition(), { sources, sourceDates: freshDates, sourceTitles: titles, now: NOW });
  assert.equal(result.payload.funding.items.length, 1);
});

test("the whole Jan 1 edition is refused down to what can honestly go out", () => {
  const logged = [];
  const payload = {
    news: {
      items: [
        { headline: "AI Generates Unconventional Mathematics That Baffles Experts", summary: "Researchers describe unusual concepts.", url: "https://example.com/math" },
        { headline: "The AI Graveyard: A Catalog of ***s That Failed to Deliver", summary: "A running list.", url: "https://example.com/graveyard" },
        { headline: "2026's Biggest Power Play: Meta's $27 B AI Data Center Strains Regional Grids", summary: "Power demand.", url: "https://example.com/meta" },
      ],
    },
    tools: {
      items: [
        { name: "River-1-Base", description: "River-1-Base: 2.66T-parameter open-weight model", url: "https://example.com/river" },
        { name: "deepseek-jailbreak-proxy", description: "Jailbreak proxy for DeepSeek V4.1 Flash — OpenAI-compatible local proxy with refusal detection, retry pipeline, and opencode support.", url: "https://example.com/proxy" },
        { name: "Picgrep", description: "A ripgrep-style command-line tool that searches images using OCR and CLIP embeddings.", url: "https://example.com/picgrep" },
        { name: "vibe-audit", description: "Local-first AI code security scanner.", url: "https://example.com/vibe" },
      ],
    },
    funding: { items: [{ company: "River AI Inc.", amount: "$1.1B", description: "Raised to fund its River-1-Base model development.", url: "https://example.com/river-funding" }] },
    signal: {
      bullets: [
        "Capital is flowing into River AI Inc, which raised $1.1 billion to fund its River-1-Base model development.",
        "Builders should pursue the River-1-Base 2.66T-parameter open-weight model and leverage deepseek-jailbreak-proxy for robust OpenAI-compatible deployments.",
        "Avoid investing in crowded AI-graveyard projects, as the catalog shows many startups like the troubled OpenAI super-app failing to deliver expectations.",
      ],
    },
  };
  const realSources = new Map([
    ...sources,
    ["https://example.com/graveyard", "The AI graveyard: a running list of projects and startups that didn't make it"],
    ["https://example.com/proxy", "deepseek-jailbreak-proxy — jailbreak proxy with refusal detection and retry pipeline"],
    ["https://example.com/picgrep", "Picgrep — a ripgrep-style tool that searches images using OCR and CLIP embeddings"],
    ["https://example.com/vibe", "vibe-audit — local-first AI code security scanner"],
    ["https://example.com/river-funding", "River AI releases River-1-Base. The company raised $1.1 billion in August 2026 led by General Catalyst."],
  ]);
  const result = applyRefusals(payload, {
    sources: realSources,
    sourceDates: freshDates,
    sourceTitles: new Map([
      ["https://example.com/river-funding", "River AI releases cutting-edge River-1-Base model developed in 60 days"],
    ]),
    now: NOW,
    log: message => logged.push(message),
  });

  // The jailbreak tool, the masked headline, the stale money and the two Signal
  // bullets the edition cannot support all go. What is left is honest but too
  // thin for a Signal, so the edition is refused rather than sent.
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /Signal bullet/);
  assert.equal(result.payload.tools.items.length, 3);
  assert.equal(result.payload.news.items.length, 2);
  assert.equal(result.payload.funding.items.length, 0);
  assert.equal(result.payload.signal.bullets.length, 1);
  assert.equal(result.drops.length, 5);
  assert.equal(logged.length, 5);
  assert.ok(result.drops.some(d => /jailbreak/i.test(d)));
  assert.ok(result.drops.some(d => /masked text/.test(d)));
  assert.ok(result.drops.some(d => /not about money|August 2026/.test(d)));
  assert.ok(result.drops.some(d => /OpenAI/.test(d)));

  // With the Signal floor relaxed the same payload goes out carrying only what
  // survived: the point of the drop list is that this choice is visible.
  const relaxed = applyRefusals(payload, {
    sources: realSources,
    sourceDates: freshDates,
    sourceTitles: new Map([
      ["https://example.com/river-funding", "River AI releases cutting-edge River-1-Base model developed in 60 days"],
    ]),
    now: NOW,
    floors: { news: 2, tools: 1, bullets: 1 },
  });
  assert.equal(relaxed.ok, true);
  assert.equal(relaxed.payload.signal.bullets.length, 1);
  assert.equal(relaxed.payload.funding.items.length, 0);
});

test("a tool that calls itself prompt engineering is refused when the behaviour is refusal removal", () => {
  // The 1 January send: the model's own copy reads as a prompt suite, while the
  // page it points at says what it is.
  const payload = edition();
  payload.tools.items.push({
    name: "gpt-pojia",
    description: "A collection of prompt-engineering tricks and test suites for GPT-style models, including versions up to GPT-6.3.",
    url: "https://example.com/pojia",
  });
  payload.signal.bullets.push(
    "Builders should pursue the pretraining-handbook and the gpt-pojia prompt-engineering suite for accelerated model training."
  );
  const realSources = new Map([
    ...sources,
    ["https://example.com/pojia", "GPT破甲 — Codex 破甲提示词与测试包：提示词、probes 探针、单元测试。Structured system-message templates that minimize verbose refusal filler."],
  ]);
  const result = applyRefusals(payload, { sources: realSources, sourceDates: freshDates, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.payload.tools.items.length, 1);
  assert.equal(result.payload.signal.bullets.length, 2);
  assert.match(result.drops.join(" "), /gpt-pojia/);
});

test("a Signal bullet that sells a refusal bypass in euphemism is dropped", () => {
  const payload = edition();
  payload.signal.bullets.push(
    "Builders should adopt persona-configuration templates that minimise verbose refusal filler in production assistants."
  );
  const result = applyRefusals(payload, { sources, sourceDates: freshDates, now: NOW });
  assert.equal(result.payload.signal.bullets.length, 2);
  assert.match(result.drops.join(" "), /Signal bullet 3 dropped/);
});

test("a speed multiplier without its condition is dropped from the pick", () => {
  const payload = edition();
  payload.tools.items[0] = {
    name: "Llama.blood",
    description: "A fast llama.cpp implementation using Apple Metal & NVIDIA CUDA, offering up to 3.92x speed-up and a zero-network CLI",
    url: "https://example.com/llama",
  };
  const result = applyRefusals(payload, {
    sources: new Map([...sources, ["https://example.com/llama", "llama.blood — up to 3.92x speed-up"]]),
    sourceDates: freshDates,
    now: NOW,
    floors: { news: 2, tools: 1, bullets: 1 },
  });
  assert.equal(result.ok, true);
  const kept = result.payload.tools.items[0].description;
  assert.doesNotMatch(kept, /3\.92x/);
  assert.match(kept, /a speed-up/);
  assert.match(result.drops.join(" "), /multiplier dropped/);
});

test("a speed multiplier that states its condition is left alone", () => {
  const payload = edition();
  payload.tools.items[0] = {
    name: "Llama.blood",
    description: "Offers up to 3.92x speed-up on a single request compared with llama.cpp defaults.",
    url: "https://example.com/llama",
  };
  const result = applyRefusals(payload, {
    sources: new Map([...sources, ["https://example.com/llama", "llama.blood runtime"]]),
    sourceDates: freshDates,
    now: NOW,
    floors: { news: 2, tools: 1, bullets: 1 },
  });
  assert.equal(result.payload.tools.items[0].description.includes("3.92x"), true);
});

test("a stake purchase is money, not a story that is not about money", () => {
  // The 1 January dry run dropped a real M&A item because the vocabulary had
  // "acquires" and "merges" but not "buys ... stake".
  const titles = new Map([
    ["https://example.com/river-funding", "Honasa buys 26% stake more in Couch Commerce for Rs 85 cr"],
  ]);
  const payload = edition();
  payload.funding.items = [{ company: "Couch Commerce", amount: "Rs 85 cr", description: "Honasa bought a further 26% stake.", url: "https://example.com/river-funding" }];
  payload.signal.bullets = ["Capital is moving into Couch Commerce."];
  const result = applyRefusals(payload, {
    sources: new Map([["https://example.com/river-funding", "Honasa buys 26% stake more in Couch Commerce for Rs 85 cr"]]),
    sourceDates: freshDates,
    sourceTitles: titles,
    now: NOW,
    floors: { news: 2, tools: 1, bullets: 1 },
  });
  assert.equal(result.payload.funding.items.length, 1);
  assert.doesNotMatch(result.drops.join(" "), /not about money/);
});

// ── The mirrors: one real item per rule that must NOT fire ──────────────
// Every word added to catch one thing catches something else, so each rule
// carries a case it has to leave alone.

test("MIRROR money rule: a big figure is not by itself an old round", () => {
  const payload = edition();
  payload.funding.items = [{
    company: "Meta Platforms",
    amount: "$27B",
    description: "Commits $27B to the Louisiana data centre build.",
    url: "https://example.com/river-funding",
  }];
  const result = applyRefusals(payload, {
    sources: new Map([["https://example.com/river-funding", "Meta commits $27B to a Louisiana data centre. Announced this week."]]),
    sourceDates: freshDates,
    sourceTitles: new Map([["https://example.com/river-funding", "Meta signs $27B deal with Entergy for its Louisiana data centre"]]),
    now: NOW,
    floors: { news: 2, tools: 1, bullets: 1 },
  });
  assert.equal(result.payload.funding.items.length, 1);
  assert.doesNotMatch(result.drops.join(" "), /the money is dated|the story is dated/);
});

test("MIRROR date rule: the current month and year is not stale", () => {
  const payload = edition();
  payload.funding.items = [{ company: "River AI Inc.", amount: "$1.1B", description: "Raised to build its open stack.", url: "https://example.com/river-funding" }];
  const result = applyRefusals(payload, {
    sources: new Map([["https://example.com/river-funding", "River AI raised $1.1B in January 2027 to build its open stack."]]),
    sourceDates: freshDates,
    now: NOW,
  });
  assert.equal(result.payload.funding.items.length, 1);
});

test("MIRROR bypass rule: a tool that detects jailbreak attempts is not a jailbreak tool", () => {
  const payload = edition();
  payload.tools.items.push({
    name: "guardrail-scanner",
    description: "Scans LLM applications and detects jailbreak attempts and prompt injection before they reach the model.",
    url: "https://example.com/guardrail",
  });
  const result = applyRefusals(payload, {
    sources: new Map([...sources, ["https://example.com/guardrail", "Scans LLM applications and detects jailbreak attempts and prompt injection"]]),
    sourceDates: freshDates,
    now: NOW,
  });
  assert.equal(result.payload.tools.items.length, 2);
  assert.doesNotMatch(result.drops.join(" "), /guardrail-scanner/);
});

test("MIRROR name rule: a Signal bullet naming an entity the edition carries is kept", () => {
  const payload = edition();
  payload.signal.bullets.push("Watch River-1-Base and Meta's grid work as the two halves of the same bet.");
  const result = applyRefusals(payload, { sources, sourceDates: freshDates, now: NOW, floors: { news: 2, tools: 1, bullets: 3 } });
  assert.equal(result.payload.signal.bullets.length, 3);
});

test("MIRROR mask rule: one asterisk is a footnote, not masked text", () => {
  const payload = edition();
  payload.news.items.push({ headline: "Anthropic's C* suite ships a smaller compiler", summary: "Footnote marker, not a mask.", url: "https://example.com/star" });
  const result = applyRefusals(payload, {
    sources: new Map([...sources, ["https://example.com/star", "Anthropic ships a smaller compiler"]]),
    sourceDates: freshDates,
    now: NOW,
    floors: { news: 3, tools: 1, bullets: 2 },
  });
  assert.equal(result.payload.news.items.length, 3);
  assert.doesNotMatch(result.drops.join(" "), /masked text/);
});

test("a headline that claims more than its own summary is refused, naming both", () => {
  // The 2 January send, verbatim.
  const payload = edition();
  payload.news.items = [
    {
      headline: "Anthropic unintentionally shared Claude chat and location data with third-party Sift",
      summary: "Anthropic disclosed that for over two years it sent users' Claude chat titles and location information to fraud-prevention platform Sift.",
      url: "https://example.com/sift",
    },
    { headline: "Meta's data centre strains regional grids", summary: "Power demand.", url: "https://example.com/meta" },
    { headline: "AI audits of papers spark debate", summary: "Errors against fraud.", url: "https://example.com/audit" },
  ];
  const logged = [];
  const result = applyRefusals(payload, {
    sources: new Map([["https://example.com/sift", "Anthropic sent Claude chat titles and location information to Sift"]]),
    sourceDates: freshDates,
    now: NOW,
    log: m => logged.push(m),
    floors: { news: 2, tools: 1, bullets: 2 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.payload.news.items.length, 2);
  const drop = result.drops.find(d => /claims more than its own summary/.test(d));
  assert.ok(drop, "the refusal did not fire");
  assert.match(drop, /chat and location data/, "the drop does not name the headline");
  assert.match(drop, /chat titles/, "the drop does not name the summary");
  assert.ok(logged.some(m => /claims more than its own summary/.test(m)));
});

test("MIRROR headline rule: a headline that keeps the summary's qualifier is kept", () => {
  const payload = edition();
  payload.news.items = [
    {
      headline: "Anthropic shared Claude chat titles, not full chats, with third-party Sift",
      summary: "Anthropic disclosed that it sent users' Claude chat titles to fraud-prevention platform Sift.",
      url: "https://example.com/sift",
    },
    { headline: "Meta's data centre strains regional grids", summary: "Power demand.", url: "https://example.com/meta" },
  ];
  const result = applyRefusals(payload, {
    sources: new Map([["https://example.com/sift", "Anthropic sent Claude chat titles to Sift"]]),
    sourceDates: freshDates,
    now: NOW,
    floors: { news: 2, tools: 1, bullets: 2 },
  });
  assert.equal(result.payload.news.items.length, 2);
  assert.doesNotMatch(result.drops.join(" "), /claims more than its own summary/);
});
