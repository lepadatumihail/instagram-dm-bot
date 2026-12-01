/**
 * How the Instagram bot reads captions, comments and DMs. Pure functions, no
 * I/O, so the rules can be tested on their own.
 *
 * Most keywords are ordinary words (TEST, KEY, UI, CHAT), so a comment only
 * counts on a reel whose caption asks for that keyword ("Comment TEST and I'll
 * send you…"): "did you test it?" under another reel sends nothing. A DM counts
 * only when it is the keyword alone ("workflow", "WORKFLOW 🙏"), which is what
 * people type when they ask by message or have no button to tap.
 *
 * People don't always type the keyword exactly, so a word close to it counts
 * too (`likeness`): "API" for APIS, "keys" for KEY, "workflowww", "Wôrkflow",
 * "work flow", and for keywords of six letters or more one typo ("workfow",
 * "mobbim"). Shorter keywords get no typo rule: KEY would take "hey", POWER
 * "lower".
 */

/** The prefix of a quick-reply payload: "GIVE:WORKFLOW". */
const PAYLOAD_PREFIX = "GIVE:";

/** The shortest keyword that one typo is forgiven for. */
const TYPO_MIN = 6;

/** Upper-case words without accents, split on anything that isn't a letter or a digit. */
function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toUpperCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** "WORKFLLOWWW" → "WORKFLOW": a letter typed several times in a row counts once. */
function squeeze(word: string): string {
  return word.replace(/(.)\1+/gu, "$1");
}

/** The forms a keyword is taken in: as it is, with an S, and without its S ("API" for APIS). */
function forms(keyword: string): string[] {
  const k = squeeze(keyword);
  const all = [k, squeeze(`${k}S`)];
  if (k.length > 3 && k.endsWith("S")) all.push(k.slice(0, -1));
  return all;
}

/** Whether two words are at most one letter apart: one added, dropped or changed, or two neighbours swapped. */
function oneEditApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (i === short.length) return true;
  if (short.length < long.length) return short.slice(i) === long.slice(i + 1);
  return (
    short.slice(i + 1) === long.slice(i + 1) ||
    (short[i] === long[i + 1] && short[i + 1] === long[i] && short.slice(i + 2) === long.slice(i + 2))
  );
}

type Likeness = "exact" | "close" | null;

/** How a word reads as the keyword: the keyword itself, close to it, or neither. */
function likeness(word: string, keyword: string, typos: boolean): Likeness {
  if (word === keyword) return "exact";
  const w = squeeze(word);
  const typo = typos && keyword.length >= TYPO_MIN;
  return forms(keyword).some((form) => w === form || (typo && oneEditApart(w, form))) ? "close" : null;
}

/**
 * How a comment reads as the keyword: its best word, or two words in a row
 * that make the keyword ("work flow"). A split keyword must be right otherwise,
 * so "a pi" or "i decide" don't become keywords by a typo.
 */
function textLikeness(text: string, keyword: string): Likeness {
  const w = words(text);
  let best: Likeness = null;
  for (const word of w) {
    const l = likeness(word, keyword, true);
    if (l === "exact") return l;
    best ??= l;
  }
  for (let i = 1; i < w.length && !best; i++) best = likeness(w[i - 1] + w[i], keyword, false) && "close";
  return best;
}

/** The known keywords a caption asks for: "Comment WORKFLOW and I'll send you…" → ["WORKFLOW"]. */
export function captionKeywords(caption: string, known: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const match of caption.matchAll(/\bcomment\s+(?:the\s+word\s+)?["“'‘«]?([\p{L}\p{N}]{2,24})/giu)) {
    const keyword = match[1].normalize("NFKC").toUpperCase();
    if (known.has(keyword)) found.add(keyword);
  }
  return [...found];
}

/** Whether a comment contains the keyword, or a word close to it, in any case. */
export function mentions(text: string, keyword: string): boolean {
  return textLikeness(text, keyword) !== null;
}

/** Which of a reel's keywords a comment asks for: one written exactly first, else one written close to it. */
export function keywordIn(text: string, keywords: readonly string[]): string | undefined {
  let close: string | undefined;
  for (const keyword of keywords) {
    const l = textLikeness(text, keyword);
    if (l === "exact") return keyword;
    if (l) close ??= keyword;
  }
  return close;
}

/**
 * The keyword a DM consists of, or null when it says anything more. A word
 * close to a keyword counts when it is close to that one keyword only.
 */
export function soleKeyword(text: string, known: ReadonlySet<string>): string | null {
  const w = words(text);
  if (w.length === 0 || w.length > 2) return null;
  // Two words count only as one keyword split in two: "work flow".
  const word = w.join("");
  const typos = w.length === 1;
  if (known.has(word)) return word;
  const close = [...known].filter((keyword) => likeness(word, keyword, typos));
  return close.length === 1 ? close[0] : null;
}

export function payloadFor(keyword: string): string {
  return PAYLOAD_PREFIX + keyword;
}

/** The keyword in a quick-reply or postback payload, or null for anything else. */
export function keywordFromPayload(payload: string | undefined, known: ReadonlySet<string>): string | null {
  if (!payload?.startsWith(PAYLOAD_PREFIX)) return null;
  const keyword = payload.slice(PAYLOAD_PREFIX.length);
  return known.has(keyword) ? keyword : null;
}

/** Instagram's timestamps end in "+0000", which not every parser takes. */
export function parseTime(timestamp: string): number {
  return Date.parse(timestamp.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
}
