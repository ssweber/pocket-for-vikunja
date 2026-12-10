# Close a checklist at a set time

A template can say when its checklists close, for example 4:00 AM. Pocket finishes a checklist that is still open
after that time, and dates it to the last step done before the close. This file is the plan while it is being built.
Delete it once it is built.

## Why

A Shutdown checklist is left open overnight. The next morning someone ticks a step on it, or unticks one and ticks it
again, and the checklist finishes today instead of yesterday. It then counts toward today's goal. The earlier-day
offer (`finishDay`) is a guess the user can tap past, and it gives up when more than one step in ten was done after
that day. A finished checklist can't be ticked (`runs.js`, `locked`), so closing it on time protects it.

## Decisions

- **The setting is a clock time, "Close at 4:00 AM".** It is off by default. A checklist's window runs from when it
  was created to the first close time after that. A Shutdown started at 9 PM on Tuesday closes at 4 AM on Wednesday.
  A clock time beats "end of day", because midnight cuts off a late shutdown. It also beats "N hours after start",
  which gives a late start a late deadline.
- **It is stored as `pocket:close 04:00`** in the template's description, in 24-hour time. A checklist copies it when it
  starts, like `pocket:wait`, so changing the template changes only later checklists.
- **Any phone that can write closes it,** when Pocket loads the open checklists (`loadRunIndex`, which runs as Pocket
  opens and reads every open task in the checklist projects, steps included). Nothing runs on the server. If nobody
  opens Pocket, the checklist stays open in Vikunja's web app until someone does.
- **Closing is the `finish` op with `closed: true`.** Two phones that close the same checklist send the same keyed
  request, and Vikunja makes the change once. The op:
  - marks the checklist done, with no ✅. The person who opened Pocket didn't finish it.
  - writes a `pocket:closed` line in the checklist's description, so every phone, and an export, can tell later
    that it was closed by the time and not by a person.
  - moves `done_at` back to the last step done inside the window, through the plugin's `setDoneAt` route. `backdate`
    takes the window's start and end instead of a calendar day, because a window can cross midnight. With no step
    done in the window, `done_at` stays as Vikunja set it.
- **Open steps stay open,** as after finishing early.
- **Goals count a closed checklist,** like one finished early, unless no step was done in it. `finishedRuns` skips a
  copy with `pocket:closed` and `percent_done` 0, so it needs no request for the steps. Check that Vikunja's
  `copiedto` includes the description and `percent_done`.
- **On a template with Close at, there is no earlier-day offer.** The window decides the day. Templates without it
  keep `finishDay`.
- **A step ticked offline before the close and sent after it** lands on a finished checklist. The step is done, and
  the checklist's `done_at` doesn't move. This is the same as a tick that arrives after a teammate finished the
  checklist by hand.
- **Undo and Reopen.** A closed checklist reopens from its ⋯ menu as any finished one does. Reopening it removes
  both its `pocket:closed` and its `pocket:close` lines. Otherwise the next load would close it again at once. It
  stays open until someone finishes it.

## The screen

Screenshots from the real app, before and after side by side, are made before building. They show:

1. The template's sheet: a **Close at** row under the three Enforce switches, with a time box. Off by default, when the box reads Off, as Goal does. Tapping the box opens the phone's time
   picker, and clearing the time (Reset on an iPhone) turns it off.
   Note: "A checklist still open at this time is finished."
2. An open checklist with Close at set: "Closes 4:00 AM" on its row's meta line, wherever the row is shown.
3. A closed checklist: "Auto-closed" before the finish time on its row's meta line. The finish time is the last
   step's, as for any finished checklist. The ring already shows how many steps were done (2/4), so the line doesn't
   repeat it. On its own screen the card's heading reads "Auto-closed" instead of "Finished".

No toast when Pocket closes a checklist. The row says it (design rule 6).

## Parts

1. `checklists.js`: read and write `pocket:close`, the window (`closeAt(created, time)`), and which open checklists are
   past it. Unit tests, including a window that crosses midnight and a change to daylight saving time.
2. The `finish` op's `closed` option: no ✅, the `pocket:closed` line, and `backdate` over a range. A sample in
   `samples.mjs`. `reopen` removes both lines from a closed checklist.
3. Closing on load (`loadRunIndex`), and goals skipping an empty closed checklist.
4. The template sheet's setting and the words on the checklist's row and screen. `docs/guide.md` and `docs/data.md`.
5. An end-to-end test in `tests/checklists.mjs`: a checklist created before the close time, with a fixed clock after
   it, is finished with the right `done_at` when Pocket opens.
