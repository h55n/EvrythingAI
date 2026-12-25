// accuracy.js — checks that keep the research step from stating what the source does not say.
// No dependencies: imported by ai.js and by the offline tests.

// ── Model modalities ────────────────────────────────────────────
// What a model accepts and what it produces is settled by the provider's own
// documentation, never by a feed headline. A feed line saying a model handles
// or processes images is a statement about its input; turning that into "image
// generator" invents an output the model may not have. These checks only let a
// media-output claim through when the item's own text makes that same claim.
const MEDIUM = "(?:images?|videos?|audio|voice|speech|music|photos?|pictures?|clips?|frames?)";

const MEDIA_OUTPUT_CLAIM = new RegExp(
  [
    // "generates images", "produces short video", "outputs audio"
    `\\b(?:generat\\w*|produc\\w*|output\\w*|creat\\w*|render\\w*|synthes\\w*|mak(?:e|es|ing))\\s+(?:\\w+\\s+){0,3}${MEDIUM}\\b`,
    // "turns a prompt into short video clips"
    `\\b(?:turns?|converts?|renders?)\\b[^.]{0,40}\\binto\\s+(?:an?\\s+|short\\s+|silent\\s+)?${MEDIUM}\\b`,
    // "text-to-image", "image-to-video", "speech-to-text", "image generation"
    "\\b(?:text|image|video|audio|speech|voice)-to-(?:text|image|video|audio|speech|voice)\\b",
    `\\b(?:image|video|audio|voice|speech)\\s+generation\\b`,
    "\\bgenerative\\s+(?:images?|videos?|audio|voice|speech)\\b",
    // "image generator", "image and video generator", "video-generation model"
    `\\b${MEDIUM}(?:\\s*(?:,|/|or|and|&)\\s*${MEDIUM})*\\s+generat(?:or|ion model)\\b`,
  ].join("|"),
  "i"
);

function mediaNouns(text) {
  const s = String(text || "").toLowerCase();
  const nouns = ["image", "video", "audio", "voice", "speech", "music", "photo", "picture", "clip", "frame"];
  return nouns.filter(n => new RegExp(`\\b${n}`).test(s));
}

/** The media-output claim in this text, or null when it makes none. */
export function modalityClaim(text) {
  const m = String(text || "").match(MEDIA_OUTPUT_CLAIM);
  return m ? m[0] : null;
}

/**
 * True when the text says a model produces a medium that its own source text
 * never says it produces. Describing a model's input ("processes images") is
 * not a claim and is not flagged.
 */
export function hasUnsupportedModalityClaim(text, sourceText) {
  const claim = modalityClaim(text);
  if (!claim) return false;
  const source = String(sourceText || "");
  if (!source) return true;
  const sourceClaim = modalityClaim(source);
  if (!sourceClaim) return true;
  const claimed = mediaNouns(claim);
  return !mediaNouns(sourceClaim).some(n => claimed.includes(n));
}

/**
 * Drop an unsupported media-output claim, falling back to the source's own
 * first sentence (the same shape guardClaims uses for figures). Returns null
 * when even that sentence cannot be used, so the caller can drop the item.
 */
export function guardModalities(text, sourceText) {
  if (!text || !hasUnsupportedModalityClaim(text, sourceText)) return text;
  const first = String(sourceText || "").split(/(?<=[.!?])\s/)[0] || "";
  const safe = modalityClaim(first) ? "" : first.trim();
  if (safe) console.warn(`  [guard] dropped unsupported model capability in: ${String(text).slice(0, 70)}`);
  return safe || null;
}

// ── Funding rounds ──────────────────────────────────────────────
// A raise can be reported as one total that came in across several rounds.
// Labelling that total with a single round is wrong even when the round names
// appear in the text, so a total that spans rounds never carries one round name.
const ROUND_LABEL_RE = /\b(pre-?seed|seed|series\s?[a-f]|angel)\b/gi;
const MULTI_ROUND_RE =
  /\b(?:over|across|in|through|spanning)\s+(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:separate\s+|distinct\s+)?(?:rounds?|financings?)\b|\b(?:multiple|several)\s+(?:rounds?|financings?)\b/i;

function roundLabels(text) {
  return new Set((String(text || "").match(ROUND_LABEL_RE) || []).map(x => x.toLowerCase().replace(/\s+/g, "")));
}

/** Does the source describe this money as coming in across more than one round? */
export function fundingSpansRounds(sourceText) {
  const source = String(sourceText || "");
  const phrase = source.match(MULTI_ROUND_RE);
  if (phrase) {
    const normalized = phrase[0].replace(/^(?:over|in|through|spanning)\s+/i, "across ");
    return { multi: true, phrase: normalized };
  }
  // Two or more round names plus a total phrasing: the amount is the sum, not one round.
  if (roundLabels(source).size >= 2 && /\b(total|combined|altogether|in total|in funding)\b/i.test(source)) {
    return { multi: true, phrase: "" };
  }
  return { multi: false, phrase: "" };
}

/**
 * Replace a single round name on an amount that the source says spans several
 * rounds. The amount stays as reported; only the round label is corrected.
 */
export function guardFundingRound(item, sourceText) {
  if (!item) return item;
  const { multi, phrase } = fundingSpansRounds(sourceText);
  if (!multi) return item;
  const stage = String(item.stage || "").trim();
  if (!/^(pre-?seed|seed|series\s?[a-f]|angel)$/i.test(stage)) return item;
  console.warn(`  [guard] ${item.company || "deal"}: "${stage}" dropped, the amount spans several rounds`);
  return { ...item, stage: phrase };
}

// ── Vendor facts: what the provider's own page says about a model ──────────
// What a model takes in, what it puts out, and the ways it can be run are
// settled by the provider's own page for that model. A feed headline is not
// that page, and a third-party report the vendor has not confirmed is not that
// page either. readVendorFacts turns a page into a small fact record and the
// two guards below hold generated copy to it. loadVendorFacts is the only part
// that touches the network; it takes an injectable fetch so tests stay offline.

const INPUT_MARKER = /\b(?:inputs?|accepts?|takes?|reads?|understands?|analys[ez]es?|process(?:es)?|handles?|works? (?:with|across))\b/i;
const OUTPUT_MARKER = /\b(?:outputs?|generat(?:e|es|ing|ion)|produc(?:e|es|ing)|creat(?:e|es|ing)|render(?:s|ing)?|synthesi[sz](?:e|es|ing))\b/i;
const MULTIMODAL_RE = /\bmulti-?modal\b/i;
const MEDIUM_WORDS = {
  image: /\b(?:images?|vision|photos?|pictures?|screens?)\b/i,
  video: /\b(?:videos?|frames?)\b/i,
  audio: /\b(?:audio|voice|speech|sound|music)\b/i,
  text: /\b(?:text|language|tokens?|words)\b/i,
};
const NOUN_GROUP = {
  image: ["image", "photo", "picture"],
  video: ["video", "clip", "frame"],
  audio: ["audio", "voice", "speech", "music"],
};
const TEXT_ONLY_FRAMING = /\b(?:text[- ]only|language models?|language tasks?|for language|llm)\b/i;
const SELF_HOST_SUPPORT = /\b(?:open weights?|weights?|download|self-host\w*|run locally|llama\.cpp|vllm|ollama|executorch|on-device|quantiz\w*)\b/i;
const SELF_DEPLOY_CONTEXT = /\b(?:vllm|llama\.cpp|executorch|openai-compatible|self-host\w*|your own|deploy\w*|weights?|quantiz\w*)\b/i;
const LOW_END_SUPPORT = /\b(?:consumer gpu|single consumer|compatible macs?|macs?|edge devices?|phones?|tablets?|laptops?|raspberry|on-device|desktop)\b/i;
const API_CLAIM = /\b(?:via|through|on|in|from)\s+(?:the\s+)?(?:[\w.'’-]+\s+){0,3}api\b|\bapi\s+(?:access|key|endpoint)\b/i;
const HOST_CLAIM = /\b(?:self-host\w*|hosted (?:on|by|at)|runs? locally|on-device)\b/i;
const LOW_END_CLAIM = /\b(?:edge(?: devices?)?|on-device|commodity|cheap|laptops?|consumer (?:gpu|hardware|device)|phones?|tablets?|raspberry pi|single consumer|low-cost hardware|small hardware|any gpu)\b/i;
const SELF_DEPLOY_CLAIM = /\b(?:openai-compatible|vllm|llama\.cpp|your own endpoint)\b/i;

function addOnce(list, value) {
  if (!list.includes(value)) list.push(value);
}

// Site navigation repeats model names and capability labels on every page
// ("Create videos", "Generate an image", "Meta Model API"). Those are not
// statements about the model this page documents, so a segment shorter than
// five words only counts when it carries the label itself ("Output | Text").
const MIN_WORDS = 5;
const isSentence = segment => segment.split(/\s+/).filter(Boolean).length >= MIN_WORDS;

/** Strip a fetched page down to its text, keeping line breaks as segment edges. */
export function stripHtml(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|table|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * Read a vendor page into the facts the guards need: which media it says the
 * model accepts, which it says the model produces, whether it calls the model
 * multimodal, and whether the page itself documents self-hosting, a vendor API,
 * or consumer/edge hardware. Anything the page does not state stays false.
 */
export function readVendorFacts(pageText) {
  const segments = String(pageText || "")
    .split(/\r?\n+|(?<=[.!?])\s+(?=[A-Z(])/)
    .map(s => s.trim())
    .filter(Boolean);
  const facts = { inputs: [], outputs: [], multimodal: false, selfHost: false, vendorApi: false, lowEndHardware: false };

  for (const segment of segments) {
    if (MULTIMODAL_RE.test(segment)) facts.multimodal = true;
    if (SELF_HOST_SUPPORT.test(segment)) facts.selfHost = true;
    if (LOW_END_SUPPORT.test(segment)) facts.lowEndHardware = true;
    // An "API" line about deploying the weights yourself is not the vendor
    // serving the model, so it never counts as a vendor API route.
    if (isSentence(segment) && /\bapi\b/i.test(segment) && !SELF_DEPLOY_CONTEXT.test(segment)) facts.vendorApi = true;

    const media = Object.keys(MEDIUM_WORDS).filter(k => MEDIUM_WORDS[k].test(segment));
    if (!media.length) continue;
    const labelled = /\b(?:inputs?|accepts?|takes?|outputs?)\b/i.test(segment);
    if (!isSentence(segment) && !labelled) continue;
    if (INPUT_MARKER.test(segment)) media.forEach(m => addOnce(facts.inputs, m));
    else if (OUTPUT_MARKER.test(segment) && (isSentence(segment) || /\boutputs?\b/i.test(segment))) media.forEach(m => addOnce(facts.outputs, m));
  }
  if (facts.multimodal) ["image", "video", "audio"].forEach(m => addOnce(facts.inputs, m));
  return facts;
}

/**
 * Fetch a model's own page and read its facts. Returns null when the page
 * cannot be read at all, which the guards treat as "no claim is supported".
 * fetchImpl is injectable so the tests never touch the network.
 */
export async function loadVendorFacts(url, fetchImpl = globalThis.fetch) {
  const target = String(url || "").trim();
  if (!/^https?:\/\/[^\s]+$/i.test(target) || typeof fetchImpl !== "function") return null;
  try {
    const res = await fetchImpl(target, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; EvrythingAI-Newsletter/1.0; +https://github.com/h55n/EvrythingAI)",
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res || !res.ok) return null;
    const text = stripHtml(await res.text());
    if (text.replace(/\s+/g, "").length < 80) return null;
    return readVendorFacts(text);
  } catch (err) {
    console.warn(`  [guard] could not read ${target}: ${err.message}`);
    return null;
  }
}

function groupsFor(nouns) {
  return Object.keys(NOUN_GROUP).filter(group => nouns.some(n => NOUN_GROUP[group].includes(n)));
}

/**
 * Guard 1 — modality. The description may not claim an output medium the
 * model's own page does not claim, and may not drop an input the page does
 * claim (calling a multimodal model a "language model" is that mistake).
 * Returns the text when it holds, null when it must not be published.
 */
export function guardModelModality(text, facts) {
  if (!text) return text;
  const claimed = groupsFor(mediaNouns(modalityClaim(text) || ""));
  const supported = (facts && facts.outputs) || [];
  const unsupported = claimed.filter(g => !supported.includes(g));
  if (unsupported.length) {
    console.warn(`  [guard] ${unsupported.join("/")} output claim not on the model's page: ${String(text).slice(0, 70)}`);
    return null;
  }
  const nonTextInput = Boolean(facts && (facts.multimodal || (facts.inputs || []).some(i => i !== "text")));
  const namesNonText = ["image", "video", "audio"].some(g => MEDIUM_WORDS[g].test(text));
  if (nonTextInput && !namesNonText && TEXT_ONLY_FRAMING.test(text)) {
    console.warn(`  [guard] drops the model's input modality: ${String(text).slice(0, 70)}`);
    return null;
  }
  return text;
}

/**
 * Guard 3 — access and deployment. A claim that the model is reachable through
 * an API, that it can be hosted a particular way, or that it runs on consumer or
 * edge hardware needs the model's own page to say so. An unconfirmed report does
 * not count, and neither does open weights on their own.
 */
export function guardAccessClaims(text, facts) {
  if (!text) return text;
  if (API_CLAIM.test(text) && !SELF_DEPLOY_CLAIM.test(text) && !(facts && facts.vendorApi)) {
    console.warn(`  [guard] API route not documented on the model's page: ${String(text).slice(0, 70)}`);
    return null;
  }
  if (HOST_CLAIM.test(text) && !(facts && facts.selfHost)) {
    console.warn(`  [guard] hosting claim not documented on the model's page: ${String(text).slice(0, 70)}`);
    return null;
  }
  if (LOW_END_CLAIM.test(text) && !(facts && facts.lowEndHardware)) {
    console.warn(`  [guard] edge or consumer hardware claim not supported by the serving guide: ${String(text).slice(0, 70)}`);
    return null;
  }
  return text;
}

/**
 * The copy to publish when a model's own page cannot be read: the feed's own
 * headline, verbatim, with nothing added, so the claim belongs to the source
 * rather than to us. Returns null when there is no headline to fall back to, so
 * the caller can drop the item instead of inventing copy.
 */
export function sourceOnlyCopy(item, sourceItem) {
  const title = String(sourceItem?.title || "").trim();
  const first = String(sourceItem?.summary || "").split(/(?<=[.!?])\s/)[0].trim();
  const claimFree = text => Boolean(text) && guardModelModality(text, null) === text && guardAccessClaims(text, null) === text;
  const description = title || (claimFree(first) ? first : "");
  if (!description) return null;
  const useCase = first && first !== description && claimFree(first) ? first : "Worth a look for builders following this space.";
  return { ...item, description, useCase };
}

/**
 * Guard 2 — funding source. Every deal must carry the source URL it was read
 * from, and a round name is only allowed when that source names the same round.
 * A total that the source says came in across several rounds is still handled
 * by guardFundingRound above.
 */
export function guardFundingSource(item, sourceText) {
  if (!item) return null;
  const url = String(item.url || "").trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url)) {
    console.warn(`  [guard] ${item.company || "deal"}: no source url, dropped`);
    return null;
  }
  const stage = String(item.stage || "").trim();
  const round = stage.match(/^(pre-?seed|seed|series\s?[a-f]|angel)$/i);
  if (round && !namesRound(String(sourceText || ""), round[0])) {
    console.warn(`  [guard] ${item.company || "deal"}: "${stage}" is not in the source, dropped`);
    return { ...item, stage: "" };
  }
  return item;
}

function namesRound(source, label) {
  const want = label.toLowerCase().replace(/[\s-]+/g, " ").replace(/ /g, "\\s*");
  return new RegExp(`\\b${want}\\b`, "i").test(source.toLowerCase().replace(/[\s-]+/g, " "));
}

// ── Deal status ─────────────────────────────────────────────────
// A round label says how a deal is funded, never whether it has closed. On
// 20 December the newsletter listed TaskGenie as "undisclosed (acquired)" when
// the company's own release said an agreement to acquire had been signed, with
// the deal expected to close in early 2027. These checks make a status word
// earn its place the same way a round label does.
const STATUS_CLAIM = /\b(?:acquir(?:e|es|ed|ing)|acquisitions?|mergers?|merges?|merged|ipo|initial public offering)\b/i;
// The source may describe the deal in plainer words than the copy does.
const SOURCE_STATUS = /\b(?:acquir(?:e|es|ed|ing)|acquisitions?|mergers?|merges?|merged|ipo|initial public offering|buyout|agreed to buy|to buy|bought|purchases?|purchased)\b/i;
const PENDING_DEAL = /\b(?:agreement to acquire|agreed to acquire|has agreed|to acquire|plans? to acquire|expected to close|expects? to close|expected in (?:early )?\d{4}|aim(?:s)? to close|will close|agreed to buy|plans? to (?:close|buy|complete|finali[sz]e)|by (?:early|late) \d{4}|filed for an? ipo|plans? an? ipo|planned ipo|ipo (?:expected|planned)|subject to (?:closing|approval|regulatory)|pending)\b/i;
const COMPLETED_DEAL = /\b(?:completed|completes|has closed|closed the (?:deal|acquisition|transaction)|finali[sz]ed|has acquired|now owns)\b/i;
const PENDING_WORDING = /\b(?:agreed|agreement|pending|plans?|planned|to close|will close|expected to close|subject to (?:closing|approval|regulatory))\b/i;

/** True when the copy states the deal as done rather than as agreed. */
function statesCompleted(text) {
  const t = String(text || "");
  return /\b(?:has|have|had|was|were|is|are)\s+(?:been\s+)?acquired\b/i.test(t)
    || /(?<!be )\bacquired by\b/i.test(t)
    || /\bacquisition\b/i.test(t)
    || /\bmergers?\b|\bmerged\b/i.test(t)
    || /\bipo\b|initial public offering/i.test(t);
}

function pendingStageLabel(text) {
  if (/\bipo\b|initial public offering/i.test(text)) return "Pending IPO";
  if (/\bmergers?\b|\bmerged\b/i.test(text)) return "Pending merger";
  return "Pending acquisition";
}

/**
 * Rewrite a description so an agreed deal reads as agreed. Keeps the copy when
 * it already says pending; otherwise replaces the completed wording; and falls
 * back to the source's own first sentence when the wording cannot be fixed
 * without inventing something.
 */
function pendingDealCopy(description, source) {
  const desc = String(description || "");
  if (!desc) return desc;
  if (PENDING_WORDING.test(desc)) return desc;
  const rewritten = desc
    .replace(/\b(?:has|have|had|was|were|is|are)\s+(?:been\s+)?acquired by\b/i, "has agreed to be acquired by")
    .replace(/\bacquired by\b/i, "agreed to be acquired by")
    .replace(/\bacquires\b/i, "has agreed to acquire")
    .replace(/\bacquisition of\b/i, "agreement to acquire")
    .replace(/\bmerger\b/i, "proposed merger");
  if (rewritten !== desc && !statesCompleted(rewritten)) return rewritten;
  const first = String(source || "").split(/(?<=[.!?])\s/)[0].trim();
  return first || rewritten;
}

/**
 * Guard 2b — deal status. A deal called acquired, an acquisition, a merger or
 * an IPO needs that status in the source, and when the source says agreement,
 * pending or an expected close the copy has to say so too. A round label alone
 * never carries a status claim.
 */
export function guardDealStatus(item, sourceText) {
  if (!item) return null;
  const stage = String(item.stage || "").trim();
  const description = String(item.description || "").trim();
  if (!STATUS_CLAIM.test(stage) && !STATUS_CLAIM.test(description)) return item;
  const source = String(sourceText || "");
  if (!SOURCE_STATUS.test(source)) {
    console.warn(`  [guard] ${item.company || "deal"}: deal status is not in the source, dropped`);
    return null;
  }
  if (!PENDING_DEAL.test(source) || COMPLETED_DEAL.test(source)) return item;
  console.warn(`  [guard] ${item.company || "deal"}: deal is agreed, not closed, stated as pending`);
  return {
    ...item,
    stage: pendingStageLabel(`${stage} ${description}`),
    description: pendingDealCopy(description, source),
  };
}

// ── Daily-pick provenance ───────────────────────────────────────
// The daily pick's link is copied out of the GitHub search pool, so the link is
// only as trustworthy as the repository behind it. The 25 December 2026 edition
// picked a repo named "dspy" owned by paul-wallac3470, an account registered five
// days earlier, whose description copied the real DSPy tagline and whose README
// offered a Windows installer. Two checks keep that shape out of the pool: a name
// that belongs to a well-known project has to come from that project's own owner,
// and the account behind the repo has to be old enough to have a track record.

// Project name (lower case) → the owner that project actually lives under. Only
// names that one well-known project owns are listed, so a repo sharing a generic
// word is not caught by mistake. Add to this as more impersonations show up.
export const CANONICAL_OWNERS = Object.freeze({
  "dspy": "stanfordnlp",
  "langchain": "langchain-ai",
  "langgraph": "langchain-ai",
  "litellm": "berriai",
  "llama_index": "run-llama",
  "transformers": "huggingface",
  "diffusers": "huggingface",
  "peft": "huggingface",
  "trl": "huggingface",
  "vllm": "vllm-project",
  "ollama": "ollama",
  "llama.cpp": "ggml-org",
  "whisper.cpp": "ggerganov",
  "text-generation-webui": "oobabooga",
  "stable-diffusion-webui": "automatic1111",
  "comfyui": "comfyanonymous",
  "autogen": "microsoft",
  "semantic-kernel": "microsoft",
  "crewai": "crewaiinc",
  "aider": "aider-ai",
  "continue": "continuedev",
  "open-webui": "open-webui",
  "lobe-chat": "lobehub",
  "n8n": "n8n-io",
  "langflow": "langflow-ai",
  "dify": "langgenius",
  "flowise": "flowiseai",
  "gradio": "gradio-app",
  "streamlit": "streamlit",
  "ray": "ray-project",
  "mlflow": "mlflow",
  "uv": "astral-sh",
  "ruff": "astral-sh",
  "fastapi": "fastapi",
  "pydantic": "pydantic",
  "next.js": "vercel",
  "react": "facebook",
  "vue": "vuejs",
  "svelte": "sveltejs",
  "tailwindcss": "tailwindlabs",
  "supabase": "supabase",
  "pytorch": "pytorch",
  "tensorflow": "tensorflow",
  "unsloth": "unslothai",
  "axolotl": "axolotl-ai-cloud",
  "guidance": "guidance-ai",
  "whisper": "openai",
  "qwen": "qwenlm",
  "mistral-inference": "mistralai",
});

// The impersonating account above was five days old when the newsletter linked it.
// Thirty days is long enough that a drive-by account cannot clear the bar and short
// enough that genuine new projects still get picked.
export const MIN_OWNER_ACCOUNT_AGE_DAYS = 30;

/** Owner and repo name from a github.com URL, lower cased. Null for anything else. */
export function repoOwnerAndName(url, title = "") {
  const match = String(url || "").match(/^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)/i);
  if (match) {
    return { owner: match[1].toLowerCase(), name: match[2].replace(/\.git$/i, "").toLowerCase() };
  }
  if (url) return null; // a non-GitHub link (Hugging Face and the like) has no owner to check
  const bare = String(title || "").trim().match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  return bare ? { owner: bare[1].toLowerCase(), name: bare[2].toLowerCase() } : null;
}

// Object.hasOwn, not a plain lookup: CANONICAL_OWNERS inherits from Object.prototype, so a repo
// named "constructor" or "__proto__" would otherwise match a function that is not an owner at all.
function canonicalOwner(name) {
  return Object.hasOwn(CANONICAL_OWNERS, name) ? CANONICAL_OWNERS[name] : null;
}

/** True when a repo carries a well-known project's name but sits under another owner. */
export function isImpersonatingRepo(url, title) {
  const repo = repoOwnerAndName(url, title);
  if (!repo) return false;
  const canonical = canonicalOwner(repo.name);
  return canonical !== null && repo.owner !== canonical;
}

/** True when the account is younger than the floor, or its age cannot be read. */
export function ownerAccountTooNew(createdAt, now = Date.now()) {
  const created = Date.parse(String(createdAt || ""));
  if (!Number.isFinite(created)) return true;
  return (now - created) / 86400000 < MIN_OWNER_ACCOUNT_AGE_DAYS;
}

/**
 * Drop pool items whose repository cannot be trusted. Name collisions with a
 * well-known project are rejected outright; GitHub items also have the account
 * behind them checked, and an account that cannot be read is rejected rather
 * than waved through. Non-GitHub items pass untouched.
 */
export async function filterTrustedRepos(items = [], { fetchUser = null, now = Date.now(), log = () => {} } = {}) {
  const kept = [];
  const rejected = [];
  const accounts = new Map();
  for (const item of items) {
    const repo = repoOwnerAndName(item?.url, item?.title);
    if (!repo) {
      kept.push(item);
      continue;
    }
    if (isImpersonatingRepo(item.url, item.title)) {
      rejected.push({ item, reason: `uses ${canonicalOwner(repo.name)}'s project name ${repo.name} under another owner` });
      continue;
    }
    if (!fetchUser) {
      kept.push(item);
      continue;
    }
    if (!accounts.has(repo.owner)) {
      let account = null;
      try {
        account = await fetchUser(repo.owner);
      } catch {
        account = null;
      }
      accounts.set(repo.owner, account);
    }
    const account = accounts.get(repo.owner);
    if (!account) {
      rejected.push({ item, reason: `owner ${repo.owner} could not be verified` });
      continue;
    }
    if (ownerAccountTooNew(account.created_at, now)) {
      const days = Math.floor((now - Date.parse(account.created_at)) / 86400000);
      rejected.push({ item, reason: `owner ${repo.owner} account is ${Number.isFinite(days) ? `${days} days` : "unreadably"} old (floor ${MIN_OWNER_ACCOUNT_AGE_DAYS})` });
      continue;
    }
    kept.push({ ...item, owner: repo.owner });
  }
  for (const entry of rejected) log(entry.item, entry.reason);
  return { kept, rejected };
}
