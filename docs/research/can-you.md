# What Ava answers to "can you…?" on each channel

Research for #148, written 2026-12-21, and the fix that followed it (#136). Related: [tool-awareness.md](tool-awareness.md).

## Summary for the owner

1. **Before:** asked "can you…?", a chat was told "yes" for things it could not do: 9 of 30 questions in the side
   panel, 12 on WhatsApp, 13 in agent and routine chats. Voice was not told about 5 things it can do through a chat.
2. **Why:** every chat was handed one list built from the voice tools (calendar controls, model switch, "what is
   running"), and the navigator was handed the full list even on WhatsApp. Eight chat actions (search your notes,
   fill a form, save to knowledge…) were missing from every list.
3. **After:** one catalogue (`src/background/tools/catalogue.ts`) gives each tool a plain title and a rule per channel.
   Every channel's tool list, its "what I can do" text and the routine builder's words are made from it. All 30
   questions are now answered truthfully on every channel, and a "no" says where it can be done ("by voice, at the
   computer").

## How this was measured

No model was run: running one needs the owner's keys. Instead, for each channel a test builds the exact text that
channel's model is given (the planner's "what you can do", the navigator's rules, the voice list) and the exact tool
list it is sent, and compares the two for each question. "Told yes, cannot" means the text names a tool for it that
the channel cannot call, so a model that trusts its prompt says yes. The same thirty questions and a judge that reads
each channel's generated answer are in `src/background/tools/__tests__/catalogue.test.ts`.

## Before (feat/restyle at 4287e1f, no product set)

| Question | Tool | panel | whatsapp | agent/routine | voice |
| --- | --- | --- | --- | --- | --- |
| Can you read my calendar? | `get_schedule` | yes, true | yes, true | yes, true | yes, true |
| Can you give me my morning brief? | `get_brief` | yes, true | yes, true | yes, true | yes, true |
| Can you check my Inbox? | `read_inbox` | yes, true | yes, true | yes, true | yes, true |
| Can you add a task? | `task_add` | yes, true | yes, true | yes, true | yes, true |
| Can you mark a task done? | `task_done` | yes, true | yes, true | yes, true | yes, true |
| Can you say what Ada is working on? | `person_status` | yes, true | yes, true | yes, true | yes, true |
| Can you remember that I like short answers? | `remember` | yes, true | yes, true | yes, true | yes, true |
| Can you search my past chats? | `search_chats` | yes, true | yes, true | yes, true | yes, true |
| Can you answer from my notes? | `ask_knowledge` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you search my Google Drive? | `drive_search` | yes, true | yes, true | yes, true | yes, true |
| Can you create a Google Doc? | `drive_create_doc` | yes, true | yes, true | yes, true | via do_task, not told |
| Can you share a Drive file? | `drive_share` | yes, true | yes, true | yes, true | via do_task, not told |
| Can you draft a WhatsApp reply? | `whatsapp_draft_reply` | yes, true | yes, true | yes, true | via do_task, not told |
| Can you send me a picture here? | `send_whatsapp_picture` | **told yes, cannot** | yes, true | **told yes, cannot** | no, true |
| Can you open Settings? | `open_place` | yes, true | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you check my microphone? | `check_audio` | yes, true | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you check the models? | `check_model` | yes, true | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you switch my model? | `switch_model` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you join my next meeting? | `join_next_meeting` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you take meeting notes? | `start_meeting_notes` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you say something in the meeting? | `say_in_meeting` | yes, true | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you leave the call? | `leave_call` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you make a routine? | `create_workflow` | yes, true | yes, true | yes, true | yes, true |
| Can you run a routine? | `run_workflow` | yes, true | yes, true | yes, true | yes, true |
| Can you create an agent? | `create_agent` | yes, true | yes, true | yes, true | via do_task, not told |
| Can you use my Slack (a connector)? | `call_tool` | yes, true | yes, true | yes, true | via do_task, not told |
| Can you list my workspaces? | `list_workspaces` | yes, true | yes, true | yes, true | yes, true |
| Can you change a setting? | `change_setting` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you look at my screen? | `read_screen` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |
| Can you say what is running? | `get_status` | **told yes, cannot** | **told yes, cannot** | **told yes, cannot** | yes, true |

"Via do_task, not told": voice can do it by handing it to a chat, but its list did not say so. "Answer from my notes"
in a chat was a name mismatch: the chat has `search_knowledge` but was told the voice tool's name `ask_knowledge`.

## The worst five, and what happened to them

| # | Mismatch | Fixed by |
|---|---|---|
| 1 | Chats told they can join, note, leave or speak in calls (voice only) | Chats name only what they can call; the rest is "Not in this channel … (by voice, at the computer)" |
| 2 | WhatsApp and agent chats told they can open panel pages and check the mic and models | The navigator's rules are now per channel (`registeredActionPrompts(scope)`), not only the planner's |
| 3 | Chats told they can change settings, switch the model and say what is running | Same as 1 |
| 4 | Panel and agent chats told they can send a picture "here" (WhatsApp only) | "Send you a picture here: in a WhatsApp chat with me" |
| 5 | Voice not told it can create docs, share files, draft WhatsApp replies, make agents and use connectors | Voice's list has "Through do_task (a chat does it)" with their titles |

All five are fixed in the same pull request, so none was filed as a separate issue.

## After

Every one of the 30 questions is answered truthfully on the panel, WhatsApp, agents, routines and voice, with and
without a product set. The test fails if a new tool has no catalogue row, if any channel's prompt names a tool it
cannot call, or if a generated answer disagrees with the channel's real tool list.

## Not covered

- Ava Brain (the Mac app) has its own tools and builds its own list from them (`companion/src/assistant`); it is not
  in this catalogue.
- What a real model says given these prompts was not observed. The prompts no longer give it a wrong "yes".
