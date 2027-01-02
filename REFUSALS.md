# Refusal rules

`refusals.js` runs after `gateEdition`, on the issue the gate would have sent. Each rule drops the offending content, logs it with `[refused]` and writes the drop list into the run summary, so an edition always says what it lost and why. The edition is refused outright only when the drops leave it below what it needs to send: two news items, one tool, two Signal bullets.

## The rules

| Rule | Refuses | Why it exists |
| --- | --- | --- |
| Bypass promotion | A tool or Signal bullet whose behaviour is refusal removal or a filter bypass, judged on its own copy **and the page it links to** | The 1 Jan send recommended `gpt-pojia`; its Chinese description is 破甲 and its English README calls it "instruction-boundary calibration ... minimize verbose refusal filler". The generated sentence was the euphemism, so only the source carries the behaviour |
| Stale money | A funding item whose story is older than three days, whose text names an older month and year, or whose title carries no raise or deal word at all | River AI's $1.1B was an August round that reached a January funding slot through a story about the model release |
| Unsupported name | A Signal bullet naming something the edition does not carry, counted after the other drops | The 1 Jan Signal named a "troubled OpenAI super-app" that appears in no source |
| Masked headline | A headline carrying `**` or more from the feed | `The AI Graveyard: A Catalog of ***s That Failed to Deliver` went to a public email |
| Headline wider than its summary | A headline that drops a qualifier its own summary carries (titles, metadata, headers, filenames, timestamps, snippets, previews, drafts). The refusal names both strings | The 2 Jan send ran "shared Claude chat and location data" over a summary that said chat titles, which reads as full conversations |

Repairs, logged rather than dropped: a speed multiplier is removed from a tool's copy unless the same text names its condition ("up to 3.92x" with no "on a single request" becomes "a speed-up").

The headline rule runs after the gate's own headline rewrites, so a headline the gate shortens is held to what its summary supports, not to the looser original.

## Mirrors

Every word added to catch one thing catches something else, so each rule has a case in `tests/refusals.test.js` that must not fire: a big figure that is not an old round, the current month and year, a tool that *detects* jailbreak attempts, a bullet naming an entity the edition carries, and a single asterisk that is a footnote.

## False positives seen in production

- **2 Jan 2027 — headline scope.** Published "Anthropic unintentionally shared Claude chat and location data with third-party Sift" over a body that said chat titles. The body was right, the headline was wider than it, and a reader skimming the headline takes full conversations. The same sentence also tied a two-year window to the location data, which was a separate September 2025 to July 2026 mobile issue. The rule that came out of it compares each headline with its own summary rather than against a source, because the summary is the cheapest statement of what the item actually claims.
- **1 Jan 2027 — money rule, title test.** Dropped "Honasa buys 26% stake more in Couch Commerce for Rs 85 cr" as a story that is not about money, because the vocabulary had acquires, merges, raises, round and stake-less, and no *buys*, *stake*, *picks up*, *crore* or *cr*. The funding section went out empty. Fixed in #17, and the headline is now a test. Anyone adding a money word should check it against this: the obvious synonyms are not the whole list, and the failure is silent — the item simply is not there.
