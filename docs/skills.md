# Skills: find, add, one per job

Skills are Markdown playbooks (the `SKILL.md` format of agent skills) that teach the browser agent a site or a kind
of task. They live in the extension (`src/storage/lib/skills`). Ava Brain and the Ava app read a picture of them
(`companion/src/workflows-view`, `skills_view_*` tables) and queue changes the extension makes on its paired tick.

## Ways in

| Way | Where | What happens |
| --- | --- | --- |
| "Find me a skill that…" in a chat | `companion/src/skills/tools.ts` | `find_skills` searches the trusted collections (`TRUSTED_SKILL_SOURCES` in `find.ts`), then public GitHub repositories (marked community). `install_skill` reads one and asks with a card: name, source, what it does, where it applies, what it can touch, what to look at twice, and its whole text. Only his click adds it. |
| The **+** in Skills (app) | `desktop/src/renderer/views/skills/AddSkill.tsx` | Paste text, a link, or a file / folder / zip. Ava Brain reads it (`POST /desktop/v1/skills/preview`), the window shows it, and Save takes a second click. |
| Teach mode (browser) | `src/side-panel/skills/TeachCard.tsx` | After a task that worked, Ava drafts a skill from it. |
| A link in the browser panel | `src/background/skills/install.ts` | Saved off, for review in the browser (unchanged). |

A skill added from the app or a chat is on at once: it was read and approved in the app, so the browser stores it as
`trust: 'external'` with `approvedSha256 === sha256` and checks that hash again before saving.

## One skill per job

Before adding, Ava compares the new skill with his own (`findSimilarSkill` in `src/storage/lib/skills/similar.ts`:
same name, same site, similar purpose and similar tips; never a built-in, and never two different sites). When one is
similar she proposes to **update it** instead (`mergeSkill`): his skill keeps its name and words, gains the sites and
keywords it lacked, and the lines it does not already say go under "## Added from …". The diff is shown before he
approves. Ava Brain sends `mergeContentHash` of the merged text; the browser merges the same way and refuses if the
hash differs, so what is saved is exactly what he read. "Add as a new skill" stays possible.

## Versions

Every change that replaces what a skill says (an edit, an update from its link, a merge, going back) keeps the old
version on the record (`versions`, newest first, at most `MAX_SKILL_VERSIONS`). The app lists them under the skill
with Restore; going back keeps today's text as a version too.

## Safety

- A skill is guidance only. Code in a skill folder is never installed (`classifyFile`), only Markdown.
- Words from outside are wrapped as untrusted when a skill loads (`background/skills/inject.ts`), and the gate stops
  every send, post or delete whatever a skill says.
- A skill can change nothing else: the only change kinds are `enabled`, `edit`, `add`, `merge`, `restore`, all on
  skills. No tool, permission or file of Ava's.
- Red flags (`skillRedFlags`) are shown on the card and in the app: actions, credentials, other sites, hidden text,
  attempts to change the rules, length. Hidden characters show as their codes.
- `find_skills` results are outside content (the turn becomes tainted). After private things, only words from his
  message are searched. `install_skill` takes only a link `find_skills` gave in this chat or one he wrote.
- Links are read through the public-only fetch (`publicOnlyFetch` + `followRedirects`): never the Mac's own services.
- Not offered in an agent's run, a helper, or a turn started by a helper's report.
