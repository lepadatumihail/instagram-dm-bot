import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE_GIVEAWAYS } from "../src/instagram/giveaways.ts";
import { captionKeywords, keywordFromPayload, keywordIn, mentions, parseTime, payloadFor, soleKeyword } from "../src/instagram/match.ts";
import { validSignature } from "../src/instagram/signature.ts";
import { createHmac } from "node:crypto";

const known = new Set(["WORKFLOW", "TEST", "UI", "KEY"]);

describe("captionKeywords", () => {
  it("reads the keyword a caption asks for", () => {
    assert.deepEqual(captionKeywords("Comment WORKFLOW and I'll send you the workflow 👇", known), ["WORKFLOW"]);
  });
  it("takes quotes and any case", () => {
    assert.deepEqual(captionKeywords("comment “workflow” below", known), ["WORKFLOW"]);
  });
  it("ignores words that aren't keywords", () => {
    assert.deepEqual(captionKeywords("Comment below if you tried it. Comment your stack!", known), []);
  });
  it("finds every keyword asked for", () => {
    assert.deepEqual(captionKeywords("Comment UI for the links. Comment KEY for the prompt.", known), ["UI", "KEY"]);
  });
});

describe("mentions", () => {
  it("matches the keyword as a word, in any case, next to emoji or punctuation", () => {
    assert.equal(mentions("Workflow 🙏", "WORKFLOW"), true);
    assert.equal(mentions("workflow!", "WORKFLOW"), true);
    assert.equal(mentions("send me the workflow one please", "WORKFLOW"), true);
  });
  it("doesn't match inside other words", () => {
    assert.equal(mentions("contest", "TEST"), false);
    assert.equal(mentions("build", "UI"), false);
    assert.equal(mentions("monkey", "KEY"), false);
    assert.equal(mentions("I love it", "APIS"), false);
  });
  it("takes a plural or a singular: API for APIS, keys for KEY", () => {
    assert.equal(mentions("API", "APIS"), true);
    assert.equal(mentions("Api please 🙏", "APIS"), true);
    assert.equal(mentions("keys", "KEY"), true);
    assert.equal(mentions("tests", "TEST"), true);
    assert.equal(mentions("workflows", "WORKFLOW"), true);
  });
  it("takes repeated letters, accents and a keyword split in two", () => {
    assert.equal(mentions("Workflowwww", "WORKFLOW"), true);
    assert.equal(mentions("keeey", "KEY"), true);
    assert.equal(mentions("mobin", "MOBBIN"), true);
    assert.equal(mentions("Wôrkflow", "WORKFLOW"), true);
    assert.equal(mentions("work flow", "WORKFLOW"), true);
    assert.equal(mentions("u i", "UI"), true);
  });
  it("forgives one typo in keywords of six letters or more", () => {
    assert.equal(mentions("workfow", "WORKFLOW"), true);
    assert.equal(mentions("workflwo", "WORKFLOW"), true);
    assert.equal(mentions("workfloww pls", "WORKFLOW"), true);
    assert.equal(mentions("mobbim", "MOBBIN"), true);
    assert.equal(mentions("workfllow", "WORKFLOW"), true);
    assert.equal(mentions("worfkolw", "WORKFLOW"), false);
  });
  it("forgives no typo in shorter keywords, where it would be another word", () => {
    assert.equal(mentions("hey", "KEY"), false);
    assert.equal(mentions("best", "TEST"), false);
    assert.equal(mentions("text", "TEST"), false);
    assert.equal(mentions("lower", "POWER"), false);
    assert.equal(mentions("apps", "APIS"), false);
  });
  it("lets no typo into a keyword split in two", () => {
    assert.equal(mentions("work fow", "WORKFLOW"), false);
    assert.equal(mentions("i decide", "DECIDE"), true);
    assert.equal(mentions("i decid", "DECIDE"), true);
    assert.equal(mentions("de cid", "DECIDE"), false);
  });
});

describe("keywordIn", () => {
  it("prefers a keyword written exactly over one written close", () => {
    assert.equal(keywordIn("keys for the ui", ["KEY", "UI"]), "UI");
    assert.equal(keywordIn("keys please", ["KEY", "UI"]), "KEY");
    assert.equal(keywordIn("API", ["APIS"]), "APIS");
    assert.equal(keywordIn("nice video", ["KEY", "UI"]), undefined);
  });
});

describe("soleKeyword", () => {
  const all = new Set([...known, "APIS", "AGENT", "AGENCY"]);
  it("accepts a DM that is only the keyword", () => {
    assert.equal(soleKeyword("workflow 🙏", all), "WORKFLOW");
    assert.equal(soleKeyword("  KEY. ", all), "KEY");
    assert.equal(soleKeyword("ＷＯＲＫＦＬＯＷ", all), "WORKFLOW");
  });
  it("accepts a DM close to one keyword", () => {
    assert.equal(soleKeyword("api", all), "APIS");
    assert.equal(soleKeyword("Keys!", all), "KEY");
    assert.equal(soleKeyword("workfow", all), "WORKFLOW");
    assert.equal(soleKeyword("work flow", all), "WORKFLOW");
    assert.equal(soleKeyword("agents", all), "AGENT");
  });
  it("leaves any longer message, or a word like no keyword, for a human", () => {
    assert.equal(soleKeyword("workflow please", all), null);
    assert.equal(soleKeyword("I'll test it later", all), null);
    assert.equal(soleKeyword("hey", all), null);
    assert.equal(soleKeyword("thanks", all), null);
    assert.equal(soleKeyword("", all), null);
  });
});

describe("payloads", () => {
  it("round-trips a known keyword and rejects anything else", () => {
    assert.equal(keywordFromPayload(payloadFor("WORKFLOW"), known), "WORKFLOW");
    assert.equal(keywordFromPayload("GIVE:NOPE", known), null);
    assert.equal(keywordFromPayload("something else", known), null);
    assert.equal(keywordFromPayload(undefined, known), null);
  });
});

describe("parseTime", () => {
  it("reads Instagram's +0000 timestamps", () => {
    assert.equal(parseTime("2026-11-17T10:00:00+0000"), Date.UTC(2026, 10, 17, 10, 0, 0));
  });
});

describe("validSignature", () => {
  const body = Buffer.from('{"object":"instagram"}');
  const sign = (secret: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  it("accepts a signature made with either configured secret", () => {
    assert.equal(validSignature(body, sign("ig-secret"), ["ig-secret", "meta-secret"]), true);
    assert.equal(validSignature(body, sign("meta-secret"), ["ig-secret", "meta-secret"]), true);
  });
  it("rejects a wrong, missing or malformed signature", () => {
    assert.equal(validSignature(body, sign("other"), ["ig-secret"]), false);
    assert.equal(validSignature(body, null, ["ig-secret"]), false);
    assert.equal(validSignature(body, "md5=abc", ["ig-secret"]), false);
    assert.equal(validSignature(body, sign("ig-secret"), []), false);
  });
});

describe("data/giveaways.json", () => {
  it("has every giveaway as one DM within Instagram's 1,000 bytes", () => {
    assert.ok(Object.keys(FILE_GIVEAWAYS).length > 0);
    for (const [keyword, g] of Object.entries(FILE_GIVEAWAYS)) {
      assert.ok(g.promise, keyword);
      assert.equal(g.messages.length, 1, `${keyword} is ${g.messages.length} messages: trim ${g.source}`);
      const size = Buffer.byteLength(g.messages[0], "utf8");
      assert.ok(size <= 1000, `${keyword}: ${size} bytes`);
    }
  });
});
