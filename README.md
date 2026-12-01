# instagram-dm-bot

Your own "comment a keyword, get a DM" bot for Instagram reels. It uses
Instagram's official API and runs on a small server you deploy yourself, so
there is no per-contact pricing: you pay for the server.

It also posts your reels at a set time: hand it a video, a caption and a time.

Built in one evening with Claude Code, for
[@lepadatu.dev](https://www.instagram.com/lepadatu.dev/), where it answers the
comments on every reel.

## What it does

1. Someone comments the keyword your caption asks for ("Comment WORKFLOW and
   I'll send you the workflow 👇").
2. They get one DM: a short hello with a **Send it over 👇** button. Right
   after, the bot replies under their comment, "Hey @name, DM sent 📩", in one
   of four wordings so the thread doesn't repeat one line. `PUBLIC_REPLIES=off`
   turns that off.
3. Tapping the button (or replying with the keyword) sends what you promised.

On @lepadatu.dev the reply was up 7 to 15 seconds after the comment (the nine
comments of its first day).

Why a button, and not the link straight away: Instagram allows one message per
comment, and nothing more until the person answers. The tap is that answer. It
opens a 24-hour window, so the bot can send the rest, and you can keep talking.
When a reel brings more comments than Meta lets through, busy mode drops the
button and the first DM is what you promised (see
[When a reel takes off](#when-a-reel-takes-off)).

What it answers:

- a comment that contains the keyword, on a post whose live caption says
  "Comment KEYWORD" (so the same word under another post sends nothing). A
  close spelling counts too: a plural, a repeated letter, an accent, the word
  split in two, or one typo in a keyword of six letters or more;
- a DM that is only a keyword ("workflow", "WORKFLOW 🙏");
- a tap on the button.

Everything else, including your own comments and any normal DM, is left for you.

## When a reel takes off

Nothing is sent straight from a webhook. Every teaser and giveaway first goes
in line in the database, and the bot works the line off, so a few hundred
comments in a minute change when a DM arrives, not whether:

- **Four messages at a time** (`SEND_CONCURRENCY`, 1 to 10), giveaways before
  teasers: whoever tapped the button is looking at the chat.
- **At most 700 teasers in any 60 minutes** (`PRIVATE_REPLIES_PER_HOUR`). Meta
  allows an account 750 private replies an hour ("Rate Limits" in the Graph
  API docs). Comments past that wait their turn and get the DM later, oldest
  first; Meta allows it for 7 days. Giveaways don't count: that limit is 100
  messages a second.
- **In practice Meta's limit on the app comes first.** On 29 November 2026 a
  reel on @lepadatu.dev brought about 100 keyword comments an hour, and Meta
  answered "Application request limit reached" (code 4) once about 40 DMs,
  teasers and giveaways together, had gone out in an hour. Its `x-app-usage`
  header put `total_time` at 100–111% with `call_count` at 15–29%: the app's
  time on Meta's side ran out, not its number of calls. Reading comments and
  the public replies were never held back. The DMs wait a few minutes at a
  time and nothing is lost, but the oldest comment in line waited 10 hours.
- **Busy mode** (`GIVEAWAY_IN_REPLY_ABOVE`, off unless set): with more than
  that many comments in line, a comment's private reply is the giveaway
  itself, greeted like the teaser, without the button. Each commenter then
  costs one call, not two for those who tap, and everyone the bot reaches
  gets what they commented for, not only the four in ten who tap. A
  giveaway of several messages still gets the teaser. `/admin/stats` counts
  these as giveaways `via: "reply"`. @lepadatu.dev runs with 50; 0 means
  always.
- **When Instagram fails or the token stops working**, the bot holds
  everything back and then tries one message before the rest follow. When
  Meta says "slow down", it holds that kind of message: teasers wait, the
  giveaways for people who already tapped carry on, or the other way round.
  What was in line stays in line. Telegram hears of a dead token or a block
  on the account at once, of Instagram failing when it fails three times in a
  row, and of a "slow down" only when it keeps coming back: the third pause
  in a row, then at most every six hours, with how many comments were
  answered in the last hour and how long the oldest has waited.
- **A message Instagram said it couldn't take** is tried again after seconds
  (5, 15, 45… up to 10 minutes apart). One held back by a rate limit goes
  again seconds after the pause ends, in its place in line.
- **A call that got no answer** (15 seconds, or a dropped connection) may have
  arrived anyway. A teaser is tried again 10 minutes and then an hour later,
  six times at most: Instagram takes one private reply per comment, so a
  second can't land. A giveaway is not sent again, because nothing would stop
  a second copy. The person can ask again, and you get a Telegram message.
- **A comment Meta refuses** (deleted, or the person can't be messaged) gets
  three tries, ten minutes and then an hour apart, then it's given up. Two
  refusals are given up at the first try, and only the log hears of them,
  because no later try ever got through: "The comment is invalid for a
  private reply" (100/2534025) and "The requested user cannot be found"
  (100/2534014, about 4% of the commenters on that busy reel). A refused
  giveaway is given up at once. If Meta refuses ten new comments in a row,
  that isn't about the comments (a permission, a block on the account): the
  bot holds the teasers instead of giving them up.
- **The same person again**: a second comment with the keyword within an hour
  of that person's teaser (impatient, or the DM sat in their message
  requests) gets no second teaser and no second "DM sent" under it; the
  stats count it as `skipped`. A day later it does get one: a reminder can be
  what gets the tap.
- **Never twice**: a comment gets one row in the database, ever, so Meta
  sending a webhook again, or the sweep finding a comment the webhook brought,
  adds nothing. A DM is known by its message id for two days.
- **The public reply** gets one try, after the DM. If Instagram answers it
  with "slow down", the bot posts none for an hour; DMs carry on.
  `PUBLIC_REPLIES_PER_HOUR=200` caps them (comments past the cap get the DM
  without a public reply); 0, the default, is no cap.
- **A restart keeps the line.** On a deploy the sends in flight finish first
  if Railway gives them time: it kills the old process at once unless
  `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` is set (30 is plenty). A teaser that
  was cut off is tried again two minutes later; a giveaway that was cut off
  is not (it may have arrived).

`/admin/stats` shows the line: comments `waiting`, `sent`, `failed` and
`skipped` per keyword, giveaways by how they went out (`button`, `keyword`, or
`reply` in busy mode), private replies in the last hour, and whether the bot
is holding anything back. Comments that were given up for a reason you have
since fixed go back in line with:

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/requeue?days=7"
```

## What you need

- An Instagram creator or business account.
- A Meta developer account (free) at
  [developers.facebook.com](https://developers.facebook.com).
- A server with a public HTTPS address and a disk that stays. The steps below
  use [Railway](https://railway.com) (its Hobby plan is $5 a month).
- Node 24 to run it locally. It runs the TypeScript directly: no build step,
  no runtime dependencies.

## Run it locally

```bash
npm install
cp .env.example .env
npm test
npm run dev
```

## 1. Deploy

Deploy first: Meta checks the webhook address when you save it.

```bash
railway init --name instagram-dm-bot
railway up --detach
railway volume add --mount-path /data
railway variable set DB_PATH=/data/bot.db
railway variable set IG_VERIFY_TOKEN=$(openssl rand -hex 24)
railway variable set ADMIN_KEY=$(openssl rand -hex 24)
railway variable set CONTACT_EMAIL=you@example.com
railway variable set IG_USERNAME=yourhandle
railway domain
```

- `railway domain` prints the public address, called `<domain>` below.
- `railway variable list --kv` shows the two random values when you need them.
- Check that `https://<domain>/health` says ok and `https://<domain>/privacy`
  shows the notice. Read that notice: it is published under your name, so it
  has to be true for you. `OWNER_NAME` and `OWNER_URL` add who runs the account.

## 2. The Meta app

These are the steps that worked on 17 November 2026. Meta moves its dashboard
around, so the names may have changed by the time you read this.

1. **Create App** → a name → use case **Manage messaging & content on
   Instagram** → **Create app**.
2. **App settings → Basic**:
   - Privacy policy URL: `https://<domain>/privacy`
   - User data deletion (instructions URL): `https://<domain>/privacy#data-deletion`
   - Category: Messenger bots for business.
3. **Use cases → Customize → API setup with Unified login**. It only opens once
   the app has a business portfolio (**+ Business portfolio**). Connecting a
   portfolio isn't the same as verifying it, and it wasn't asked to be verified.
4. **App roles → Roles → Add People → Instagram Tester** → your account, then
   accept the invite at instagram.com → Settings → Apps and websites → Tester
   invites.
5. **Step 1, Configure your app** → **Create new configuration** → **Create
   from template**. It gives a system-user token that never expires.
6. **Step 3, Configure webhooks**:
   - Callback URL: `https://<domain>/webhook`
   - Verify token: your `IG_VERIFY_TOKEN`
   - Leave "Attach a client certificate" off. The bot checks each webhook's
     signature instead.
   - Click **Verify and save**, then subscribe `comments`, `messages` and
     `messaging_postbacks`.
7. **Step 2, Generate token** next to your account, then set it without it
   landing in your shell history (macOS):

   ```bash
   pbpaste | railway variable set IG_ACCESS_TOKEN --stdin
   ```

8. **App settings → Basic → App secret → Show**, then:

   ```bash
   pbpaste | railway variable set META_APP_SECRET --stdin
   ```

9. Set `IG_USER_ID` to the account id that step 2 shows next to your account.
   With a system-user token the bot calls the account by this id.

## 3. Publish the app

While the app is in development, Meta only sends events from accounts that
have a role on it. On the app's **Publish** page, publishing asked only for the
privacy policy URL. After that, comments from strangers were answered, with no
App Review and no Business Verification. Meta's docs say live data needs App
Review, so yours may be asked for it: then submit `instagram_manage_comments`
and `instagram_manage_messages` with a screen recording of the comment, the
DM and the tap.

The **Test** button next to each webhook field sends a sample event with
made-up ids. Expect a logged failure: it shows the signature check and the
plumbing work.

## 4. First real test

From another Instagram account (the bot ignores yours), comment the keyword
under a post whose caption asks for it. A DM with the button should arrive
within seconds; tap it. Watch it happen with `railway logs`.

If DMs work but comments trigger nothing, Meta isn't sending comment webhooks
to your app. The sweep still finds keyword comments every 10 minutes
(`SWEEP_MINUTES`), so it works either way, just slower.

## What each keyword sends

One note per post in `giveaways/`, in Markdown. Three examples are there. A
note needs two things:

```markdown
## Caption

Comment WORKFLOW and I'll send you the workflow 👇

## DM for people who comment WORKFLOW

Here you go 👇

The workflow: example.com/workflow
```

- The caption line gives the button message its promise: "Tap the button
  below and I'll send you the workflow."
- The DM section is sent word for word. It has to fit in one Instagram
  message, 1,000 bytes. If it doesn't, the next step fails and names the note.
- `GROUP_LINE`, if you set it, goes under every one-message DM after an empty
  line, when the two still fit in one message: an invitation to your group,
  say. Unset, nothing is added.

Then:

```bash
npm run giveaways
```

It writes `data/giveaways.json`, which is what the bot reads. Commit it and
deploy (`railway up`). Set `GIVEAWAYS_DIR` to keep your notes somewhere else.

Each new post: put "Comment KEYWORD and I'll send you …" in its caption (the
bot reads the live caption), write its note, run `npm run giveaways`, deploy.
A keyword can also be added without a note or a deploy: the next section.

## Keywords without a deploy (`/admin/giveaways`)

A keyword and its DM can also be added while the bot runs. It counts from the
very next comment, tap or DM, and a restart keeps it: it is in the database,
not in `data/giveaways.json`. A program of your own that schedules reels can
add each reel's keyword this way. By hand it is three calls:

```bash
curl -X PUT -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/giveaways/LAUNCH" \
  -d '{ "promise": "the launch checklist", "messages": ["Here you go 👇\n\nThe checklist: example.com/launch"], "source": "my-scheduler" }'
curl -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/giveaways"
curl -X DELETE -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/giveaways/LAUNCH"
```

- **PUT** adds the keyword, or replaces what it sends (it answers 201 the
  first time, 200 after that). `promise` finishes the button message's "Tap
  the button below and I'll send you …". `messages` is the DM, as a list with
  one text in it. `source` says where the keyword comes from; left out, it is
  `api`.
- **PUT turns down**, in a sentence that says why, and then changes nothing:
  - a keyword that isn't 3 to 12 capital letters or digits;
  - a keyword that is in `data/giveaways.json`. The file's keywords keep their
    place and can't be overwritten from here;
  - a keyword that reads like one there already: KEYS next to KEY, or one typo
    away from a keyword of six letters or more. A DM that says one could get
    the other's giveaway;
  - a message over 1,000 bytes of UTF-8, or an empty one;
  - more than one message. A giveaway is one DM. With `"allowSplit": true` it
    may be up to five, sent in order; if a send fails half-way, the next try
    starts again from the first part;
  - an empty promise, one over 200 bytes, or no messages.
- **GET** lists every keyword in the order of the alphabet: `from` says `file`
  or `runtime`, then its source, its promise and the size of each message in
  bytes. `?full=1` adds the messages themselves.
- **DELETE** removes a keyword that was added this way and answers with what
  it sent, in case it has to be put back. It never removes one of the file's.
  From that moment the comments under its post get no answer, the button on a
  teaser that is already out sends nothing, and a giveaway still in line for
  it fails. So remove a keyword whose post never went out, or whose post has
  gone quiet.
- If a later `npm run giveaways` puts the same keyword in the file too, the
  file's is the one that is sent. The list says so, and DELETE then takes the
  runtime copy away.

## Comments from before the bot

The sweep only looks at comments from the first start on. For older ones (up to
7 days back, Meta's limit), preview first, then send. `skip` takes the
usernames you already answered by hand:

```bash
curl -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/pending?days=7"
curl -X POST -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/backfill?days=7&skip=name1,name2"
```

## Post and schedule reels

The bot publishes a reel for you at a set time, any number of days ahead. You
hand it the video and the caption. It keeps the video on its volume, gives it
to Instagram 15 minutes before the time (`POST_LEAD_MINUTES`), waits until
Instagram has processed it, and publishes at the time. Telegram gets the
link, or the reason it didn't go out.

```bash
export BOT_URL=https://<domain>
export ADMIN_KEY=…        # railway variable list --kv
node scripts/post-reel.mjs schedule --video reel.mp4 --caption-file caption.txt --at "2027-03-20 18:30" --thumb-offset 2100
node scripts/post-reel.mjs list
node scripts/post-reel.mjs cancel --id 3
```

- `--at` is `now`, a plain `"2027-03-20 18:30"` (your computer's time), or a
  time with its offset (`2027-03-20T18:30:00+01:00`). The script prints the
  moment it understood, in local time and UTC, before it schedules anything.
- The cover is a frame of the video (`--thumb-offset`, in milliseconds) or a
  JPEG at a public address (`--cover-url`). `--ai-label` puts Instagram's AI
  label on the post; without the flag it's off.
- Checked when you schedule: 2,200 characters, 30 hashtags, 20 @ tags, 300 MB,
  an MP4 or MOV file.
- A reel is never published twice. Whenever the bot can't be sure a publish
  went through (a restart at the wrong second, no answer from Instagram), it
  asks Instagram first, and publishes again only when Instagram says it isn't
  out.
- What Instagram's upload host answers isn't the last word. On 20 November
  2026 it answered every file with HTTP 400 `ProcessingFailedError` and
  processed them anyway, so after a refused upload (or an answer that isn't a
  plain yes) the bot asks Instagram for the container's status and goes by
  that. `FINISHED`: the reel goes out at its time, and the post's note and
  Telegram say to check that the video plays whole. `ERROR` or `EXPIRED`:
  `failed`. Still processing: it keeps asking until 60 minutes after the time
  (`POST_GRACE_MINUTES`), then marks it `missed`. An upload that got no answer
  at all is sent again to a new container, unless the first one turns out to
  have the video after all. Either way a reel is published from one container
  only.
- If the bot was down at the time, the reel still goes out up to 60 minutes
  late (`POST_GRACE_MINUTES`). Later than that it's marked `missed` and you get
  a message, not a late post.
- You can cancel until the moment it is published.
- A post can carry a `meta`: an object of your own, at most 2,000 bytes as
  JSON. The bot keeps it and shows it with the post, and does nothing else
  with it. The script doesn't send one. It is for a program of your own that
  schedules reels through the same two calls the script makes: the post as
  JSON (`POST /admin/posts`), then its video as the body of
  `PUT /admin/posts/<id>/video`. `?source=` then lists the posts of one
  source, whatever became of them, so that program can ask what it scheduled
  before:

  ```bash
  curl -X POST -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/posts" \
    -d '{ "caption": "…", "at": "2027-03-21T15:00:00+01:00", "meta": { "source": "my-scheduler", "topic": "landing pages", "keyword": "LAUNCH" } }'
  curl -H "Authorization: Bearer $ADMIN_KEY" "https://<domain>/admin/posts?source=my-scheduler"
  ```

  `list` prints the topic of a post that has one. The list goes back 90 days:
  a post that is over is deleted 90 days after its time, like the other
  records.
- The videos wait on the volume next to the database (deleted once published,
  cancelled or failed), so the volume needs room for what is scheduled. An
  upload that would leave less than 200 MB free is turned down.
- Railway gives a request 5 minutes to upload its body ("Specs & Limits" in
  its docs): a 60 MB reel needs about 2 Mbit/s up. If the video doesn't make
  it, the script cancels the post again and says so.

The same script still posts straight to Instagram in two steps, without the
bot holding anything: `upload`, then `publish` when you're ready. Like the
bot, `upload` doesn't stop at a refused upload: it waits for the container's
status, and if the container finishes it says to check the video once it's
out. `railway run --` in front lends it the bot's token:

```bash
railway run -- node scripts/post-reel.mjs upload --video reel.mp4 --caption-file caption.txt
railway run -- node scripts/post-reel.mjs publish --container <id from upload>
```

## Day to day

- **Stats:** `curl -H "Authorization: Bearer $ADMIN_KEY" https://<domain>/admin/stats`
  gives teasers and giveaways per keyword (waiting, sent, failed, skipped),
  and under `queue` what's in line, private replies in the last hour, and
  anything on hold.
- **Token:** the system-user token never expires. (An older Instagram-login
  token would be swapped for a fresh 60-day one every week, automatically.) If
  Telegram says it stopped working, generate a new one (step 2.7) and set
  `IG_ACCESS_TOKEN` again.
- **Failures:** go to `railway logs`, and to Telegram if you set
  `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (one alert per kind per hour; a
  long "slow down" at most every six hours).
  A failure that passes is retried by itself; "failed" in the stats means the
  message was given up: Meta refused it, no answer came, or its time ran out.
- **Data:** records are deleted after 90 days, as `/privacy` says.

## Instagram's rules

From Meta's page "Send a Private Reply to a Commenter", read 18 November 2026:

- one message per comment;
- sent within 7 days of the comment;
- more messages only after the person answers, and within 24 hours of that.

A message holds at most 1,000 bytes. The button is a quick reply; it doesn't
show on Instagram on a computer, so the first message also says "Just reply
WORKFLOW".

## Files

| File | What it does |
|---|---|
| `src/server.ts` | Starts the bot: database, HTTP server, timers (queue, posts, sweep, token refresh, cleanup), shutdown |
| `src/app.ts` | The HTTP routes: `/webhook`, `/privacy`, `/health`, `/admin/*` (stats, backfill, posts, giveaways) |
| `src/instagram/bot.ts` | The flow: which comment gets a teaser, which tap or keyword DM a giveaway |
| `src/instagram/queue.ts` | Sends what's in line: a few at a time, inside Meta's limits, with retries |
| `src/instagram/giveaways.ts` | What each keyword sends: the keywords from `data/giveaways.json`, and the ones added while the bot runs |
| `src/instagram/teaser.ts` | The teaser DM, busy mode's reply, `GROUP_LINE`, and the public "DM sent" reply |
| `src/instagram/posts.ts` | Scheduled reels: the schedule, the video on disk, each step up to the publish |
| `src/instagram/sweep.ts` | Finds keyword comments the webhook missed; backfill |
| `src/instagram/match.ts` | How captions, comments and DMs are read |
| `src/instagram/token.ts` | The access token and its weekly refresh |
| `src/instagram/graph.ts` | The Instagram API calls |
| `src/db.ts` | SQLite (Node's built-in): the line of comments and giveaways, calls per hour, scheduled reels, runtime keywords, settings |
| `src/privacy.ts` | The privacy notice Meta asks for |
| `scripts/giveaways.ts` | Builds `data/giveaways.json` from the notes |
| `scripts/post-reel.mjs` | Schedules a reel through the bot, or posts one straight to Instagram |
| `test/` | `npm test`: the flows against a stand-in Instagram API |

## Licence

MIT. Use it, change it, sell what you build with it.
