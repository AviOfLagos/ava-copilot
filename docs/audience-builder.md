# Audience builder

Part of the growth team (epic #82, `docs/growth-team.md`). It reshapes who a workspace's social account follows,
sees and is seen by, so the platform's feed starts showing the workspace to the people it wants.

## What Avi asked for

- **Targeting, per workspace.** He describes who to reach in plain words ("founders, PMs, TPMs and recruiters at YC
  companies and Wellfound startups"), plus signals that narrow it. Ava turns that into a target profile he can see and
  edit. Off for every workspace until he switches it on; Nexprove's own workspace first.
- **Discovery.** Matching accounts on the socials the workspace is signed into (X and LinkedIn first), then out through
  the graph: who they follow, who engages with them. Each account is scored against the profile, kept in a queue, and
  never engaged twice.
- **Engagement at a person's pace.** About 2–3 follows an hour, some likes, browsing their posts, following some of the
  people they follow, replying where they reply. Replies fit the thread and the workspace's voice. Daily caps, active
  hours, and a log of every action.
- **Two modes.** *Confirm*: every action waits for his tick, and a reply can be edited first; what he approves teaches
  Ava the reply style he accepts, and that rule is shown and can be reset. *Free fire*: a toggle that lets it act
  without asking; off by default, one click to turn off.
- **Insight.** Who was reached, follow-backs, mutuals, and the topics the target circle engages with, as content ideas.

## The platforms' own rules decide what may run alone

Checked 2026-12-21. These are the published rules, not a guess:

| Platform | What its rules say | What Ava does |
|---|---|---|
| X | Automated proactive following is not allowed; replies may be automated only when the person asked for them; scripting the website risks suspension ([automation rules](https://help.x.com/en/rules-and-policies/x-automation), [rules and best practices](https://help.x.com/en/rules-and-policies/x-rules-and-best-practices)). | Finds and scores people and drafts replies. Every follow, like and reply waits for Avi's tick (Confirm). Free fire is locked for X, with the reason shown. A learned reply rule pre-ticks a reply; it never sends it unasked. |
| LinkedIn | No third-party software or extension that scrapes or automates activity ([automated activity](https://www.linkedin.com/help/linkedin/answer/90586), [prohibited software](https://www.linkedin.com/help/linkedin/answer/a1341387)). | Never reads search pages or clicks anything there. People enter the queue only when Avi adds them. Ava opens the person's page in a tab, with the drafted reply to copy, and Avi clicks himself (hand-off). |

The rules live in one table in code (`src/background/audience/policy.ts`) with the source link. Free fire is available
only on a platform whose rules allow unattended actions; today that is none. The mechanism is built and tested on a
mocked platform, so a platform with an official, automation-friendly API can turn it on by changing that table alone.
This table is code, not a setting: nothing in the app or a page can widen it.

## Never

- No anti-bot evasion, CAPTCHA solving, fingerprint spoofing or hidden automation. Pacing is a rate limit, not a
  disguise: actions run in Ava's normal agent window on Avi's own signed-in session.
- No DMs, no connection requests with notes, no original posts. Follow, like and reply only.
- Nobody on the do-not-engage list, and nobody who blocked or is muted by the account. A profile that shows either is
  added to the list by itself.
- On any challenge, warning, rate limit or sign-in wall: the workspace's run stops at once, and the Inbox says what
  was seen. It starts again only from his click.
- Tests use mocked platforms only. No run against a real account in development.

## How it works

Deterministic core, model on top (rule 1 of the growth team):

| Piece | Code or model | Where |
|---|---|---|
| Target profile from his words | Light model drafts it; he edits; code cleans it | `audience/profile.ts` |
| Scoring an account | Code: roles, organisations, signals, exclusions against bio and name | `audience/profile.ts` |
| Queue, never twice, do-not-engage | Code, one record per platform+handle | `storage/lib/audience` |
| Pace: per-hour, per-day caps, active hours, gap between actions | Code | `audience/pace.ts` |
| Reply text | Smart model, from the post (as data) and the product's voice; code checks it (no links, no mentions he did not approve, no hashtags, length) | `audience/draft.ts` |
| Learned reply style | Code: length range, question or not, emoji, from what he approved and how he edited | `audience/style.ts` |
| Challenge, block and mute detection | Code, on what the run reports and saw | `audience/challenge.ts` |
| Insight and topics | Code: counts from the log; topics from words in posts the circle wrote | `audience/insight.ts` |
| Browser steps | An agent run of the built-in "Audience builder" agent, one step each, through the agent service | `audience/driver.ts` |

### One step per agent run, and the gate holds it to that step

Each browser step is one run of the workspace's Audience builder agent (`AgentService.requestRun`), in the agent's own
window, with its budget, log and Inbox. The run carries an `engage` grant on its chat, written only by background code:

- `read`: find people, read a profile, a timeline or a following list. Any follow, like, repost, reply or other commit
  is refused by the gate, so a page cannot talk the run into engaging.
- `follow` / `like`: one click of that kind on the approved host, once.
- `reply`: the reply box may be sent once, on the approved host, only with exactly the text he approved. Anything else
  gets the normal card.

### Confirm

1. Discovery fills the queue (X: `read` runs; LinkedIn: only what he adds).
2. For the best-scored people, Ava plans the next actions: follow; like one or two recent posts; reply to a post they
   replied to. Replies are drafted now.
3. The plan waits in the app (Settings › Audience) and as one Inbox item: tick, untick, edit a reply, then Approve.
4. Approved actions run at pace inside active hours, each its own run. Each one is logged.
5. What he approved (and how he edited it) updates the learned reply style. A later draft that fits it is pre-ticked.

### Insight

From the log and `read` runs of people already engaged (a few a day): reached, follows, likes, replies, follow-backs,
mutuals by week, and the top topics in their posts, each with a content idea ("Post about *agent evals*: 9 people in
your circle wrote about it this week"). Ideas go to the Social Manager as a bus message (`growth.topics`), never posted.

## Known limits

- A like run is held to the approved post's page, but the gate cannot yet tell the main post's Like from a Like on
  a reply under it. The task says the main post, a refusal of anything else ends the step, and the engine only
  plans likes of the person's own posts; a page that talks the agent into liking a reply there is the gap left.
- Active hours that cross midnight count the day the hour falls on.

## In the app

Settings › Workspaces › Audience (desktop app first; the extension owns the engine and state, the app reads the
workspaces picture through Ava Brain and sends changes back, as Product and Numbers do):

- per workspace: on/off, the description and the profile it made (editable), platforms with their rule line, mode,
  caps and hours;
- **Waiting for you**: the planned actions with ticks and editable replies; Approve / Skip;
- learned reply style with Reset; do-not-engage list with Add/Remove; Stop / Start again;
- insight and the last actions.

## Done means

Spec issue under #82; unit tests on a mocked platform for scoring, pacing, caps, hours, never-twice, do-not-engage,
challenge stop, the gate's `engage` grant, the learned style and the insight; the app pane tested; a security review.
A live run is Avi's call.
