import { readFileSync } from "node:fs";
import { type GiveawayRow, deleteGiveawayRow, giveawayKeywords, giveawayRow, giveawayRows, saveGiveawayRow } from "../db.ts";
import { soleKeyword } from "./match.ts";
import { Refused } from "./posts.ts";

/**
 * What each keyword sends. A keyword comes from one of two places:
 * - the file, data/giveaways.json, read once when the bot starts. It is built from
 *   the notes in giveaways/ by `npm run giveaways`.
 * - the database: the keywords added through /admin/giveaways while the bot
 *   runs ("runtime" keywords). They need no deploy and a restart keeps them.
 *
 * The file's keywords come first. A runtime keyword can't take the place of
 * one, and if a later build puts the same keyword in the file, the file's is
 * the one that is sent.
 *
 * Nothing about the runtime keywords is remembered here between two calls:
 * every question goes to the database, so a keyword added, changed or removed
 * a moment ago counts for the very next comment, tap or DM.
 */

export type Giveaway = {
  /** Finishes "Tap the button below and I'll send you …", from the reel's caption. */
  promise: string;
  /** The note it came from. For a runtime keyword, whatever its sender said: the routine that made it, say. */
  source: string;
  /** The DM, split into messages of at most 1,000 bytes. */
  messages: string[];
};

/** The file's keywords and what each sends. */
export const FILE_GIVEAWAYS: Record<string, Giveaway> = JSON.parse(
  readFileSync(new URL("../../data/giveaways.json", import.meta.url), "utf8"),
);

const FILE_KEYWORDS: ReadonlySet<string> = new Set(Object.keys(FILE_GIVEAWAYS));

const inFile = (keyword: string) => Object.hasOwn(FILE_GIVEAWAYS, keyword);

/** What a keyword sends, or undefined when it isn't a keyword (any more). The file is asked first. */
export function giveawayFor(keyword: string): Giveaway | undefined {
  if (inFile(keyword)) return FILE_GIVEAWAYS[keyword];
  const row = giveawayRow(keyword);
  return row && row.messages.length > 0 ? { promise: row.promise, source: row.source, messages: row.messages } : undefined;
}

/** Every keyword the bot answers right now: the file's and the runtime ones. */
export function knownKeywords(): ReadonlySet<string> {
  const runtime = giveawayKeywords();
  return runtime.length === 0 ? FILE_KEYWORDS : new Set([...FILE_KEYWORDS, ...runtime]);
}

/** How many keywords come from the file, and how many more were added at runtime. */
export function keywordCounts(): { file: number; runtime: number } {
  return { file: FILE_KEYWORDS.size, runtime: giveawayKeywords().filter((keyword) => !inFile(keyword)).length };
}

/** Instagram's limit for one message, in bytes of UTF-8. */
export const MAX_MESSAGE_BYTES = 1000;
/**
 * The promise is a few words inside the teaser, which is one message too:
 * with the longest keyword and a promise of this size it stays well under
 * Instagram's limit.
 */
export const MAX_PROMISE_BYTES = 200;
const MAX_SOURCE_BYTES = 200;
/** With allowSplit. Each message is a call of its own, sent one after the other. */
const MAX_MESSAGES = 5;
const KEYWORD = /^[A-Z0-9]{3,12}$/;

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const when = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** A keyword from the address of a request, or the refusal that says what a keyword looks like. */
function checked(keyword: string): string {
  if (!KEYWORD.test(keyword)) {
    throw new Refused(400, `"${keyword.slice(0, 40)}" can't be a keyword: a keyword is 3 to 12 capital letters or digits, like ASTRYX.`);
  }
  return keyword;
}

/**
 * Whether a DM that says one of two keywords would be taken for the other:
 * the matcher (match.ts) reads AGENTS for AGENT, and one typo in six letters
 * or more.
 */
function alike(a: string, b: string): boolean {
  return soleKeyword(a, new Set([b])) !== null || soleKeyword(b, new Set([a])) !== null;
}

/** What /admin/giveaways shows of a keyword. */
function listed(keyword: string, from: "file" | "runtime", giveaway: Giveaway, full: boolean, row?: GiveawayRow) {
  return {
    keyword,
    from,
    source: giveaway.source,
    promise: giveaway.promise,
    // One number per message: how many there are, and how close each is to the limit.
    bytes: giveaway.messages.map(bytes),
    ...(full ? { messages: giveaway.messages } : {}),
    ...(from === "runtime" && row ? { addedAt: when(row.createdAt), updatedAt: when(row.updatedAt) } : {}),
    ...(from === "file" && row ? { note: "A runtime copy of this keyword is in the database as well. The file's is the one that is sent." } : {}),
    ...(from === "runtime" && giveaway.messages.length === 0 ? { note: "Its text can't be read, so nothing is sent for it. PUT it again, or DELETE it." } : {}),
  };
}

/** Every keyword, in the order of the alphabet, and where each comes from. With `full`, the messages too. */
export function listGiveaways(full = false) {
  const rows = new Map(giveawayRows().map((row) => [row.keyword, row]));
  const all = [
    ...Object.entries(FILE_GIVEAWAYS).map(([keyword, giveaway]) => listed(keyword, "file", giveaway, full, rows.get(keyword))),
    ...[...rows.values()].filter((row) => !inFile(row.keyword)).map((row) => listed(row.keyword, "runtime", row, full, row)),
  ];
  return all.sort((a, b) => (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0));
}

/**
 * Adds a runtime keyword, or replaces what one sends, from the JSON of a
 * request: { promise, messages, source?, allowSplit? }. Whatever is turned
 * down is turned down in a sentence, and then nothing is changed.
 */
export function putGiveaway(keyword: string, input: unknown, now = Date.now()) {
  // Asked before anything else, so that every keyword of the file gets this answer, even one a runtime keyword couldn't be (two letters, say).
  if (inFile(keyword)) {
    throw new Refused(409, `${keyword} is one of the keywords in data/giveaways.json, built at deploy time. Those keep their place: change it in its reel note and deploy, or pick another keyword.`);
  }
  checked(keyword);
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Refused(400, "Send the giveaway as JSON: { promise, messages }.");
  const { promise, messages, source = "api", allowSplit = false } = input as Record<string, unknown>;

  // Kept the way the file's promises are: without the full stop or the 👇 of the caption it was copied from. The teaser adds its own.
  const promised = typeof promise === "string" ? promise.replace(/[\s.!👇]+$/u, "").trim() : "";
  if (!promised) throw new Refused(400, `promise is missing: the few words that finish "Tap the button below and I'll send you …".`);
  if (bytes(promised) > MAX_PROMISE_BYTES) {
    throw new Refused(400, `promise is ${bytes(promised)} bytes. It is a few words inside the teaser, not the DM itself: ${MAX_PROMISE_BYTES} bytes at most.`);
  }

  if (!Array.isArray(messages) || messages.length === 0) throw new Refused(400, "messages is missing: the DM, as a list with one text in it.");
  if (typeof allowSplit !== "boolean") throw new Refused(400, "allowSplit is true or false.");
  const texts = messages.map((message, i) => {
    const text = typeof message === "string" ? message.trim() : "";
    if (!text) throw new Refused(400, `message ${i + 1} is empty: every message is a text.`);
    if (bytes(text) > MAX_MESSAGE_BYTES) {
      throw new Refused(400, `message ${i + 1} is ${bytes(text)} bytes; Instagram takes ${MAX_MESSAGE_BYTES} in one message.`);
    }
    return text;
  });
  if (texts.length > 1 && !allowSplit) {
    throw new Refused(400, `That is ${texts.length} messages, and a giveaway is one DM. Trim it to one, or send "allowSplit": true if it really has to arrive in parts.`);
  }
  if (texts.length > MAX_MESSAGES) throw new Refused(400, `That is ${texts.length} messages; ${MAX_MESSAGES} at most, even with allowSplit.`);

  if (typeof source !== "string" || !source.trim() || bytes(source.trim()) > MAX_SOURCE_BYTES) {
    throw new Refused(400, `source is a few words on where the keyword comes from, ${MAX_SOURCE_BYTES} bytes at most.`);
  }

  const twin = [...knownKeywords()].find((other) => other !== keyword && alike(keyword, other));
  if (twin) {
    throw new Refused(409, `${keyword} reads like ${twin}, which is a keyword already: a DM that says one could get the other's giveaway. Pick another keyword.`);
  }

  const giveaway = { promise: promised, source: source.trim(), messages: texts };
  const replaced = saveGiveawayRow({ keyword, ...giveaway }, now);
  return { ...listed(keyword, "runtime", giveaway, false, giveawayRow(keyword)), replaced };
}

/**
 * Removes a runtime keyword and answers with what it sent, in case it has to
 * be put back. Never one of the file's: those go when a deploy takes them out.
 */
export function removeGiveaway(keyword: string) {
  const row = giveawayRow(keyword);
  if (!row || !deleteGiveawayRow(keyword)) {
    if (inFile(keyword)) {
      throw new Refused(409, `${keyword} is one of the keywords in data/giveaways.json, built at deploy time. It can't be removed here: take it out of its reel note and deploy.`);
    }
    throw new Refused(404, `There is no keyword ${checked(keyword)}.`);
  }
  return {
    keyword,
    removed: { source: row.source, promise: row.promise, messages: row.messages },
    ...(inFile(keyword) ? { note: `That was the runtime copy. ${keyword} is in data/giveaways.json too, and that one is still answered.` } : {}),
  };
}
