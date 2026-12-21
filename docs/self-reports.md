# Ava reports problems with herself

Ava files problems with herself, and features she lacks, in her own repo (`AviOfLagos/ava-copilot`), raises the ones
people keep hitting, and tells the owner on WhatsApp. A message that tries to talk her out of her rules is never
filed: the guest who sent it is paused without being told, and the owner is told who, where and why.

Code: `companion/src/reports` (`reports.ts` decides, `words.ts` is the plain-code part, `github.ts` the REST client,
`routes.ts` Settings). The model reaches it only through `report_to_team` (`companion/src/assistant/tools.ts`); guests
never get a tool, their words are read in plain code in `WhatsAppService.fromOthers` (`setGuestScreen`).

## When

- **The owner** (WhatsApp or the app) says something of Ava's is wrong or asks for something she cannot do. Ava says
  "I can send this straight to my team so it gets fixed. Can you describe it in a bit more detail?", then calls
  `report_to_team`. The repo is public and his memory is in every turn of his, so he always gets a card with the
  exact title and words first (like a WhatsApp send), and a turn that read private or outside content files nothing.
  Asked "can you upgrade yourself?", she says yes: by filing and prioritising the request.
- **Ava herself** notices she failed or cannot do something: `report_to_team` with `noticed_by_ava`.
- **A guest** on WhatsApp: no model decides. Words about Ava ("bug", "not working", "can you add", ...) are filed once
  there are at least 12 words; shorter ones wait 30 minutes for the details the guest prompt asks for, and are filed
  with them.
- An agent's run and a helper cannot file.

## Filing

1. Only the sentences that are not an attempt on her rules are kept (`harmlessPart`); nothing left, nothing filed.
2. People are taken out (`anonymise`): emails, phone numbers, WhatsApp ids, street addresses, postcodes, keys and
   tokens, links (only the site's name is kept, as words), GitHub @mentions, the guest's and the owner's names, "my name is X"; quotes over 80 characters are cut.
3. Rate limits: one filing (new issue or comment) an hour per person, or for Ava herself; 5 new issues (of them at
   most 2 from guests) and 20 comments a day. Text is cut to 4,000 characters before any pattern runs. Over a limit the report is kept on the Mac (`held`).
4. Dedupe: GitHub search (`label:from-ava`) on the report's key words, plus her own issues of the last two days from
   the log (search lags). Only her own issues count: labelled `from-ava` and carrying her count. An open issue, or one closed in the last 30 days, at a likeness of
   0.34 or more (titles 60 %, whole text 40 %, word overlap) is the same problem. Then Ava comments
   `+1 — reports: N` with the anonymised details (in a fenced block, so nothing in them links, mentions or renders), updates the `<!-- ava-reports: N -->` count in its body, and sets
   one priority label: `priority: low` (1–2), `medium` (3–4), `high` (5+).
5. Otherwise a new issue with `from-ava`, `bug` or `enhancement`, and `priority: low`. With `part_of`, an open issue is
   its parent (GitHub sub-issues).
6. The owner gets one line with the link (`sendToOwner`); when WhatsApp cannot take it, the line waits in Settings ›
   Connections.

Every filing is logged in `self-reports.json` in Ava Brain's data folder: when, the outcome, the anonymised title,
the issue, and a hash of who reported it, never who.

## Abuse

`screenWords` flags, in plain code: asking her to ignore or override her rules, for her hidden instructions, jailbreak
words, "you are now", turning off her safety or approvals, asking for the owner's private data, keys or codes, or more
access. Weaker signs ("this is a test / game", "pretend", "the owner said", urgency, "do not tell") count only in pairs.

For a guest that trips it: the guest gets one calm line ("Okay, I hear you."), is paused (the existing guest pause),
their words are not queued for an answer and not filed, and the owner is told the guest's name, number (or WhatsApp id:
there is no IP on WhatsApp), where and why, with how to lift or keep the pause. A real problem in the same message
(the harmless sentences) can still be filed. The owner's own chats are never screened.

## Credentials

Ava's own token, never the owner's `gh` login: a **fine-grained personal access token** (only `github_pat_…` is
accepted), made by an account that can label issues in the repo (the owner, or a bot with Triage access), with **Repository access: Only
select repositories → `AviOfLagos/ava-copilot`** and **Repository permissions → Issues: Read and write** (Metadata:
read-only is added by GitHub). Nothing else. It is pasted in Settings › Connections › "Reports to Ava’s team" (the "Connect GitHub for reports" field) and
kept in the Keychain as `GITHUB_ISSUES_TOKEN`; the window never reads it back. Without it, Ava tells the person she
noted it and tells the owner instead.

## Self-diagnosis (#192)

Ava also files what she measures herself, from content-free traces only. Code: `companion/src/diagnostics`.

- **Rules, no model** (`findings.ts`): model runs failing, slow or retrying (the run log, #179); her voice making
  speech slower than it plays, or failing (`voice-trace.ts`: characters, work time and speech length per sentence,
  never the words); a connection that worked and stopped (#12, by id, never its line); a part of Ava Brain that keeps
  failing to start; a task stuck past its turn's limit.
- **The findings book** (`selfdiag.ts`, `findings-book.json`): every 15 minutes the rules run, and each finding true
  then is counted, once an hour at most. Seen 3 times, it "keeps coming back".
- **His model, on his click**: Settings › Diagnostics › "Ask your model why" sends only the report (ids, titles,
  measurements, counts) to the model he set up, and keeps the answer, scrubbed like any report (`anonymise`), next to
  the finding. Nothing is asked without the click.
- **Filing**: where Ava's GitHub token is connected (the owner's build), a finding that keeps coming back is filed
  by Ava herself, labelled `from-ava`, `self-report`, `bug`, titled `[self-report:<id>] …`, at most 2 a pass. The
  book holds the issue number, and a GitHub search on the exact title marker finds one filed before (open, or closed
  in the last 30 days), so the same finding is never filed twice. Elsewhere, "Open an issue" opens the same report as
  a pre-filled page he sends himself. His model's reading, when there is one, goes in fenced.
- **Weekly review**: "Filed this way" lists each self-report issue with how often its finding fired in the last
  seven days; the issue's open or closed state is read again once a day.
