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
