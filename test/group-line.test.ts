import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { FILE_GIVEAWAYS, MAX_MESSAGE_BYTES } from "../src/instagram/giveaways.ts";
import { giveawayAsReply, withGroupLine } from "../src/instagram/teaser.ts";

/** GROUP_LINE: a line of your own under every one-message giveaway, when the two still fit in one DM. */

const LINE = "P.S. Join my group, where we share what works: https://example.com/group";
const DM = "The workflow: example.com/workflow";

afterEach(() => {
  delete process.env.GROUP_LINE;
});

describe("GROUP_LINE", () => {
  it("adds nothing when it isn't set, is empty or says off", () => {
    assert.equal(withGroupLine(DM), DM, "not set");
    for (const value of ["", "   ", "off"]) {
      process.env.GROUP_LINE = value;
      assert.equal(withGroupLine(DM), DM, JSON.stringify(value));
    }
  });

  it("goes under the DM after an empty line", () => {
    process.env.GROUP_LINE = `  ${LINE}\n`;
    assert.equal(withGroupLine(DM), `${DM}\n\n${LINE}`);
  });

  it("is left out when the DM and the line together would be more than one message", () => {
    process.env.GROUP_LINE = LINE;
    const fits = "x".repeat(MAX_MESSAGE_BYTES - LINE.length - 2);
    assert.equal(withGroupLine(fits), `${fits}\n\n${LINE}`, "exactly 1,000 bytes is one message");
    const tooLong = `${fits}x`;
    assert.equal(withGroupLine(tooLong), tooLong);
  });

  it("comes with the giveaway in busy mode too, under the greeting and the giveaway", () => {
    const giveaway = FILE_GIVEAWAYS.WORKFLOW.messages[0];
    assert.equal(giveawayAsReply("WORKFLOW"), `Hey! You commented WORKFLOW on my reel 🙌\n\n${giveaway}`);
    process.env.GROUP_LINE = LINE;
    assert.equal(giveawayAsReply("WORKFLOW"), `Hey! You commented WORKFLOW on my reel 🙌\n\n${giveaway}\n\n${LINE}`);
  });
});
