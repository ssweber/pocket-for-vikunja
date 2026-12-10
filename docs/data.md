# What Pocket stores in Vikunja

How Pocket's templates, checklists, timers and answers look in Vikunja, for anyone editing them in Vikunja's web app or reading them for an export. The [guide](guide.md) covers using Pocket.

- [Templates and checklists](#templates-and-checklists)
- [Pocket's lines in descriptions](#pockets-lines-in-descriptions)
- [Timers](#timers)
- [Asks](#asks)
- [Answers](#answers)
- [Reactions](#reactions)
- [What the plugin writes](#what-the-plugin-writes)

## Templates and checklists

- A template is a task labeled `template`, titled "TEMPLATE: …", with its steps as done subtasks.
- A repeating template is a repeating task. Ticking it in the web app skips that occurrence.
- A checklist is a copy of the template, named like "Opening up · Oct 4 · #3". A name given when it starts, such as "Saturday", replaces the number.
- A checklist's steps are its subtasks. A step's notes, photos and asks are copied from the template's step, as are the template's own notes, attachments, labels and assignees.
- In Pocket, only the template's creator or an admin of its project can change it, delete it, or make a task into a template. Vikunja's web app doesn't know this rule, so anyone with write access can change a template there.
- The web app doesn't know the template's switches either, so anyone can tick a step there at any time.

## Pocket's lines in descriptions

Pocket keeps its own records as lines in descriptions. Pocket hides any line starting with `pocket:` from the notes and keeps it when the notes are edited. Leave them in place.

| Line | In | Means |
| --- | --- | --- |
| `pocket:checklists` | A project's description | The project holds templates and checklists. |
| `pocket:order 12 15 13` | A template's or checklist's description | The step order, by task id. Steps it doesn't list sort last. |
| `pocket:wait` | A template's or checklist's description | **Enforce step times** is on. |
| `pocket:in-order` | A template's or checklist's description | **Enforce step order** is on. |
| `pocket:assignees` | A template's or checklist's description | **Enforce step assignees** is on. |
| `pocket:close 04:00` | A template's or checklist's description | The checklist closes at 4:00 AM, 24-hour local time. Reopening an auto-closed checklist removes the line. |
| `pocket:closed` | A checklist's description | Pocket finished the checklist at its close time. Nobody ticked it, so it has no ✅. |
| `pocket:goal mon-fri 4 since 2026-11-23` | A template's description | The template's goal: 4 checklists finished a day, Monday to Friday, first set on Nov 23, 2026. A checklist doesn't copy it. |
| `pocket:run` | A checklist's description | The task is a checklist. |
| `pocket:step Preheat T#10m` | A checklist step's description | The template step it was copied from. |
| `pocket:added` | A checklist step's description | The step was added or repeated on this checklist, not copied from the template. |
| `pocket:ask …` | A step's description | An ask. See [Asks](#asks). |
| `pocket:answer` | The last line of a comment | The comment holds answers. See [Answers](#answers). |

A checklist copies `pocket:wait`, `pocket:in-order`, `pocket:assignees` and `pocket:close` when it starts, so changing the template's switches changes only later checklists.

## Timers

A step's timer is part of its title, in PLC duration syntax:

| Step title | Due |
| --- | --- |
| `Wipe the counters T#20m` | 20 minutes after the previous step is done. For the first step, after the checklist starts. |
| `Put the croissants in the oven {#croissants}` | No timer. `{#croissants}` names the step. |
| `Take the croissants out T#18m:croissants` | 18 minutes after the step named "croissants" is done, whatever is done in between. |

- Units are `d`, `h`, `m`, `s` and `ms`, and they combine: `T#1h30m`.
- A timer must refer to an earlier step, and names must be unique. Pocket checks this when a template is edited, reordered or started.
- A checklist's steps have `T#` and `{#…}` removed from their titles. The timer is kept in the step's `pocket:step` line.
- A step added during a checklist has no timer, and isn't "the previous step" for the step after it.
- A step timed from a repeated step counts from whichever copy was done last.

## Asks

An ask is a line in a step's description:

| Line | Records |
| --- | --- |
| `pocket:ask Notes: text` | A line of text |
| `pocket:ask Temp: number °C 0..5` | A number. The unit and the range are optional and can come in either order. |
| `pocket:ask Seal intact: yes-no` | Yes or No |
| `pocket:ask Belt: choice Good \| Worn \| Replace` | One of the options |
| `pocket:ask Fridge seal: photo` | A photo |

- The label is everything before the first `: `. A step with one ask can leave the label out, and the step's title is the label then.
- A range is `0..5`, `..5`, `0..` or `-18..-15`. Both ends are included.
- Pocket ignores a line it can't read. The template's row for that step says which line.
- The web app's editor turns some typed characters into symbols, such as `--` into a dash. Paste a line to keep it exactly as written.
- Changing a template's asks changes only checklists started afterwards.

## Answers

Each set of answers is a comment on the step. It has one `Label: value` line per answer, then the line `pocket:answer`:

```
Temp: 7.5 °C
Seal intact: Yes
pocket:answer
```

- A number is written with a full stop for decimals, then its unit.
- The comment's author and time say who answered and when.
- A corrected answer is a new comment. The newest answer for a label counts, and older comments stay.
- A number outside its range is saved as typed.

A photo answer is a file on the step, not a comment. Its name is the ask's label, or the step's title for an ask with no label, then the date and time it was taken: `Fridge seal 2026-11-28 07-42.jpg`. Characters a file name can't hold, such as `/`, become `-`. The file's uploader and time say who took it and when. The newest file with the ask's name counts.

To export answers, read the comments that end with `pocket:answer`, the files named for photo asks, and the asks in the step's description for their types and ranges. Vikunja sends a webhook to a private address, such as an n8n flow on the same network, only with `outgoingrequests.allownonroutableips: true` in its config.

## Reactions

Vikunja doesn't record who ticked a task, so Pocket records it with reactions.

- A checklist step done in Pocket gets a ✅ reaction from the person who ticked it, and a skipped step gets ⏭️. The web app shows "Done by … at 4:46 PM".
- A comment typed on a step before **Skip** is the reason it was skipped.
- Any task ticked in Pocket gets the ticker's ✅. **Done today** and **Copy week** list the tasks with your ✅, tasks assigned to you, tasks in projects only you can see, and checklists you started. A task ticked in the web app gets no ✅.
- Vikunja lets people remove only their own reactions. Un-ticking someone else's step in Pocket asks first, and leaves their reaction in place.

## What the plugin writes

The plugin passes Pocket's changes to Vikunja's API as the signed-in user, so Vikunja checks permissions as it does for any request. It writes three things of its own:

- **The `pocket_relay` table.** It keeps Vikunja's answer to each change for 31 days, so a change sent twice is made once. The answers include the tasks they changed. Removing the plugin leaves the table in place, and it can be dropped.
- **Step due dates**, with `steptimes: true`. When a step is marked done, the plugin sets the due date and a reminder on each step timed from it, at the completion time plus the timer. Marking the step incomplete clears them. It writes only incomplete steps of that checklist, only when the date changes, and leaves the task's modified time alone. The code is `writeStepDueDates` in [`pocket/main.go`](../pocket/main.go). The [guide](guide.md#step-times) lists its limits.
- **A checklist's done time**, when the user finishes a checklist on the day most of its steps were done, or when Pocket closes it at its close time. The plugin moves the checklist's `done_at` back to the time its last step on that day, or before the close, was marked done. Vikunja's API can't set `done_at`. The plugin moves it only earlier, only on a done task the user can edit, and only to the time of one of its done subtasks. The code is `setDoneAt` in [`pocket/main.go`](../pocket/main.go).
