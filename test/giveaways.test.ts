import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { HOUR, MINUTE } from "../src/config.ts";
import { closeDb, commentStatus, getPost, kvGet, kvSet, openDb, queueDelivery, saveGiveawayRow, stats } from "../src/db.ts";
import { FILE_GIVEAWAYS, giveawayFor, keywordCounts, knownKeywords, MAX_MESSAGE_BYTES, MAX_PROMISE_BYTES } from "../src/instagram/giveaways.ts";
import { allPosts, runPosts, saveVideo } from "../src/instagram/posts.ts";
import { idle, resetQueue } from "../src/instagram/queue.ts";
import { sweep } from "../src/instagram/sweep.ts";
import { BUTTON, teaser } from "../src/instagram/teaser.ts";
import { comment, dm, runQueue, tap } from "./events.ts";
import { igTime, isDm, startMockGraph } from "./mock-graph.ts";

/**
 * Keywords added while the bot runs, through /admin/giveaways. Everything goes
 * over HTTP to one bot that stays up, as it does on the server: the keyword is
 * added with a PUT, and the comment, the tap and the DM arrive as signed
 * webhooks after it.
 */

const mock = await startMockGraph();
Object.assign(process.env, {
  IG_GRAPH_BASE: mock.base,
  IG_ACCESS_TOKEN: "seed-token",
  IG_APP_SECRET: "ig-secret",
  ADMIN_KEY: "admin-key",
  POSTS_DIR: mkdtempSync(join(tmpdir(), "instagram-dm-bot-posts-")),
});
delete process.env.TELEGRAM_BOT_TOKEN;

// Reels whose captions ask for a keyword that isn't in data/giveaways.json. One reel per test: the bot keeps a caption for ten minutes.
for (const reel of ["R1", "R2", "R3", "R4", "R5", "R6"]) {
  mock.state.captions[reel] = "A new tool, and it's free.\n\nComment ASTRYX and I'll send you the repo and the install steps 👇";
}

const webhooks: Promise<string[]>[] = [];
const server = createApp({ onWebhook: (done) => webhooks.push(done) });
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  server.close();
  server.closeAllConnections();
  await mock.close();
});

beforeEach(() => {
  closeDb();
  openDb(":memory:");
  resetQueue();
  mock.reset();
  // As on the live bot, which has long known that private replies take the button.
  kvSet("private_reply_buttons", "yes");
});
afterEach(() => idle());

/** What a runtime keyword is given: the words that finish the teaser, the DM, and who made it. */
const ASTRYX = {
  promise: "the repo and the install steps",
  messages: ["Here it is: https://example.com/astryx\n\nInstall it with:\nnpx astryx init"],
  source: "factory",
};
const FILE_COUNT = Object.keys(FILE_GIVEAWAYS).length;
const size = (text: string) => Buffer.byteLength(text, "utf8");

type Listed = { keyword: string; from: string; source: string; promise: string; bytes: number[]; messages?: string[]; addedAt?: string; updatedAt?: string; note?: string; replaced?: boolean };

const auth = { authorization: "Bearer admin-key" };
const admin = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { ...init, headers: { ...auth, ...init.headers } });
/** PUT /admin/giveaways/:keyword. A string goes as it is, for what isn't JSON; anything else as its JSON. */
const put = (keyword: string, body: unknown) => admin(`/admin/giveaways/${keyword}`, { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) });
const remove = (keyword: string) => admin(`/admin/giveaways/${keyword}`, { method: "DELETE" });
const list = async (query = "") => (await (await admin(`/admin/giveaways${query}`)).json()) as Listed[];
/** An answer as its status and its sentence. */
const said = async (res: Response) => `${res.status} ${(await res.text()).trim()}`;
const dms = () => mock.calls.filter(isDm).map((c) => [c.body.recipient.id, c.body.message.text]);
/** No refused call left anything behind: no runtime keyword in the list, none for the matcher. */
async function nothingStored(): Promise<void> {
  assert.deepEqual(
    (await list()).filter((g) => g.from === "runtime"),
    [],
  );
  assert.equal(knownKeywords().size, FILE_COUNT);
}

/** A webhook as Meta sends it, signed, over HTTP to the running bot. Returns what became of its events. */
async function hook(payload: unknown): Promise<string[]> {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", "ig-secret").update(body).digest("hex")}`;
  const res = await fetch(`${base}/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, body });
  assert.equal(res.status, 200);
  return (await webhooks.at(-1)) ?? [];
}

describe("a keyword added while the bot runs", () => {
  it("is answered from the next comment on, by the bot that was already running: the teaser, then the DM on the tap", async () => {
    // Before the keyword exists, a comment under the reel is nobody's. From here on the bot holds this reel's caption for ten minutes.
    assert.deepEqual(await hook(comment("A0", "astryx", { id: "U0", username: "early" }, "R1")), ["skipped: no keyword for this reel"]);
    assert.deepEqual(await hook(dm("U0", { text: "astryx" })), ["skipped: not a keyword"]);

    const added = await put("ASTRYX", ASTRYX);
    assert.equal(added.status, 201);
    const made = (await added.json()) as Listed;
    assert.deepEqual(
      [made.keyword, made.from, made.source, made.promise, made.bytes, made.replaced],
      ["ASTRYX", "runtime", "factory", ASTRYX.promise, [size(ASTRYX.messages[0])], false],
    );
    assert.equal(made.messages, undefined, "the answer doesn't repeat the text");

    // The very next comment under the same reel. No restart, and not even a second look at the caption.
    assert.deepEqual(await hook(comment("A1", "Astryx 🙏", { id: "U1", username: "ada" }, "R1")), ["teaser sent: ASTRYX to @ada"]);
    const [sent] = mock.sent();
    assert.deepEqual(sent.body.recipient, { comment_id: "A1" });
    assert.match(sent.body.message.text, /Tap the button below and I'll send you the repo and the install steps\./);
    assert.deepEqual(sent.body.message.quick_replies, [{ content_type: "text", title: BUTTON, payload: "GIVE:ASTRYX" }]);
    assert.equal(mock.replies()[0].path, "/A1/replies", "and the public reply under the comment");
    assert.equal(mock.calls.filter((c) => c.method === "GET" && c.path === "/R1").length, 1, "the caption was read once, before the keyword existed");

    // The tap on the button, and someone who types the keyword as a DM.
    assert.deepEqual(await hook(tap("U1", "ASTRYX")), ["giveaway sent: ASTRYX (button)"]);
    assert.deepEqual(await hook(dm("U2", { text: "astryx" })), ["giveaway sent: ASTRYX (keyword)"]);
    assert.deepEqual(dms(), [
      ["U1", ASTRYX.messages[0]],
      ["U2", ASTRYX.messages[0]],
    ]);

    const counts = (await (await admin("/admin/stats")).json()) as { comments: unknown[]; deliveries: { via: string }[] };
    assert.deepEqual(counts.comments, [{ keyword: "ASTRYX", status: "sent", count: 1 }]);
    assert.deepEqual(
      counts.deliveries.sort((a, b) => a.via.localeCompare(b.via)),
      [
        { keyword: "ASTRYX", via: "button", status: "sent", count: 1 },
        { keyword: "ASTRYX", via: "keyword", status: "sent", count: 1 },
      ],
    );
  });

  it("is found by the sweep too, for a comment the webhook missed", async () => {
    const now = Date.now();
    assert.equal((await put("ASTRYX", ASTRYX)).status, 201);
    kvSet("sweep_since", String(now - HOUR));
    mock.state.media = [{ id: "R2", caption: mock.state.captions.R2, timestamp: igTime(now - HOUR), comments_count: 1 }];
    mock.state.comments.R2 = [{ id: "S1", text: "astryx", timestamp: igTime(now - MINUTE), from: { id: "U5", username: "sam" } }];
    assert.deepEqual(await sweep(), ["teaser sent: ASTRYX to @sam"]);
    assert.deepEqual(mock.privateReplies(), ["S1"]);
  });

  it("sends the new text after a second PUT, which says that it replaced the first", async () => {
    await put("ASTRYX", ASTRYX);
    // No source this time, a promise copied with its full stop, and a text with space around it.
    const again = await put("ASTRYX", { promise: "the repo.", messages: ["  The new text.\n"] });
    assert.equal(again.status, 200);
    const now = (await again.json()) as Listed;
    assert.deepEqual([now.replaced, now.promise, now.source, now.bytes], [true, "the repo", "api", [13]]);
    assert.match(teaser("ASTRYX", true), /I'll send you the repo\.\n/, "the teaser puts the full stop itself");

    assert.deepEqual(await hook(tap("U1", "ASTRYX")), ["giveaway sent: ASTRYX (button)"]);
    assert.deepEqual(dms(), [["U1", "The new text."]]);
    assert.equal((await list()).filter((g) => g.from === "runtime").length, 1, "still one ASTRYX");
  });

  it("is still a keyword after a restart: the database keeps it, not the process", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "instagram-dm-bot-")), "bot.db");
    closeDb();
    openDb(file);
    kvSet("private_reply_buttons", "yes");
    assert.equal((await put("ASTRYX", ASTRYX)).status, 201);

    // The process ends; a new one opens the same file.
    closeDb();
    resetQueue();
    openDb(file);
    assert.deepEqual(keywordCounts(), { file: FILE_COUNT, runtime: 1 }, "what the start-up line counts");
    assert.deepEqual(await hook(comment("B1", "astryx", { id: "U1", username: "ada" }, "R3")), ["teaser sent: ASTRYX to @ada"]);
    assert.deepEqual(await hook(tap("U1", "ASTRYX")), ["giveaway sent: ASTRYX (button)"]);
    assert.deepEqual(dms(), [["U1", ASTRYX.messages[0]]]);
  });

  it("leaves the file's keywords as they were", async () => {
    await put("ASTRYX", ASTRYX);
    assert.equal(knownKeywords().size, FILE_COUNT + 1);
    for (const [keyword, giveaway] of Object.entries(FILE_GIVEAWAYS)) assert.equal(giveawayFor(keyword), giveaway, keyword);
    assert.deepEqual(await hook(tap("U1", "WORKFLOW")), ["giveaway sent: WORKFLOW (button)"]);
    assert.deepEqual(
      dms().map(([, text]) => text),
      FILE_GIVEAWAYS.WORKFLOW.messages,
    );
  });
});

describe("what PUT /admin/giveaways/:keyword turns down, each time in a sentence", () => {
  it("a keyword that isn't 3 to 12 capital letters or digits", async () => {
    // Lower case, too short, too long, a hyphen, a space, an accent, and an address that can't be decoded.
    for (const keyword of ["astryx", "AB", "ABCDEFGHIJKLM", "AST-RYX", "AST%20RYX", "ÁSTRYX", "%E0%A4%A"]) {
      assert.match(await said(await put(keyword, ASTRYX)), /^400 ".+" can't be a keyword: a keyword is 3 to 12 capital letters or digits, like ASTRYX\.$/, keyword);
    }
    assert.match(await said(await put("astryx", ASTRYX)), /^400 "astryx" can't be a keyword/, "it says which one");
    await nothingStored();

    // The shortest and the longest there can be, digits included.
    assert.equal((await put("GP5", ASTRYX)).status, 201);
    assert.equal((await put("ABCDEFGHIJ12", ASTRYX)).status, 201);
  });

  it("a keyword that is in data/giveaways.json: the file's can't be overwritten", async () => {
    assert.match(await said(await put("WORKFLOW", ASTRYX)), /^409 WORKFLOW is one of the keywords in data\/giveaways\.json, built at deploy time\. Those keep their place/);
    // Every one of them, whatever it looks like: the file may hold a keyword shorter than a runtime one can be.
    for (const keyword of Object.keys(FILE_GIVEAWAYS)) {
      assert.match(await said(await put(keyword, ASTRYX)), /^409 \w+ is one of the keywords in data\/giveaways\.json/, keyword);
      assert.match(await said(await remove(keyword)), /^409 \w+ is one of the keywords in data\/giveaways\.json, built at deploy time\. It can't be removed here/, keyword);
    }
    await nothingStored();
    assert.equal(giveawayFor("WORKFLOW"), FILE_GIVEAWAYS.WORKFLOW);

    assert.deepEqual(await hook(tap("U1", "WORKFLOW")), ["giveaway sent: WORKFLOW (button)"]);
    assert.deepEqual(
      dms().map(([, text]) => text),
      FILE_GIVEAWAYS.WORKFLOW.messages,
      "it still sends what the file says",
    );
  });

  it("a message over 1,000 bytes, counted in bytes and not in letters", async () => {
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: ["x".repeat(1001)] })), /^400 message 1 is 1001 bytes; Instagram takes 1000 in one message\.$/);
    // 501 letters, 1,002 bytes.
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: ["é".repeat(501)] })), /^400 message 1 is 1002 bytes/);
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: ["Fine.", "x".repeat(1001)], allowSplit: true })), /^400 message 2 is 1001 bytes/);
    await nothingStored();

    assert.equal((await put("ASTRYX", { ...ASTRYX, messages: ["é".repeat(500)] })).status, 201, "exactly 1,000 bytes is one message");
    assert.equal(MAX_MESSAGE_BYTES, 1000);
  });

  it("more than one message, unless allowSplit says so", async () => {
    const parts = ["Part one.", "Part two."];
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: parts })), /^400 That is 2 messages, and a giveaway is one DM\. Trim it to one, or send "allowSplit": true/);
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: parts, allowSplit: false })), /^400 That is 2 messages/);
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: parts, allowSplit: "yes" })), /^400 allowSplit is true or false\.$/);
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: Array(6).fill("A part."), allowSplit: true })), /^400 That is 6 messages; 5 at most, even with allowSplit\.$/);
    await nothingStored();

    const split = await put("ASTRYX", { ...ASTRYX, messages: parts, allowSplit: true });
    assert.equal(split.status, 201);
    assert.deepEqual(((await split.json()) as Listed).bytes, [9, 9]);
    assert.deepEqual(await hook(tap("U1", "ASTRYX")), ["giveaway sent: ASTRYX (button)"]);
    assert.deepEqual(
      dms().map(([, text]) => text),
      parts,
      "both parts, in order",
    );
  });

  it("an empty promise, or no messages", async () => {
    for (const promise of [undefined, "", "   ", " 👇 ", 5, null, ["the repo"]]) {
      assert.match(await said(await put("ASTRYX", { ...ASTRYX, promise })), /^400 promise is missing: the few words that finish "Tap the button below and I'll send you …"\.$/, JSON.stringify(promise));
    }
    for (const messages of [undefined, [], "one text", { text: "one text" }, null]) {
      assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages })), /^400 messages is missing: the DM, as a list with one text in it\.$/, JSON.stringify(messages));
    }
    for (const messages of [[""], ["  \n "], [5], [null]]) {
      assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages })), /^400 message 1 is empty: every message is a text\.$/, JSON.stringify(messages));
    }
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: ["Fine.", ""], allowSplit: true })), /^400 message 2 is empty/);
    await nothingStored();
  });

  it("a promise too long to be a few words of the teaser, so that the teaser always fits in one message", async () => {
    const longest = "é".repeat(MAX_PROMISE_BYTES / 2);
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, promise: `${longest}x` })), /^400 promise is 201 bytes\. It is a few words inside the teaser, not the DM itself: 200 bytes at most\.$/);
    await nothingStored();

    // The longest promise with the longest keyword: both wordings of the teaser are far inside Instagram's limit.
    assert.equal((await put("ABCDEFGHIJ12", { ...ASTRYX, promise: longest })).status, 201);
    for (const withButton of [true, false]) {
      const text = teaser("ABCDEFGHIJ12", withButton);
      assert.ok(text.includes(longest));
      assert.ok(size(text) <= MAX_MESSAGE_BYTES / 2, `${size(text)} bytes`);
    }
  });

  it("something that isn't the JSON of a giveaway", async () => {
    assert.match(await said(await put("ASTRYX", "{oops")), /^400 Send the giveaway as JSON: \{ promise, messages \}\.$/);
    for (const body of ["[]", '"a text"', "5", "null"]) assert.match(await said(await put("ASTRYX", body)), /^400 Send the giveaway as JSON/, body);
    for (const source of [5, "", "  ", null, "x".repeat(201)]) {
      assert.match(await said(await put("ASTRYX", { ...ASTRYX, source })), /^400 source is a few words on where the keyword comes from, 200 bytes at most\.$/, JSON.stringify(source));
    }
    assert.match(await said(await put("ASTRYX", { ...ASTRYX, messages: ["x".repeat(1024 * 1024)] })), /^413 That is too much for a giveaway/);
    await nothingStored();
  });

  it("a keyword that reads like one there already: a DM couldn't tell the two apart", async () => {
    // KEY is in the file, and the matcher takes "keys" for it.
    assert.match(await said(await put("KEYS", ASTRYX)), /^409 KEYS reads like KEY, which is a keyword already: a DM that says one could get the other's giveaway\. Pick another keyword\.$/);
    await nothingStored();

    assert.equal((await put("ASTRYX", ASTRYX)).status, 201);
    assert.match(await said(await put("ASTRYXS", ASTRYX)), /^409 ASTRYXS reads like ASTRYX/, "its plural");
    assert.match(await said(await put("ASTRIX", ASTRYX)), /^409 ASTRIX reads like ASTRYX/, "one typo away, in six letters or more");
    assert.equal((await put("ASTRYX", ASTRYX)).status, 200, "a keyword isn't taken for its own twin: it can be replaced");
    assert.equal((await put("ASTRO", ASTRYX)).status, 201, "another word is welcome");
    assert.deepEqual(
      (await list()).filter((g) => g.from === "runtime").map((g) => g.keyword),
      ["ASTRO", "ASTRYX"],
    );
  });

  it("anyone without the admin key", async () => {
    const body = JSON.stringify(ASTRYX);
    assert.equal((await fetch(`${base}/admin/giveaways`)).status, 401);
    assert.equal((await fetch(`${base}/admin/giveaways?full=1`, { headers: { authorization: "Bearer wrong" } })).status, 401);
    assert.equal((await fetch(`${base}/admin/giveaways/ASTRYX`, { method: "PUT", body })).status, 401);
    assert.equal((await fetch(`${base}/admin/giveaways/ASTRYX`, { method: "PUT", headers: { authorization: "Bearer wrong" }, body })).status, 401);
    assert.equal((await fetch(`${base}/admin/giveaways/WORKFLOW`, { method: "DELETE" })).status, 401);
    await nothingStored();
    // And only these three: a POST is not a way in.
    assert.equal((await admin("/admin/giveaways/ASTRYX", { method: "POST", body })).status, 404);
    assert.equal((await admin("/admin/giveaways", { method: "PUT", body })).status, 404);
    await nothingStored();
  });
});

describe("GET /admin/giveaways", () => {
  it("lists every keyword in the order of the alphabet, says where each comes from, and keeps the texts for ?full=1", async () => {
    await put("ASTRYX", ASTRYX);
    const all = await list();
    assert.deepEqual(
      all.map((g) => g.keyword),
      [...Object.keys(FILE_GIVEAWAYS), "ASTRYX"].sort(),
    );
    assert.deepEqual(
      all.filter((g) => g.from !== "file").map((g) => [g.keyword, g.from]),
      [["ASTRYX", "runtime"]],
    );
    assert.ok(
      all.every((g) => g.messages === undefined),
      "no texts unless asked for",
    );

    const file = FILE_GIVEAWAYS.WORKFLOW;
    assert.deepEqual(
      all.find((g) => g.keyword === "WORKFLOW"),
      { keyword: "WORKFLOW", from: "file", source: file.source, promise: file.promise, bytes: file.messages.map(size) },
    );
    const runtime = all.find((g) => g.keyword === "ASTRYX");
    assert.deepEqual(
      [runtime?.source, runtime?.promise, runtime?.bytes],
      ["factory", ASTRYX.promise, ASTRYX.messages.map(size)],
    );
    assert.match(runtime?.addedAt ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(runtime?.updatedAt, runtime?.addedAt);

    const full = await list("?full=1");
    assert.deepEqual(full.find((g) => g.keyword === "ASTRYX")?.messages, ASTRYX.messages);
    assert.deepEqual(full.find((g) => g.keyword === "WORKFLOW")?.messages, file.messages);
    assert.deepEqual(
      full.map((g) => g.keyword),
      all.map((g) => g.keyword),
    );
  });
});

describe("DELETE /admin/giveaways/:keyword", () => {
  it("removes a runtime keyword at once, and hands back what it sent", async () => {
    await put("ASTRYX", ASTRYX);
    assert.deepEqual(await hook(comment("D1", "astryx", { id: "U1", username: "ada" }, "R4")), ["teaser sent: ASTRYX to @ada"]);

    const gone = await remove("ASTRYX");
    assert.equal(gone.status, 200);
    assert.deepEqual(await gone.json(), { keyword: "ASTRYX", removed: { source: "factory", promise: ASTRYX.promise, messages: ASTRYX.messages } });
    await nothingStored();

    // The bot still holds the reel's caption, and no longer reads a keyword in it.
    assert.deepEqual(await hook(comment("D2", "astryx", { id: "U2", username: "bob" }, "R4")), ["skipped: no keyword for this reel"]);
    assert.deepEqual(await hook(dm("U3", { text: "astryx" })), ["skipped: not a keyword"]);
    // What removing a keyword costs: the button of a teaser that is already out sends nothing any more.
    assert.deepEqual(await hook(tap("U1", "ASTRYX")), ["skipped: not a keyword"]);
    assert.deepEqual(dms(), []);

    assert.match(await said(await remove("ASTRYX")), /^404 There is no keyword ASTRYX\.$/);
    // What came back is enough to put it back.
    assert.equal((await put("ASTRYX", ASTRYX)).status, 201);
    assert.deepEqual(await hook(tap("U1", "ASTRYX", "again")), ["giveaway sent: ASTRYX (button)"]);
  });

  it("never removes one of the file's", async () => {
    assert.match(await said(await remove("WORKFLOW")), /^409 WORKFLOW is one of the keywords in data\/giveaways\.json, built at deploy time\. It can't be removed here/);
    assert.equal(knownKeywords().has("WORKFLOW"), true);
    assert.deepEqual(await hook(tap("U1", "WORKFLOW")), ["giveaway sent: WORKFLOW (button)"]);
    assert.match(await said(await remove("workflow")), /^400 "workflow" can't be a keyword/);
    assert.match(await said(await remove("NOSUCH")), /^404 There is no keyword NOSUCH\.$/);
  });

  it("fails a giveaway that was in line for the keyword, with the reason", async () => {
    await put("ASTRYX", ASTRYX);
    queueDelivery("U9", "ASTRYX", "button");
    assert.equal((await remove("ASTRYX")).status, 200);
    await runQueue();
    assert.deepEqual(dms(), []);
    const counts = (await (await admin("/admin/stats")).json()) as { deliveries: unknown[] };
    assert.deepEqual(counts.deliveries, [{ keyword: "ASTRYX", via: "button", status: "failed", count: 1 }]);
  });
});

describe("a keyword that is in the file and in the database", () => {
  it("sends what the file says, shows the runtime copy in the list, and lets it be removed", async () => {
    // A keyword added at runtime that a later build put in data/giveaways.json as well.
    saveGiveawayRow({ keyword: "WORKFLOW", promise: "something else", source: "factory", messages: ["Not the file's text."] });
    assert.equal(giveawayFor("WORKFLOW"), FILE_GIVEAWAYS.WORKFLOW);
    assert.deepEqual(keywordCounts(), { file: FILE_COUNT, runtime: 0 });
    assert.equal(knownKeywords().size, FILE_COUNT);
    assert.deepEqual(await hook(tap("U1", "WORKFLOW")), ["giveaway sent: WORKFLOW (button)"]);
    assert.deepEqual(
      dms().map(([, text]) => text),
      FILE_GIVEAWAYS.WORKFLOW.messages,
    );

    const shown = (await list("?full=1")).filter((g) => g.keyword === "WORKFLOW");
    assert.deepEqual(
      shown.map((g) => [g.from, g.messages]),
      [["file", FILE_GIVEAWAYS.WORKFLOW.messages]],
    );
    assert.match(shown[0].note ?? "", /^A runtime copy of this keyword is in the database as well\. The file's is the one that is sent\.$/);

    const removed = (await (await remove("WORKFLOW")).json()) as { removed: { messages: string[] }; note: string };
    assert.deepEqual(removed.removed.messages, ["Not the file's text."]);
    assert.match(removed.note, /^That was the runtime copy\. WORKFLOW is in data\/giveaways\.json too, and that one is still answered\.$/);
    assert.equal((await list()).find((g) => g.keyword === "WORKFLOW")?.note, undefined);
    assert.match(await said(await remove("WORKFLOW")), /^409 /);
  });
});

describe("a row somebody edited by hand", () => {
  it("sends nothing and trips nothing up: the list says so, and a PUT repairs it", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "instagram-dm-bot-")), "bot.db");
    closeDb();
    openDb(file);
    await put("ASTRYX", ASTRYX);
    const other = new DatabaseSync(file);
    other.prepare("UPDATE giveaways SET messages = 'not a list' WHERE keyword = 'ASTRYX'").run();
    other.close();

    assert.equal(giveawayFor("ASTRYX"), undefined);
    assert.match(teaser("ASTRYX", true), /I'll send you the link\./);
    assert.deepEqual(await hook(tap("U1", "ASTRYX")), ["failed: this keyword has no giveaway any more (ASTRYX)"]);
    const [shown] = (await list()).filter((g) => g.keyword === "ASTRYX");
    assert.deepEqual(shown.bytes, []);
    assert.match(shown.note ?? "", /^Its text can't be read, so nothing is sent for it\. PUT it again, or DELETE it\.$/);

    assert.equal((await put("ASTRYX", ASTRYX)).status, 200);
    assert.deepEqual(await hook(tap("U2", "ASTRYX")), ["giveaway sent: ASTRYX (button)"]);
  });
});

describe("a database file from before the runtime keywords and the posts' meta", () => {
  /**
   * The tables as the bot made them before this change. With `uploadError`,
   * as its code stood on 20 November 2026; without, as the bot deployed on
   * 19 November 2026 (commit 49207a8) made them, which is what the file on the
   * server looked like.
   */
  const tables = (uploadError: boolean) => `
    PRAGMA journal_mode = WAL;
    CREATE TABLE comments (
      comment_id TEXT PRIMARY KEY, media_id TEXT NOT NULL, username TEXT NOT NULL, keyword TEXT NOT NULL, parent_id TEXT,
      status TEXT NOT NULL, attempts INTEGER NOT NULL, strikes INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL DEFAULT 0,
      error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, keyword TEXT NOT NULL, via TEXT NOT NULL, status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL
    );
    CREATE INDEX deliveries_by_user ON deliveries (user_id, keyword, created_at);
    CREATE TABLE seen (mid TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE calls (kind TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX calls_by_time ON calls (kind, at);
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, caption TEXT NOT NULL, publish_at INTEGER NOT NULL, thumb_offset INTEGER, cover_url TEXT,
      ai_label INTEGER NOT NULL, share_to_feed INTEGER NOT NULL, file TEXT, size INTEGER, state TEXT NOT NULL, container_id TEXT,
      container_at INTEGER, publishing_at INTEGER, media_id TEXT, permalink TEXT, error TEXT,${uploadError ? " upload_error TEXT," : ""}
      attempts INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX comments_in_line ON comments (status, due_at);
    CREATE INDEX deliveries_in_line ON deliveries (status, due_at);
  `;
  const META = { source: "factory", topic: "github:meta/astryx", keyword: "ASTRYX" };
  /** A small file that starts the way every MP4 does. */
  const video = Buffer.alloc(4096, 7);
  video.write("\0\0\0\x18ftypisom", 0, "latin1");

  for (const [name, uploadError] of [
    ["written by the bot's code of 20 November 2026", true],
    ["as the bot deployed on 19 November 2026 left it", false],
  ] as const) {
    it(`opens one ${name}, keeps what it held, and works from then on like a new one`, async () => {
      const file = join(mkdtempSync(join(tmpdir(), "instagram-dm-bot-")), "bot.db");
      const now = Date.now();
      const before = new DatabaseSync(file);
      before.exec(tables(uploadError));
      before
        .prepare("INSERT INTO comments (comment_id, media_id, username, keyword, status, attempts, created_at, updated_at) VALUES ('answered', 'M1', 'ann', 'WORKFLOW', 'sent', 1, ?, ?)")
        .run(now - HOUR, now - HOUR);
      before.prepare("INSERT INTO deliveries (user_id, keyword, via, status, created_at) VALUES ('U-ann', 'WORKFLOW', 'button', 'sent', ?)").run(now - MINUTE);
      const addPost = before.prepare(
        "INSERT INTO posts (caption, publish_at, thumb_offset, ai_label, share_to_feed, state, permalink, created_at, updated_at) VALUES (?, ?, 2100, 1, 1, ?, ?, ?, ?)",
      );
      addPost.run("A reel scheduled before", now + 30 * MINUTE, "scheduled", null, now, now);
      addPost.run("A reel that went out before", now - 2 * HOUR, "published", "https://www.instagram.com/reel/OLD/", now - 3 * HOUR, now - 2 * HOUR);
      // Its upload had been answered with an error, which the newer of the two files has a column for.
      if (uploadError) before.prepare("UPDATE posts SET upload_error = 'Instagram didn''t take the video: Request processing failed (HTTP 400)' WHERE id = 2").run();
      before.prepare("INSERT INTO kv (key, value) VALUES ('private_reply_buttons', 'yes'), ('sweep_since', '123')").run();
      before.close();

      closeDb();
      openDb(file);

      // What it held is as it was.
      assert.equal(kvGet("sweep_since"), "123");
      assert.equal(commentStatus("answered"), "sent");
      assert.deepEqual(await hook(tap("U-ann", "WORKFLOW", "a")), ["skipped: already sent or on its way"], "the double-tap guard reads the old rows");
      assert.deepEqual(
        allPosts().map((p) => [p.id, p.state, p.caption, p.cover, p.aiLabel, "meta" in p]),
        [
          [1, "scheduled", "A reel scheduled before", "the frame at 2100 ms", true, false],
          [2, "published", "A reel that went out before", "the frame at 2100 ms", true, false],
        ],
      );
      assert.equal(getPost(1)?.meta, null, "a post from before has no meta");
      assert.equal(getPost(2)?.uploadError, uploadError ? "Instagram didn't take the video: Request processing failed (HTTP 400)" : null);
      assert.deepEqual(allPosts("factory"), []);
      assert.deepEqual(keywordCounts(), { file: FILE_COUNT, runtime: 0 });
      assert.deepEqual(
        (await list()).filter((g) => g.from === "runtime"),
        [],
      );

      // A reel that was on the schedule before still goes out at its time.
      await saveVideo(1, Readable.from([video]), video.length);
      await runPosts(now + 15 * MINUTE);
      await runPosts(now + 16 * MINUTE);
      assert.equal(getPost(1)?.state, "ready");
      await runPosts(now + 30 * MINUTE);
      assert.equal(getPost(1)?.state, "published");
      assert.equal(mock.published().length, 1);

      // And the file takes what is new: a runtime keyword, and a post with a meta.
      assert.equal((await put("ASTRYX", ASTRYX)).status, 201);
      assert.deepEqual(await hook(comment("E1", "astryx", { id: "U1", username: "ada" }, uploadError ? "R5" : "R6")), ["teaser sent: ASTRYX to @ada"]);
      assert.deepEqual(await hook(tap("U1", "ASTRYX")), ["giveaway sent: ASTRYX (button)"]);
      const made = await admin("/admin/posts", { method: "POST", body: JSON.stringify({ caption: "A reel with a meta", at: "2031-03-01T18:30:00+01:00", meta: META }) });
      assert.equal(made.status, 201);
      assert.deepEqual(
        ((await (await admin("/admin/posts?source=factory")).json()) as { caption: string; meta: unknown }[]).map((p) => [p.caption, p.meta]),
        [["A reel with a meta", META]],
      );

      // The next start opens the same file again: nothing more to upgrade, nothing lost.
      const counts = JSON.stringify(stats());
      closeDb();
      resetQueue();
      openDb(file);
      assert.equal(JSON.stringify(stats()), counts);
      assert.deepEqual(giveawayFor("ASTRYX")?.messages, ASTRYX.messages);
      assert.deepEqual(
        allPosts().map((p) => [p.id, p.state]),
        [
          [3, "scheduled"],
          [1, "published"],
          [2, "published"],
        ],
      );
      assert.deepEqual(
        allPosts("factory").map((p) => p.meta),
        [META],
      );
    });
  }
});
