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

// ── Operating status ────────────────────────────────────────────
// A closure is not a funding event. On 31 December 2026 the 12:35 edition listed
// Minus Zero as a fresh "$3M" and told the Signal that "capital is flowing" to
// it, when the source was reporting that the company had shut down.
// guardDealStatus could not catch it: that guard only fires on acquisition and
// IPO words. These checks make a closure in the source disqualify the item as a
// raise, and refuse a Signal bullet that turns one into new money.
const CLOSURE = /\b(?:shut(?:s|ting)?\s+down|shut\s+its\s+doors|shut\s+up\s+shop|ceased\s+operations|ceases\s+operations|halted\s+operations|halts\s+operations|wound\s+down|winding\s+down|winds\s+down|in\s+insolvency|insolven(?:t|cy)|bankrupt(?:cy)?|in\s+administration|dissolved|in\s+liquidation|liquidat(?:es|ed|ing|ion)|laid\s+off|lays\s+off|layoffs?|pulled\s+the\s+plug|sunset(?:s|ted)?|discontinued)\b/i;

// A closure of a product, a plant, a pilot or a tier is not a closure of the
// company. The object straight after the verb decides, so "shut down its free
// tier" and "shut down the pilot" leave the item alone.
const CLOSURE_OBJECT = /^\s+(?:its|their|the|a|an|our)\s+([a-z0-9][a-z0-9'-]*)/i;
const COMPANY_ITSELF = new Set(["operations", "operation", "business", "doors", "shop", "company", "firm", "startup", "start-up", "unit", "subsidiary", "trading"]);

const RAISE_CLAIM = /\b(?:rais(?:e|es|ed|ing)|funding|round|backed|invests?|invested|secur(?:e|es|ed)|clos(?:e|es|ed|ing)|lands?|landed|bags?|bagged|fresh\s+capital|new\s+capital|capital\s+is\s+flowing)\b/i;
const PRIOR_MONEY = /\b(?:had|has|have|previously|earlier|before|former)\s+(?:\w+\s+){0,2}(?:raised|secured|closed|landed|bagged)\b/i;

function sentencesOf(text) {
  return String(text || "").split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
}

/**
 * True when the source says the company itself stopped operating. The closure
 * has to sit in a sentence that names the company, and it must not take a
 * product, plant or pilot as its object.
 */
export function companyClosedInSource(company, sourceText) {
  const name = String(company || "").trim();
  if (!name) return false;
  const first = name.split(/\s+/)[0];
  for (const sentence of sentencesOf(sourceText)) {
    if (!mentions(sentence, name) && !(first.length > 3 && mentions(sentence, first))) continue;
    const re = new RegExp(CLOSURE.source, "gi");
    let match;
    while ((match = re.exec(sentence))) {
      const after = sentence.slice(match.index + match[0].length);
      const object = after.match(CLOSURE_OBJECT);
      if (object && !COMPANY_ITSELF.has(object[1].toLowerCase())) continue;
      return true;
    }
  }
  return false;
}

/**
 * Guard 2c — operating status. An item whose source says the company shut down
 * or ceased operating is not a raise: drop it. The exception is copy that puts
 * the money in the past ("had raised", "previously raised"), which is what a
 * closure story about an old round actually says.
 */
export function guardOperatingStatus(item, sourceText) {
  if (!item) return item;
  const source = String(sourceText || "");
  if (!source) return item;
  const company = String(item.company || "").trim();
  if (!company) return item;
  if (!companyClosedInSource(company, source)) return item;
  const copy = `${item.amount || ""} ${item.stage || ""} ${item.description || ""}`;
  if (PRIOR_MONEY.test(copy)) return item;
  console.warn(`  [guard] ${company}: source reports the company closed, not a raise`);
  return null;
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

// ── Edition gate ────────────────────────────────────────────────
// Every guard above reads one item against its own source. The errors that
// reached the inbox on 29 and 30 December 2026 were only visible across the
// whole issue: one company counted twice under two names (Robbyant and Ant
// Lingbo, one CNY 6 billion Series A), an investor printed as the lead of a
// round its own announcement says it only joined (Ant Group), and a project's
// marketing figure printed as a measured result (OpenHawk's "10x cheaper").
// gateEdition reads the assembled issue before it is sent: it repairs what can
// be repaired without inventing anything, and refuses the issue when a problem
// is left over so the run retries instead of sending it.

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── (a) two names, one company ─────────────────────────────────
// Spellings that are certainly one company, and the name to keep. Only certain
// pairs belong here; add to this as more show up, the same way CANONICAL_OWNERS
// grows. The spellings are kept as written so the Signal can be read for them.
export const COMPANY_ALIASES = Object.freeze({
  "Robbyant": "Robbyant",
  "Ant Lingbo": "Robbyant",
  "Ant Lingbo Technology": "Robbyant",
  "Shanghai Ant Lingbo Technology": "Robbyant",
});

// Words that describe the kind of company rather than which company it is:
// "Grana.ai", "Grana AI" and "Grana Technologies" are one company.
const COMPANY_NOISE = /\b(?:inc|incorporated|corp|corporation|co|company|ltd|limited|llc|llp|plc|gmbh|ag|sa|nv|bv|pte|pvt|private|holdings?|group|technolog(?:y|ies)|tech|labs?|laborator(?:y|ies)|systems?|solutions?|software|platforms?|studios?|ventures?|capital|partners?|ai)\b\.?/g;

/** The company name with punctuation, legal form and descriptors removed. */
export function normalizeCompany(name) {
  const base = String(name || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!base) return "";
  const trimmed = base.replace(COMPANY_NOISE, " ").replace(/\s+/g, " ").trim();
  return (trimmed || base).replace(/\s+/g, "");
}

const ALIAS_BY_NAME = new Map(
  Object.entries(COMPANY_ALIASES).map(([name, canonical]) => [normalizeCompany(name), canonical])
);
const ALIAS_SPELLINGS = (() => {
  const byCanonical = new Map();
  for (const [name, canonical] of Object.entries(COMPANY_ALIASES)) {
    if (!byCanonical.has(canonical)) byCanonical.set(canonical, []);
    byCanonical.get(canonical).push(name);
  }
  return byCanonical;
})();

// The repo's canonical-owner data, keyed the way a company name normalises, so
// a known project resolves to the organisation behind it and not to its spelling.
const CANONICAL_OWNERS_BY_NAME = new Map(
  Object.entries(CANONICAL_OWNERS).map(([name, owner]) => [normalizeCompany(name), owner])
);

/** The key two entries share when they are the same company. */
export function companyKey(name, url = "") {
  const normalized = normalizeCompany(name);
  if (!normalized) return "";
  const alias = ALIAS_BY_NAME.get(normalized);
  if (alias) return "company:" + normalizeCompany(alias);
  const known = CANONICAL_OWNERS_BY_NAME.get(normalized);
  if (known) return "owner:" + known;
  const repo = repoOwnerAndName(url);
  const byRepo = repo ? CANONICAL_OWNERS_BY_NAME.get(normalizeCompany(repo.name)) : null;
  if (byRepo) return "owner:" + byRepo;
  return "company:" + normalized;
}

/** True when two names are one company. */
export function sameCompany(a, b, urlA = "", urlB = "") {
  const key = companyKey(a, urlA);
  return Boolean(key) && key === companyKey(b, urlB);
}

function mentions(text, name) {
  const needle = String(name || "").trim();
  if (!needle) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:[^a-z0-9]|$)`, "i").test(String(text || ""));
}

/** Fold a duplicate entry into the one that stays, keeping what it knows. */
function mergeDealEntries(kept, extra) {
  const longer = (a, b) => (String(b || "").length > String(a || "").length ? b : a);
  const solid = value => value && !/^(?:undisclosed|unknown)$/i.test(String(value).trim());
  return {
    ...kept,
    amount: solid(kept.amount) ? kept.amount : extra.amount || kept.amount,
    stage: solid(kept.stage) ? kept.stage : extra.stage || kept.stage,
    investors: solid(kept.investors) ? kept.investors : extra.investors || kept.investors,
    description: longer(kept.description, extra.description),
  };
}

// ── (b) who the source says led the round ──────────────────────
const LEAD_PHRASE = /\b(?:led by|co-?led|lead investor|lead backer|led the (?:round|financing)|leading the (?:round|financing)|anchored by)\b/i;
// Words that establish a part in the round and nothing more. A source using only
// these never says the investor led it.
const PARTICIPATION = /\b(?:also (?:took part|participated|joined|invested|backed)|participated|took part|joined the (?:round|financing)|with participation from|participation from|among (?:the )?(?:investors|backers)|backers? include|investors? include|backed by|backing from)\b/i;

function investorNames(text) {
  return String(text || "")
    .split(/\s*(?:,|;|\/|&|\band\b|\bplus\b|\bwith\b)\s*/i)
    .map(part => part.replace(/^(?:the|led by|co-led by)\s+/i, "").trim())
    .filter(part => part.length > 1 && !/^(?:others?|other investors?|several|various|multiple|undisclosed|n\/a)$/i.test(part));
}

/** Does the source attach a lead role to this name? */
function namesLead(source, name) {
  const text = String(source || "").toLowerCase();
  const needle = String(name || "").toLowerCase().trim();
  if (!needle) return false;
  let at = text.indexOf(needle);
  while (at !== -1) {
    const before = text.slice(Math.max(0, at - 70), at);
    const after = text.slice(at + needle.length, at + needle.length + 70);
    if (LEAD_PHRASE.test(before)) return true;
    if (/\b(?:led|leads|co-led|leading)\b/i.test(after) && !PARTICIPATION.test(after.slice(0, 30))) return true;
    at = text.indexOf(needle, at + 1);
  }
  return false;
}

/**
 * Guard (b) — who led. An investor may be printed as the lead only when the
 * source attaches a lead role to that name. A source saying the investor "also
 * took part" establishes participation, and participation printed under "Lead:"
 * is the error the 30 December issue carried for Ant Group.
 */
export function guardLeadClaim(item, sourceText) {
  if (!item) return item;
  const investors = String(item.investors || "").trim();
  const description = String(item.description || "").trim();
  const source = String(sourceText || "");
  let next = item;

  if (investors) {
    const names = investorNames(investors);
    const supported = Boolean(source) && names.some(name => namesLead(source, name));
    if (!supported) {
      console.warn(`  [gate] ${item.company || "deal"}: "${investors}" dropped as lead, the source does not say it led`);
      next = { ...next, investors: "" };
    }
  }

  if (/\b(?:co-?led|led|lead investor)\b/i.test(description)) {
    const named = investorNames(description.replace(/^.*?\b(?:led|co-?led)\s+by\s+/i, ""));
    const supported = Boolean(source) && named.length > 0 && namesLead(source, named[0]);
    if (!supported) {
      console.warn(`  [gate] ${item.company || "deal"}: "led by" softened, the source does not say it led`);
      next = { ...next, description: description.replace(/\b(?:co-?led|led)\s+by\b/i, "backed by") };
    }
  }
  return next;
}

// ── (b2) a state the source has not reached yet ────────────────
// The 29 December issue said Springer Nature's platforms "were offline for three
// days" when the publisher had only said restoration was expected in phases and
// the systems were still suspended. A finished state is a claim like any other.
const RESTORATION_DONE = /\b(?:outage (?:is |was )?(?:over|ended|resolved)|(?:has|have) (?:been )?(?:fully )?(?:recovered|restored)|(?:services?|systems?|platforms?|access) (?:is|are|was|were) (?:fully )?(?:back|restored|online again)|back online|resumed (?:service|services|operations)|restored (?:service|access)|(?:was|were) (?:down|offline|unavailable) for (?:one|two|three|four|five|six|seven|eight|nine|ten|\d+) (?:days?|hours?))\b/i;
const RESTORATION_PENDING = /\b(?:phased (?:approach|restoration|return|rollout)|in (?:a )?phases|will (?:be )?(?:reinstat\w*|restor\w*)|once (?:the )?(?:investigation|this|these)s? (?:is|are) (?:complete|finished)|expected to (?:be restored|return|resume)|anticipated that|remain(?:s)? (?:suspended|down|offline)|still (?:down|offline|suspended)|no indication of when|not yet (?:restored|back)|coming week)\b/i;
// "plans to bring its systems back online" is a promise, not a recovery, so only
// a settled past state counts here.
const RESTORATION_CONFIRMED = /\b(?:has (?:been )?(?:fully )?restored|have (?:been )?(?:fully )?restored|services? (?:are|is) (?:fully )?(?:restored|back up)|outage (?:is )?over|resumed (?:service|operations)|fully restored|access (?:has been|was) restored)\b/i;

/**
 * Guard (b2) — a state the source has not reached. When the copy says an outage
 * ended and the cited source only says restoration is expected or phased, the
 * copy is brought back to what the source establishes.
 */
export function guardRestorationClaim(text, sourceText) {
  const copy = String(text || "");
  if (!copy || !RESTORATION_DONE.test(copy)) return text;
  const source = String(sourceText || "");
  if (!source) return text;
  if (!RESTORATION_PENDING.test(source) || RESTORATION_CONFIRMED.test(source)) return text;
  const repaired = copy
    .replace(/\b(was|were)\s+(down|offline|unavailable)\s+for\s+([^.;,]+)/i, "have been $2 for at least $3")
    .replace(/\b(?:has|have)\s+(?:been\s+)?(?:fully\s+)?recovered\b/i, "is still being restored")
    .replace(/\b(?:services?|systems?|platforms?|access)\s+(?:is|are|was|were)\s+(?:fully\s+)?(?:back|restored|online again)\b/i, "is being restored in phases")
    .replace(/\b(?:the\s+)?outage\s+(?:is|was)\s+(?:over|ended|resolved)\b/i, "the outage is still in progress")
    .replace(/\bback online\b/i, "being brought back in phases")
    .replace(/\b(?:resumed|restored)\s+(?:service|services|operations|access)\b/i, "begun a phased restoration");
  if (repaired === copy) return text;
  console.warn(`  [gate] a finished state the source has not reached: ${copy.slice(0, 70)}`);
  return repaired;
}

// ── (c) a vendor's own number, printed as a measured result ────
// "10x cheaper than PostHog" is the OpenHawk README's line about itself, and its
// own cost table puts the first tier at 5x. A comparative figure that came from
// the producer's own material has to name the producer in the copy.
const COMPARATIVE_FIGURE = /(?:\b\d+(?:[.,]\d+)?\s?(?:x|times)\b|\b\d+(?:[.,]\d+)?\s?(?:%|percent)\b)\s*(?:cheaper|faster|better|lower|less|more|smaller|easier|quicker|higher|bigger|leaner)/i;
const ATTRIBUTION = /\b(?:claims?|claimed|says|said|according to|by its own|own (?:figures|estimate|estimates|benchmarks?|readme|docs?|page|numbers|tests?|measurements?)|self-reported|the (?:company|project|vendor|team|maker|developer)s? (?:says|claims|puts|estimates|reports))\b/i;

/** Is this figure in the text the claim was read from? */
function figureInSource(figure, source) {
  const number = String(figure || "").match(/\d+(?:[.,]\d+)?/);
  if (!number) return false;
  const value = number[0].replace(",", ".").replace(".", "\\.");
  const unit = /(?:\d\s?(?:x|times))\b/i.test(figure) ? "(?:x|times)" : "(?:%|percent)";
  return new RegExp(`\\b${value}\\s?${unit}`, "i").test(String(source || ""));
}

/** Who published the page an item links to. */
export function producerFromUrl(url) {
  const repo = repoOwnerAndName(url);
  if (repo) return { name: repo.name, label: "its own README" };
  const host = String(url || "").match(/^https?:\/\/(?:www\.)?([^/?#]+)/i);
  if (!host) return { name: "", label: "its own figures" };
  const brand = host[1].toLowerCase().split(".").slice(0, -1).join(".");
  return { name: brand, label: "its own figures" };
}

/** Drop the clause that carries an unattributable comparative figure. */
function stripFigureClause(text, figure) {
  const at = text.search(COMPARATIVE_FIGURE);
  if (at === -1) return text;
  const before = text.slice(0, at);
  const after = text.slice(at);
  const opener = before.match(/^(.*?)(?:\s+(?:that(?:'s| is)?|which|and)\s*)$/i);
  const head = opener ? opener[1] : before;
  const clause = after.match(/^[^.;!?]*/);
  const rest = clause ? after.slice(clause[0].length) : "";
  const out = (head.replace(/[\s,]+$/, "") + rest).trim();
  return out || head.trim();
}

/**
 * Guard (c) — the producer of a number. A comparative figure that came from the
 * producer's own page may stay only when the copy names where it came from.
 * Where the sentence can carry that, the producer is named in it; where it
 * cannot, the claim is dropped rather than printed as a measured result.
 */
export function guardVendorFigure(text, { source = "", producer = "", label = "its own figures", selfPublished = true } = {}) {
  const copy = String(text || "");
  const figure = copy.match(COMPARATIVE_FIGURE);
  if (!figure) return text;
  const at = copy.search(COMPARATIVE_FIGURE);
  const before = copy.slice(Math.max(0, at - 60), at);
  const named = ATTRIBUTION.test(before) || (producer && new RegExp(`\\b${escapeRegExp(producer)}\\b`, "i").test(before));
  if (named) return text;
  // A figure that is nowhere in the source is guardClaims' business, not this one.
  if (!figureInSource(figure[0], source)) return text;
  // Where the page is the producer's own, every comparative figure on it is the
  // producer's claim. Where it is a publication's report, only a figure the
  // report itself credits to a company is that company's claim; a publication's
  // own measurement is left alone.
  if (!selfPublished) {
    const inSource = String(source).search(new RegExp(escapeRegExp(figure[0]), "i"));
    const sourceBefore = inSource === -1 ? "" : String(source).slice(Math.max(0, inSource - 60), inSource);
    if (!ATTRIBUTION.test(sourceBefore)) return text;
  }
  const attributed = selfPublished ? copy.replace(
    new RegExp(`\\bthat(?:'s| is)\\s+(?=${escapeRegExp(figure[0])})`, "i"),
    `that ${label} puts at `
  ) : copy;
  if (attributed !== copy) {
    console.warn(`  [gate] named the source of a marketing figure: ${attributed.slice(0, 70)}`);
    return attributed;
  }
  const stripped = stripFigureClause(copy, figure[0]);
  if (stripped && stripped !== copy) {
    console.warn(`  [gate] dropped an unattributed comparative figure: ${copy.slice(0, 70)}`);
    return stripped;
  }
  return text;
}

// ── The gate ───────────────────────────────────────────────────
/**
 * Read a whole issue against its sources. `sources` maps an item's url to the
 * text it was read from (the feed's title and summary, or the vendor's page).
 * Returns the repaired issue, the repairs made, and the problems left; `ok` is
 * false when anything is left, and the caller must not send that issue.
 */
export function gateEdition(payload, { sources = new Map(), log = () => {} } = {}) {
  const problems = [];
  const repairs = [];
  const note = message => {
    repairs.push(message);
    log(message);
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

  const news = { ...(payload?.news || {}), items: [...(payload?.news?.items || [])] };
  const tools = { ...(payload?.tools || {}), items: [...(payload?.tools?.items || [])] };
  const fundingItems = [...(payload?.funding?.items || [])];
  const bullets = [...(payload?.signal?.bullets || [])];

  // (a) one company under two names, counted twice
  const byKey = new Map();
  const deduped = [];
  for (const item of fundingItems) {
    const key = companyKey(item?.company, item?.url);
    const first = key ? byKey.get(key) : null;
    if (!first) {
      if (key) byKey.set(key, item);
      deduped.push(item);
      continue;
    }
    const merged = mergeDealEntries(first, item);
    const at = deduped.indexOf(first);
    if (at >= 0) deduped[at] = merged;
    byKey.set(key, merged);
    note(`${first.company} and ${item.company} are one company; kept one entry`);
  }

  // The Signal names companies too, and a bullet naming both spellings counts the
  // same round twice even when the funding list above it is already deduped.
  const fundingNames = [...new Set(fundingItems.map(item => String(item?.company || "").trim()).filter(Boolean))];
  bullets.forEach((bullet, index) => {
    for (const [canonical, spellings] of ALIAS_SPELLINGS) {
      const present = spellings.filter(spelling => mentions(bullet, spelling));
      if (present.length > 1) {
        problems.push(`Signal bullet ${index + 1} names ${present.join(" and ")} as two companies; they are one (${canonical})`);
      }
    }
    for (let i = 0; i < fundingNames.length; i++) {
      for (let j = i + 1; j < fundingNames.length; j++) {
        const [a, b] = [fundingNames[i], fundingNames[j]];
        if (a.toLowerCase() === b.toLowerCase()) continue;
        // spellings the alias list already covers are reported above
        if (ALIAS_BY_NAME.has(normalizeCompany(a)) || ALIAS_BY_NAME.has(normalizeCompany(b))) continue;
        if (!mentions(bullet, a) || !mentions(bullet, b)) continue;
        if (sameCompany(a, b)) problems.push(`Signal bullet ${index + 1} names ${a} and ${b} as two companies; they are one`);
      }
    }
  });

  const fixText = (item, fields, { selfPublished = true } = {}) => {
    let next = item;
    const source = sourceFor(item?.url);
    const producer = producerFromUrl(item?.url);
    const name = item?.company || item?.name || item?.headline || "item";
    for (const field of fields) {
      const text = String(next?.[field] || "");
      if (!text) continue;
      const figure = guardVendorFigure(text, { source, producer: producer.name, label: producer.label, selfPublished });
      if (figure !== text) {
        note(`${name}: named the producer of a figure in ${field}`);
        next = { ...next, [field]: figure };
      }
      const state = guardRestorationClaim(String(next?.[field] || ""), source);
      if (state !== String(next?.[field] || "")) {
        note(`${name}: a finished state the source has not reached, in ${field}`);
        next = { ...next, [field]: state };
      }
    }
    return next;
  };

  const newsItems = news.items.map(item => fixText(item, ["headline", "summary"], { selfPublished: false }));
  const toolItems = tools.items.map(item => fixText(item, ["description", "useCase", "tagline"]));
  const fundingOut = deduped.map(item => {
    const source = sourceFor(item?.url);
    const led = guardLeadClaim(item, source);
    if (led !== item) note(`${item.company || "deal"}: the lead role was not in the source`);
    return fixText(led, ["description"], { selfPublished: false });
  });

  // (d) a closure sold as new money. The Signal is generated text and the list
  // above it is separately sourced, so a bullet naming a company the source says
  // has shut down, in the language of a fresh raise, refuses the issue: the
  // wording cannot be repaired without rewriting what the model said about money.
  bullets.forEach((bullet, index) => {
    for (const item of fundingItems) {
      const company = String(item?.company || "").trim();
      if (!company || !mentions(bullet, company)) continue;
      if (!companyClosedInSource(company, sourceFor(item?.url))) continue;
      if (!RAISE_CLAIM.test(String(bullet))) continue;
      problems.push(`Signal bullet ${index + 1} presents ${company} as raising money; the source reports the company shut down`);
    }
  });

  return {
    ok: problems.length === 0,
    problems,
    repairs,
    payload: {
      ...payload,
      news: { ...news, items: newsItems },
      tools: { ...tools, items: toolItems },
      funding: { ...(payload?.funding || {}), items: fundingOut },
      signal: payload?.signal ? { ...payload.signal, bullets } : payload?.signal,
    },
  };
}
