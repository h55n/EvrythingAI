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
