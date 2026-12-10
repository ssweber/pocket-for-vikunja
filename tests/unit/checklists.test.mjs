// Checklist steps that don't need HTML (src/js/checklists.js): their order, their times, and what is shown for them.
// tests/parse.mjs covers the parts that need a browser. Those are reading and writing Pocket's lines in a description,
// and parsing steps as the user types them.
import './browser.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeAt,
  durText,
  finishDay,
  isClosedDesc,
  inOrder,
  lockOf,
  placeBefore,
  plainStep,
  problemText,
  roleOf,
  runParts,
  runRules,
  runWithoutDay,
  stepFrom,
  stepInfos,
  stepProblems,
  SKIP_MARK,
  stepsOf,
  stepTimes,
  stepWords,
  pastClose,
  withClosed,
  withRules,
  parseStep,
} from '../../src/js/checklists.js';
import { runTitle } from '../../src/js/sync.js';

const ids = list => list.map(s => s.id);

test('steps follow their order line, then the other steps by id, and ids that are no longer steps are skipped', () => {
  const steps = [{ id: 5 }, { id: 2 }, { id: 9 }, { id: 7 }];
  assert.deepEqual(ids(inOrder(steps, [9, 44, 5])), [9, 5, 2, 7]);
  assert.deepEqual(ids(inOrder(steps, null)), [2, 5, 7, 9]);
  assert.deepEqual(ids(steps), [5, 2, 9, 7], 'the list passed in is not changed');
});

test('an inserted step goes before the step it was put before, else after the step above it, else at the end', () => {
  assert.deepEqual(placeBefore([1, 2, 3], 9, 2, 1), [1, 9, 2, 3]);
  assert.deepEqual(placeBefore([1, 3], 9, 2, 1), [1, 9, 3]);
  assert.deepEqual(placeBefore([3], 9, 2, 1), [3, 9]);
  assert.deepEqual(
    placeBefore([1, 9, 2], 9, 2, 1),
    [1, 9, 2],
    'a step that is already in the order is not added again',
  );
});

test("a template's or checklist's steps with no order line are in id order", () => {
  assert.deepEqual(ids(stepsOf({ related_tasks: { subtask: [{ id: 8 }, { id: 3 }] } })), [3, 8]);
  assert.deepEqual(stepsOf(null), []);
});

test('a countdown is written with its two largest units', () => {
  assert.equal(durText(5400000), '1h 30m');
  assert.equal(durText(90061000), '1d 1h');
  assert.equal(durText(59000), '59s');
  assert.equal(durText(400), '0s');
  assert.equal(durText(0), '0s');
});

test('a timed step counts from the previous step, a named earlier step, or the start', () => {
  const steps = ['Heat the oven {#oven}', 'Roast T#40m:oven', 'Rest T#10m', 'Plate', 'Serve T#5m:later {#later}'].map(
    parseStep,
  );
  assert.deepEqual(
    [0, 1, 2, 3, 4].map(i => stepFrom(steps, i)),
    [null, 0, 1, null, null],
  );
  assert.equal(stepFrom([parseStep('First T#5m')], 0), -1, 'the first step counts from the start of the checklist');
});

/* A checklist's settings are lines in its notes. The order line, "pocket:order", is not "pocket:in-order". Writing a
   setting leaves the notes and Pocket's other lines as they are. */
test("a checklist's settings are read from its own lines, and writing one keeps the rest of its notes", () => {
  const off = { wait: false, order: false, who: false, close: null };
  assert.deepEqual(runRules('<p>Wear gloves</p><p>pocket:order 3 4</p>'), off);
  assert.deepEqual(runRules('<p>pocket:wait</p><p>pocket:in-order</p>'), { ...off, wait: true, order: true });
  assert.deepEqual(runRules('<p>pocket:assignees</p>'), { ...off, who: true });
  assert.deepEqual(runRules(''), off);
  assert.equal(
    withRules('<p>Wear gloves</p><p>pocket:order 3 4</p>', { order: true }),
    '<p>Wear gloves</p><p>pocket:order 3 4</p><p>pocket:in-order</p>',
  );
  assert.equal(withRules('<p>pocket:wait</p><p>pocket:in-order</p>', { wait: false }), '<p>pocket:in-order</p>');
  assert.equal(withRules('<p>Wear gloves</p>', { who: true }), '<p>Wear gloves</p><p>pocket:assignees</p>');
  assert.equal(withRules('<p>pocket:assignees</p><p>pocket:wait</p>', { who: false }), '<p>pocket:wait</p>');
});

test('a close time is read only as 24-hour time, and writing none removes it', () => {
  assert.equal(runRules('<p>pocket:close 04:00</p>').close, '04:00');
  assert.equal(runRules('<p>pocket:close 23:59</p>').close, '23:59');
  for (const bad of ['4:00', '24:00', '04:60', '04:00 AM'])
    assert.equal(runRules(`<p>pocket:close ${bad}</p>`).close, null);
  assert.equal(withRules('<p>Wear gloves</p>', { close: '04:00' }), '<p>Wear gloves</p><p>pocket:close 04:00</p>');
  assert.equal(withRules('<p>pocket:close 04:00</p>', { close: '05:30' }), '<p>pocket:close 05:30</p>');
  assert.equal(withRules('<p>pocket:close 04:00</p><p>pocket:wait</p>', { close: null }), '<p>pocket:wait</p>');
  assert.equal(
    withRules('<p>pocket:wait</p>', { close: '4am' }),
    '<p>pocket:wait</p>',
    'a time not in 24-hour form is not written',
  );
});

test('a checklist closes the first time after it was created that the clock reads its close time', () => {
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m);
  assert.deepEqual(closeAt(at(8, 21), '04:00'), at(9, 4), 'started at 9 PM, it closes at 4 AM the next morning');
  assert.deepEqual(closeAt(at(9, 1), '04:00'), at(9, 4), 'started at 1 AM, it closes at 4 AM the same morning');
  assert.deepEqual(closeAt(at(9, 4), '04:00'), at(10, 4), 'started at the close time, it closes a day later');
  assert.deepEqual(closeAt(at(9, 9), '17:30'), at(9, 17, 30));
});

test('across a change of clocks, a checklist closes at the clock time, not 24 hours on', () => {
  const was = process.env.TZ;
  process.env.TZ = 'America/New_York'; // the clocks go forward at 2 AM on 8 March 2026, and back at 2 AM on 1 November
  try {
    assert.deepEqual(closeAt(new Date(2026, 2, 7, 21), '04:00'), new Date(2026, 2, 8, 4));
    assert.deepEqual(closeAt(new Date(2026, 9, 31, 21), '04:00'), new Date(2026, 10, 1, 4));
    assert.equal(
      closeAt(new Date(2026, 2, 7, 21), '02:30').getHours(),
      3,
      'a time the clocks skip moves to the hour after',
    );
    assert.deepEqual(
      closeAt(new Date(2026, 2, 8, 5), '02:30'),
      new Date(2026, 2, 9, 2, 30),
      'the day after the skipped hour, the time is 2:30 again',
    );
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test('an open checklist with a close time is past it once the time comes, and a closed one is marked', () => {
  const run = {
    done: false,
    created: new Date(2026, 11, 8, 21).toISOString(),
    description: '<p>pocket:close 04:00</p>',
  };
  assert.equal(pastClose(run, new Date(2026, 11, 9, 3, 59)), false);
  assert.equal(pastClose(run, new Date(2026, 11, 9, 4)), true);
  assert.equal(pastClose({ ...run, done: true }, new Date(2026, 11, 10)), false, 'a finished checklist');
  assert.equal(pastClose({ ...run, description: '' }, new Date(2026, 11, 10)), false, 'no close time');
  const closed = withClosed(run.description, true);
  assert.equal(isClosedDesc(closed), true);
  assert.equal(runRules(closed).close, '04:00');
  const reopened = withClosed(closed, false);
  assert.equal(isClosedDesc(reopened), false);
  assert.equal(
    runRules(reopened).close,
    null,
    'reopening removes the close time, so the checklist is not closed again',
  );
});

/* The rules for when a step can be ticked (lockOf). Mix the dough is done at t0. Shape the loaves is due 20 minutes
   later, Bake 30 minutes after Mix the dough by name, and Take the loaves out 35 minutes after Bake. */
const bread = (done = {}) => {
  const t0 = Date.parse('2026-10-22T10:00:00Z'),
    NONE = '0001-01-01T00:00:00Z',
    step = (id, title, tpl, more = {}) => ({
      id,
      title,
      tpl,
      added: '',
      done: !!done[id],
      doneAt: done[id] ? new Date(done[id]).toISOString() : NONE,
      waiting: false,
      due_date: NONE,
      updated: new Date(t0 - 36e5).toISOString(),
      ...more,
    });
  const steps = [
    step(1, 'Mix the dough', 'Mix the dough {#dough}', { done: true, doneAt: new Date(t0).toISOString() }),
    step(2, 'Shape the loaves', 'Shape the loaves T#20m'),
    step(3, 'Bake', 'Bake T#30m:dough'),
    step(4, 'Take the loaves out', 'Take the loaves out T#35m'),
  ];
  return { t0, steps, step };
};
const locks = (steps, rules, now) => {
  const times = stepTimes(steps);
  return steps.map((s, i) => {
    const l = lockOf(steps, i, times, rules, now);
    return l && [l.icon, l.at, l.from.title];
  });
};
// Each step's lock for user `me` as [who it waits for, whether Skip works], with `people` on each step by index.
const whoLocks = (steps, rules, me, people) => {
  const times = stepTimes(steps),
    on = steps.map((s, i) => ({ ...s, people: people[i] || [] }));
  return on.map((s, i) => {
    const l = lockOf(on, i, times, rules, 0, me);
    return l && [l.who ? l.who.map(u => u.username).join(' ') : l.from.title, l.skip];
  });
};

test('with no settings on, every step can be ticked at any time', () => {
  const { t0, steps } = bread();
  assert.deepEqual(locks(steps, { wait: false, order: false }, t0), [null, null, null, null]);
});

test('"Enforce step times": a timed step waits for the step it counts from, then for its time, with an hourglass', () => {
  const { t0, steps } = bread();
  const wait = { wait: true, order: false };
  assert.deepEqual(locks(steps, wait, t0 + 6e4), [
    null,
    ['hourglass', t0 + 20 * 6e4, 'Mix the dough'],
    ['hourglass', t0 + 30 * 6e4, 'Mix the dough'], // counts from a named step (T#30m:dough)
    ['hourglass', null, 'Bake'], // Bake is open, so the time isn't known yet
  ]);
  assert.deepEqual(locks(steps, wait, t0 + 20 * 6e4).slice(1, 3), [
    null,
    ['hourglass', t0 + 30 * 6e4, 'Mix the dough'],
  ]);
  steps[1].done = true; // a done step is never locked
  assert.equal(locks(steps, wait, t0)[1], null);
});

test('"Enforce step order": a step waits for the nearest open step above it, with a padlock, and a skipped step is done', () => {
  const { t0, steps } = bread();
  const order = { wait: false, order: true };
  assert.deepEqual(locks(steps, order, t0), [
    null,
    null, // the step above is done, and its time doesn't matter
    ['lock', null, 'Shape the loaves'],
    ['lock', null, 'Bake'],
  ]);
  steps[2].done = true; // Bake was skipped, which marks it done
  assert.deepEqual(locks(steps, order, t0).slice(2), [null, ['lock', null, 'Shape the loaves']]);
});

test('with both on, a step shows the padlock until every step above it is done, then the hourglass until its time', () => {
  const { t0, steps } = bread();
  const both = { wait: true, order: true };
  assert.deepEqual(locks(steps, both, t0 + 6e4)[1], ['hourglass', t0 + 20 * 6e4, 'Mix the dough']);
  assert.deepEqual(locks(steps, both, t0 + 6e4)[2], ['lock', null, 'Shape the loaves']);
  steps[1].done = true;
  assert.deepEqual(locks(steps, both, t0 + 6e4)[2], ['hourglass', t0 + 30 * 6e4, 'Mix the dough']);
  assert.equal(locks(steps, both, t0 + 30 * 6e4)[2], null, 'at its time the step can be ticked');
});

test('a step added during a checklist counts where it was put for "Enforce step order", and never waits for a time', () => {
  const { t0, steps, step } = bread();
  // Check the oven is inserted before Bake, and a repeat of Shape the loaves keeps that step's line.
  steps.splice(2, 0, step(5, 'Check the oven', null, { added: 'Inserted' }));
  steps.push(step(6, 'Shape the loaves', 'Shape the loaves T#20m', { added: 'Repeated' }));
  assert.deepEqual(locks(steps, { wait: true, order: false }, t0).slice(2), [
    null,
    ['hourglass', t0 + 30 * 6e4, 'Mix the dough'],
    ['hourglass', null, 'Bake'],
    null,
  ]);
  steps[1].done = true;
  assert.deepEqual(locks(steps, { wait: false, order: true }, t0).slice(2), [
    null,
    ['lock', null, 'Check the oven'],
    ['lock', null, 'Bake'],
    ['lock', null, 'Take the loaves out'],
  ]);
});

test(`"Enforce step assignees": only a step's assignees can tick or skip it, and a step with nobody on it is open`, () => {
  const { steps } = bread();
  const bob = { id: 2, username: 'bob' },
    sam = { id: 3, username: 'sam' },
    dev = { id: 1, username: 'dev' };
  const who = { wait: false, order: false, who: true },
    people = [[], [bob], [dev], [bob, dev]];
  assert.deepEqual(whoLocks(steps, who, dev.id, people), [null, ['bob', false], null, null]);
  assert.deepEqual(
    whoLocks(steps, who, bob.id, people),
    [null, null, ['dev', false], null],
    'any one of them is enough',
  );
  assert.deepEqual(whoLocks(steps, who, dev.id, [[], [], [bob, sam]]).slice(1, 3), [null, ['bob sam', false]]);
  assert.deepEqual(
    whoLocks(steps, { ...who, who: false }, dev.id, people),
    [null, null, null, null],
    'with the setting off, assignees lock nothing',
  );
  steps[1].done = true;
  assert.equal(whoLocks(steps, who, dev.id, people)[1], null, 'a done step is never locked');
});

test('with "Enforce step order" too, a step waits for its assignees first, and only an order lock lets Skip through', () => {
  const { steps } = bread();
  const bob = { id: 2, username: 'bob' },
    both = { wait: false, order: true, who: true },
    people = [[], [], [bob], []];
  assert.deepEqual(whoLocks(steps, both, 1, people), [
    null,
    null,
    ['bob', false], // Shape the loaves is open above it, but the person lasts longer
    ['Bake', true],
  ]);
  assert.deepEqual(whoLocks(steps, both, bob.id, people)[2], ['Shape the loaves', true], 'bob still waits for order');
});

test("a template's steps are shown with when each is due, its name, and any problem", () => {
  const shown = stepInfos(['Heat the oven T#0m {#oven}', 'Roast T#40m:oven', 'Baste T#20m:gravy', 'Plate']);
  assert.deepEqual(shown, [
    { title: 'Heat the oven', text: 'Due at the start · named “oven”', timed: true, problem: '' },
    { title: 'Roast', text: 'Due 40m after “Heat the oven”', timed: true, problem: '' },
    { title: 'Baste', text: '', timed: false, problem: 'no step is named “gravy”' },
    { title: 'Plate', text: '', timed: false, problem: '' },
  ]);
  assert.equal(
    problemText(stepProblems(['A T#5m:b', 'B {#b}', 'C T#x'])),
    'step 1, “A”: its time counts from “b”, which has to be an earlier step (and 1 more)',
  );
});

test("a step's time is written in words, as Pocket shows it", () => {
  const titles = ['Put the roast in {#roast}', 'Baste T#40m:roast', 'Peel T#1h30m', 'Lost T#5m:nobody'];
  assert.equal(stepWords(titles[1], titles), 'Baste 40m after Put the roast in');
  assert.equal(stepWords(titles[2], titles), 'Peel in 1h 30m');
  assert.equal(stepWords(titles[3], titles), titles[3], 'a step that counts from a missing step is left as written');
  assert.equal(stepWords('Plate', titles), 'Plate');
});

/* What a task is in Checklists. Only a task in a Checklists project (7 here) has a role, so a task labelled "template"
   anywhere else is an ordinary task. Vikunja leaves the labels out of a subtask's parent, so Pocket goes by what it has
   seen of the parent: 100 is a template in Vikunja's copies, 101 a template kept from Checklists, and 102 a template in the
   same list. A parent titled "TEMPLATE: ..." counts too. The run, step and added lines need a browser, so their rows
   are in tests/parse.mjs. */
test("a task's role in Checklists comes from its project, its label, its links, its dates and its parent", () => {
  const L = [{ title: 'template' }],
    DUE = '2026-10-20T09:00:00Z',
    copied = { copiedfrom: [{ id: 900 }] },
    under = (id, title = 'Task') => ({ parenttask: [{ id, title }] });
  const t = (project_id, f = {}) => ({
    id: 1,
    title: 'Task',
    done: false,
    project_id,
    labels: [],
    description: '',
    due_date: '0001-01-01T00:00:00Z',
    related_tasks: {},
    ...f,
  });
  const known = {
    checklistIds: new Set([7]),
    copyOf: id => (id === 100 ? { id: 100, labels: L } : undefined),
    kept: { 101: { id: 101 } },
    list: [{ id: 102, done: true, project_id: 7, labels: L, related_tasks: {} }],
  };
  const rows = [
    ['labelled, done', t(7, { labels: L, done: true }), 'template'],
    ['labelled, open with a date (a template that repeats)', t(7, { labels: L, due_date: DUE }), 'template'],
    ["labelled, open with no date (Make template didn't finish)", t(7, { labels: L }), 'template'],
    [
      'labelled, copied, open with a date (a checklist being set up)',
      t(7, { labels: L, due_date: DUE, related_tasks: copied }),
      'template',
    ],
    ['labelled, copied, open with no date', t(7, { labels: L, related_tasks: copied }), 'template'],
    ['labelled, copied, done', t(7, { labels: L, done: true, related_tasks: copied }), 'template'],
    ['copied, open', t(7, { related_tasks: copied }), 'run'],
    ['copied, done (a finished checklist)', t(7, { done: true, related_tasks: copied }), 'run'],
    ['open', t(7), 'candidate'],
    ['done, with a date', t(7, { done: true, due_date: DUE }), 'candidate'],
    ['a subtask copied from a step', t(7, { related_tasks: { ...under(200), ...copied } }), 'step'],
    ['a labelled subtask copied from a step', t(7, { labels: L, related_tasks: { ...under(200), ...copied } }), 'step'],
    [
      'a subtask copied from a step, under a template',
      t(7, { done: true, related_tasks: { ...under(100), ...copied } }),
      'step',
    ],
    ["a subtask of a template in Vikunja's copies", t(7, { done: true, related_tasks: under(100) }), 'tplstep'],
    ['a subtask of a template kept from Checklists', t(7, { done: true, related_tasks: under(101) }), 'tplstep'],
    ['a subtask of a template in the same list', t(7, { done: true, related_tasks: under(102) }), 'tplstep'],
    [
      'a subtask of a parent titled "TEMPLATE: ..."',
      t(7, { done: true, related_tasks: under(103, 'TEMPLATE: Closing') }),
      'tplstep',
    ],
    ['a subtask of an ordinary task', t(7, { related_tasks: under(104) }), null],
    ['a labelled subtask of an ordinary task', t(7, { labels: L, related_tasks: under(104) }), null],
    ['elsewhere: labelled, done', t(5, { labels: L, done: true }), null],
    ['elsewhere: labelled, open with a date', t(5, { labels: L, due_date: DUE }), null],
    ['elsewhere: copied, open', t(5, { related_tasks: copied }), null],
    ['elsewhere: a subtask copied from a step', t(5, { related_tasks: { ...under(200), ...copied } }), null],
    ['elsewhere: a labelled subtask', t(5, { labels: L, related_tasks: under(104) }), null],
    [
      'elsewhere: a subtask of a parent titled "TEMPLATE: ..."',
      t(5, { related_tasks: under(103, 'TEMPLATE: Closing') }),
      null,
    ],
    ['no task', null, null],
  ];
  assert.deepEqual(
    rows.map(([shape, task]) => [shape, roleOf(task, known)]),
    rows.map(([shape, , role]) => [shape, role]),
  );
});

test('a template and a checklist order their steps by their own line, and a task labelled "template" elsewhere follows the List view', async () => {
  const { component } = await import('./fake.mjs'),
    { default: checklists } = await import('../../src/js/app/checklists.js');
  const app = component(checklists),
    L = [{ title: 'template' }];
  app.checklistIds = new Set([7]);
  const own = f =>
    app.hasOwnOrder({ id: 1, done: true, project_id: 7, labels: [], description: '', related_tasks: {}, ...f });
  assert.deepEqual(
    [
      own({ labels: L }),
      own({ related_tasks: { copiedfrom: [{ id: 2 }] } }),
      own({}),
      own({ project_id: 5, labels: L }),
    ],
    [true, true, false, false],
  );
});

// A template that Make template didn't finish, or a copy still being set up as a checklist, has the sheet of a task that
// can become a template, so Make template can finish it.
test("a template that isn't ready to start has the sheet of a candidate", async () => {
  const { component } = await import('./fake.mjs'),
    { default: checklists } = await import('../../src/js/app/checklists.js');
  const app = component(checklists),
    L = [{ title: 'template' }],
    DUE = '2026-10-20T09:00:00Z';
  app.checklistIds = new Set([7]);
  const sheet = f => {
    app.tasks = {
      1: {
        id: 1,
        done: false,
        project_id: 7,
        labels: L,
        description: '',
        due_date: '0001-01-01T00:00:00Z',
        related_tasks: {},
        ...f,
      },
    };
    app.sheet = { id: 1 };
    return [app.role(app.sheetTask), app.checklistRole];
  };
  assert.deepEqual(sheet({ done: true }), ['template', 'template']);
  assert.deepEqual(sheet({ due_date: DUE }), ['template', 'template'], 'a template that comes round');
  assert.deepEqual(sheet({}), ['template', 'candidate'], 'open with no date');
  assert.deepEqual(
    sheet({ due_date: DUE, related_tasks: { copiedfrom: [{ id: 2 }] } }),
    ['template', 'candidate'],
    'a copy being set up',
  );
  assert.deepEqual(sheet({ labels: [] }), ['candidate', 'candidate']);
});

// A start before the due day leaves the template as it is (tickOf), so the note can't promise that every start marks
// it done.
test('the note on a template due once says that only a start on or after its due day marks it done', async () => {
  const { component } = await import('./fake.mjs'),
    { default: checklists } = await import('../../src/js/app/checklists.js');
  const app = component(checklists);
  app.checklistIds = new Set([7]);
  app.tasks = {
    1: {
      id: 1,
      title: 'TEMPLATE: Closing',
      done: false,
      project_id: 7,
      labels: [{ title: 'template' }],
      description: '',
      due_date: '2026-10-20T09:00:00Z',
      repeat_after: 0,
      related_tasks: {},
    },
  };
  app.sheet = { id: 1 };
  assert.match(
    app.comesRoundNote,
    / Starting a checklist on or after its due day marks “Closing” done, because it doesn't repeat\. Choose Repeats/,
  );
});

test("a checklist's title is its template's name, the day, then its number or typed name, and a title with the day last is still read", () => {
  const made = new Date(2026, 9, 8, 7, 30),
    created = made.toISOString(),
    day = d => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  assert.equal(runTitle('Opening up', '#3', made), `Opening up · ${day(made)} · #3`);
  assert.equal(runTitle('Opening up', 'Saturday', made), `Opening up · ${day(made)} · Saturday`);
  assert.deepEqual(runParts(`Opening up · ${day(made)} · #3`, created), {
    template: 'Opening up',
    day: day(made),
    name: '#3',
    old: false,
  });
  assert.deepEqual(
    runParts(`Bar · late · ${day(made)} · Night · shift`, created),
    { template: 'Bar · late', day: day(made), name: 'Night · shift', old: false },
    'a dot in a name stays in the name',
  );
  assert.deepEqual(
    runParts(`Opening up · run 3 · ${day(made)}`, created),
    { template: 'Opening up', day: day(made), name: 'run 3', old: true },
    'a title from when the day was written last is marked old',
  );
  assert.deepEqual(
    runParts(`Opening up · ${day(new Date(2026, 9, 5))} · Saturday`, created)?.name,
    'Saturday',
    'a checklist started offline and created in Vikunja days later',
  );
  const other = day(new Date(2026, 8, 20));
  assert.equal(
    runParts(`Opening up · ${other} · #3`, created),
    null,
    'a day other than the start day is not taken apart',
  );
  assert.equal(runParts('Opening up', created), null);
  assert.equal(runParts(`Opening up · ${day(made)}`, created), null);
  assert.deepEqual(
    runParts(`Opening up · ${other} · #3`, created, true),
    { template: 'Opening up', day: other, name: '#3', old: false },
    'when changing the name, the title is read by its look, with the number last',
  );
  assert.deepEqual(
    runParts(`Opening up · Nights · ${other}`, created, true),
    { template: 'Opening up', day: other, name: 'Nights', old: true },
    'otherwise the title is read as older titles were written, with the day last',
  );
  assert.equal(runWithoutDay(`Opening up · ${day(made)} · #3`, created), 'Opening up · #3');
  assert.equal(runWithoutDay(`Opening up · run 3 · ${day(made)}`, created), 'Opening up · run 3');
  assert.equal(
    runWithoutDay('Stocktake · back room', created),
    'Stocktake · back room',
    'any other name is left whole',
  );
});

test("a checklist's screen keeps a step's title in the template, taken from the step it was copied from", () => {
  const s = plainStep({
    id: 4,
    title: 'Roast',
    done: false,
    related_tasks: { copiedfrom: [{ id: 2, title: 'Roast T#40m:oven' }] },
  });
  assert.equal(s.tpl, 'Roast T#40m:oven');
  assert.equal(s.from, 2);
  assert.equal(s.added, '');
  assert.equal(s.percent_done, 0);
});

test("a template and its steps change only for the person who made it or a project admin, and read access can't start one", async () => {
  const { component } = await import('./fake.mjs'),
    { default: runs } = await import('../../src/js/app/runs.js');
  const app = component(runs),
    tpl = { id: 1, project_id: 7, created_by: { id: 1 } };
  const show = t => ({ tasks: { [t.id]: t }, sheet: { id: t.id } });
  Object.assign(app, { user: { id: 2 }, perms: { 7: 1 }, ...show(tpl), checklistRole: 'template', parentTask: null });
  const say = () => [app.canEdit, app.templateNote.split('. ').slice(1).join('. ')];
  assert.deepEqual(
    say(),
    [false, 'Only the person who made this template or a project admin can change it.'],
    "write access, someone else's template",
  );
  app.user = { id: 1 };
  assert.deepEqual(say(), [true, 'Tap to edit. Hold to reorder. Swipe left to delete.'], 'its maker');
  Object.assign(app, { user: { id: 2 }, perms: { 7: 2 } });
  assert.equal(app.canEdit, true, 'a project admin');
  Object.assign(app, { perms: {} });
  assert.equal(app.canEdit, true, 'access not loaded yet counts as admin, as it counts as write');
  Object.assign(app, {
    perms: { 7: 1 },
    ...show({ id: 9, project_id: 7, created_by: { id: 2 } }),
    checklistRole: 'tplstep',
    parentTask: tpl,
  });
  assert.equal(app.canEdit, false, "a template's step goes by its template's maker, not its own");
  Object.assign(app, { ...show({ id: 3, project_id: 7, created_by: { id: 1 } }), checklistRole: 'run' });
  assert.equal(app.canEdit, true, 'a checklist started from it stays open to everyone with write');
  Object.assign(app, { perms: { 7: 0 }, ...show(tpl), checklistRole: 'template' });
  assert.deepEqual(
    [app.canEdit, app.templateNote],
    [
      false,
      "Read only. You can see this template, but not start a checklist from it. Ask the project's owner for write access.",
    ],
  );
});

// Checklists for a project with checklist `run` finished today, and `open` its open tasks. `more` answers any other
// path.
const loaded = async (run, open, more = () => null) => {
  const { component } = await import('./fake.mjs'),
    parts = await Promise.all(['tasks', 'checklists', 'runs', 'cards'].map(p => import(`../../src/js/app/${p}.js`)));
  const app = component(...parts.map(p => p.default)),
    json = x => new Response(JSON.stringify(x), { status: 200 });
  Object.assign(app, {
    checklistProjects: [{ id: 7, title: 'Checklists' }],
    checklistIds: new Set([7]),
    perms: {},
    pending: [],
    loadLabels: async () => [],
  });
  globalThis.fetch = async url => {
    const u = new URL(url),
      f = u.searchParams.get('filter');
    return json(
      more(u.pathname, u.searchParams) ??
        (f?.startsWith('done = true')
          ? { items: [run], total_pages: 1 }
          : f === 'done = false'
            ? { items: open, total_pages: 1 }
            : { id: 7, max_permission: 2 }),
    );
  };
  return app;
};
const finishedRun = (subtask, more = {}) => ({
  id: 1,
  project_id: 7,
  title: 'Closing up',
  done: true,
  done_at: new Date().toISOString(),
  description: '',
  related_tasks: { copiedfrom: [{ id: 99 }], subtask },
  ...more,
});

test("a finished checklist's ring counts its steps as Vikunja has them, also a step done on this phone and undone elsewhere", async () => {
  const step = {
      id: 2,
      project_id: 7,
      title: 'Mop',
      done: false,
      description: '',
      related_tasks: { parenttask: [{ id: 1 }] },
    },
    run = finishedRun([step]);
  const app = await loaded(run, [step]);
  app.row({ ...step, done: true }); // this phone last saw it done
  const [cl] = await app.readChecklists(t => app.row(t));
  assert.equal(app.ringOf(cl.finished[0]).done, 0);
});

test('a finished checklist counts all its comments, past the 50 that Vikunja sends with the task', async () => {
  const note = i => ({ id: i, comment: '<p>Note</p>' }),
    run = finishedRun([], { comments: Array.from({ length: 50 }, (_, i) => note(i)) });
  const app = await loaded(run, [], path =>
    path.endsWith('/tasks/1/comments')
      ? { items: Array.from({ length: 55 }, (_, i) => note(i)), total_pages: 1 }
      : null,
  );
  const [cl] = await app.readChecklists(t => t);
  assert.equal(cl.ended[1].comments, 55);
});

// A task list as Vikunja 2.7.1 answers it. With expand=comments it gives the oldest 50 comments of all the tasks it
// lists, not 50 for each. With expand=comment_count it gives each task's whole count.
const capped = (tasks, query) =>
  tasks.map(({ comments, ...t }) => {
    const oldest = new Set(
        tasks
          .flatMap(x => x.comments)
          .sort((a, b) => Date.parse(a.created) - Date.parse(b.created))
          .slice(0, 50),
      ),
      some = comments.filter(c => oldest.has(c)),
      asked = query.getAll('expand');
    return {
      ...t,
      ...(asked.includes('comments') && { comments: some.length ? some : null }),
      ...(asked.includes('comment_count') && { comment_count: comments.length }),
    };
  });

test("a finished checklist counts its steps' skips and comments when they have more than 50 comments between them", async () => {
  const start = Date.now() - 60e3,
    at = s => new Date(start + s * 1000).toISOString(),
    note = (id, s, comment = '<p>Note</p>') => ({ id, comment, author: { id: 1 }, created: at(s) }),
    step = (id, comments, more = {}) => ({
      id,
      project_id: 7,
      title: 'Step ' + id,
      done: true,
      done_at: at(0),
      description: '',
      related_tasks: { parenttask: [{ id: 1 }] },
      comments,
      ...more,
    });
  const done = [
    finishedRun([], { comments: [] }),
    step(
      2,
      Array.from({ length: 55 }, (_, i) => note(100 + i, 1)),
    ),
    step(3, [note(200, 2, '<p>Skipped: no milk</p>')], { reactions: { [SKIP_MARK]: [{ id: 1 }] } }),
    step(
      4,
      [1, 2, 3].map(i => note(300 + i, 3)),
    ),
  ];
  const app = await loaded(null, [], (path, query) => {
    if (query.get('filter')?.startsWith('done = true')) return { items: capped(done, query), total_pages: 1 };
    const id = +path.match(/\/tasks\/(\d+)\/comments$/)?.[1];
    return id ? { items: done.find(t => t.id === id).comments, total_pages: 1 } : null;
  });
  const [cl] = await app.readChecklists(t => t);
  assert.deepEqual(cl.ended[1], { skipped: 1, comments: 59 });
});

/* A Shutdown started at 9 PM with a close time of 4 AM, with a step done that evening and one ticked by mistake the
   next morning, and a checklist started this morning. Reading them at 9 AM closes the first, dated to the evening's
   step, and leaves it out of the open checklists. */
test('reading the open checklists closes one past its close time, dated to its last step done before the close', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 9, 9) });
  const at = (d, h) => new Date(2026, 11, d, h).toISOString(),
    run = (id, created, subtask = []) => ({
      id,
      project_id: 7,
      title: 'Shutdown · #' + id,
      done: false,
      created,
      description: '<p>pocket:run</p><p>pocket:close 04:00</p>',
      related_tasks: { copiedfrom: [{ id: 99 }], subtask },
    });
  const late = run(1, at(8, 21), [
    { id: 2, done: true, done_at: at(8, 22) },
    { id: 3, done: true, done_at: at(9, 8) },
  ]);
  const app = await loaded(null, [late, run(4, at(9, 7))], (path, query) =>
      query.get('filter')?.startsWith('done = true') ? { items: [], total_pages: 1 } : null,
    ),
    acts = [];
  app.act = async f => (acts.push(f), {});
  const [cl] = await app.readChecklists(x => x);
  assert.deepEqual(acts, [{ op: 'finish', task: 1, run: 1, closed: true, asOf: at(8, 22) }]);
  assert.deepEqual(
    cl.runs.map(x => x.id),
    [4],
  );
  app.perms = { 7: 0 };
  acts.length = 0;
  await app.readChecklists(x => x);
  assert.deepEqual(acts, [], 'a phone that can only read leaves it open');
});

test("a template's row scores its goal from its copies, and counts a checklist just finished on this phone", async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 26, 15) }); // a Thursday
  const at = day => new Date(2026, 10, day, 9).toISOString(),
    copy = (id, day, more = {}) => ({
      id,
      title: 'Closing up · #' + id,
      done: true,
      done_at: at(day),
      labels: null,
      ...more,
    });
  const tpl = {
      id: 99,
      project_id: 7,
      title: 'TEMPLATE: Closing up',
      done: true,
      description: '<p>pocket:goal mon-sun 1 since 2026-11-23</p>',
      labels: [{ id: 5, title: 'template' }],
      related_tasks: {
        copiedto: [
          copy(1, 23),
          copy(2, 24, { title: 'TEMPLATE: Closing up' }), // duplicated in Vikunja's web app
          copy(3, 25),
          copy(4, 26, { done: false, done_at: '0001-01-01T00:00:00Z' }),
        ],
      },
    },
    open = { id: 4, project_id: 7, title: 'Closing up · Nov 26 · #3', done: false, description: '' };
  open.related_tasks = { copiedfrom: [{ id: 99 }] };
  const app = await loaded(null, [open], (path, query) =>
    query.get('filter')?.startsWith('labels in')
      ? { items: [tpl], total_pages: 1 }
      : query.get('filter')?.startsWith('done = true')
        ? { items: [], total_pages: 1 }
        : null,
  );
  app.loadLabels = async () => [{ id: 5, title: 'template' }];
  const [cl] = await app.readChecklists(x => app.row(x));
  assert.deepEqual(cl.templates[0].goal, { days: [0, 1, 2, 3, 4, 5, 6], count: 1, since: '2026-11-23' });
  assert.deepEqual(cl.times, { 1: { from: 99, at: at(23) }, 3: { from: 99, at: at(25) } });
  const row = () => app.tplGoal(cl.templates[0], cl);
  assert.equal(row().line, '1 a day · none on Tue');
  assert.deepEqual([row().ring.done, row().ring.total, row().ring.open], [2, 4, 2]);
  // The checklist in progress is finished on this phone, before Vikunja's list of copies has it.
  Object.assign(cl.runs[0], { done: true, done_at: new Date().toISOString() });
  assert.deepEqual([row().ring.done, row().ring.total, row().ring.open], [3, 4, 1]);
  assert.equal(app.hasGoals(cl), true);
  assert.equal(app.tplGoal({ id: 98, title: 'Opening up' }, cl), null, 'a template with no goal keeps its row');
});

test("a template's step being edited isn't saved when the user's access arrives and doesn't let them change the template", async () => {
  const { component } = await import('./fake.mjs'),
    { default: runs } = await import('../../src/js/app/runs.js'),
    { default: checklists } = await import('../../src/js/app/checklists.js');
  const app = component(runs, checklists),
    step = { id: 2, title: 'Mop', done: true, project_id: 7 },
    saves = [];
  const tpl = {
    id: 1,
    title: 'TEMPLATE: Closing up',
    done: true,
    project_id: 7,
    created_by: { id: 1 },
    labels: [{ title: 'template' }],
    related_tasks: { subtask: [step] },
  };
  Object.assign(app, {
    user: { id: 2 },
    perms: {},
    subtasks: [step],
    checklistIds: new Set([7]),
    tasks: { 1: tpl },
    sheet: { id: 1, kind: 'task', stepEdit: null },
    actAll: async list => {
      saves.push(...list.map(f => f.task));
    },
  });
  app.sheet.stepEdit = { id: 2, text: 'Mop the floor', ignore: {} };
  app.perms[7] = 1; // write, and someone else made the template
  await app.saveStepEdit(0);
  assert.deepEqual([saves, app.sheet.stepEdit, step.title], [[], null, 'Mop']);
  assert.equal(app.toast.msg, 'Not changed. Only the person who made this template or a project admin can change it.');
});

test('a checklist is offered the earlier day most of its steps were done, when only its last step or two came later', () => {
  // Monday, Nov 23 2026, noon, local time. `at(d, h)` is d days before at hour h.
  const now = new Date(2026, 10, 23, 12).getTime(),
    at = (d, h, m = 0) => new Date(2026, 10, 23 - d, h, m).toISOString(),
    done = (d, h, m) => ({ done: true, doneAt: at(d, h, m) }),
    open = { done: false, doneAt: null },
    day = steps => finishDay(steps, now)?.toISOString() ?? null;
  assert.equal(day([done(1, 9), done(1, 10), done(0, 8)]), at(1, 10), '2 of 3 on Sunday, the last on Monday');
  assert.equal(day([done(1, 9), done(1, 10), open]), at(1, 10), '2 of 3 on Sunday, the last still open');
  assert.equal(day([done(1, 9), done(1, 9, 30), done(1, 10)]), at(1, 10), 'all on Sunday, Finish on Monday');
  assert.equal(day([done(0, 9), done(0, 10), done(0, 11)]), null, 'all today: nothing earlier to offer');
  const ten = (sunday, monday) => [
    ...Array.from({ length: sunday }, (_, i) => done(1, 8, i)),
    ...Array.from({ length: monday }, (_, i) => done(0, 8, i)),
    ...Array.from({ length: 10 - sunday - monday }, () => open),
  ];
  assert.equal(day(ten(9, 1)), at(1, 8, 8), '9 of 10 on Sunday, 1 on Monday');
  assert.equal(day(ten(8, 2)), null, '8 of 10 on Sunday, 2 on Monday: more than one step came later');
  assert.equal(day(ten(6, 4)), null, '6 of 10 on Sunday, 4 on Monday');
  assert.equal(day(ten(8, 1)), null, '8 of 10 on Sunday, 1 on Monday, 1 still open');
  const twenty = [...Array.from({ length: 18 }, (_, i) => done(1, 8, i)), done(0, 9), open];
  assert.equal(day(twenty), at(1, 8, 17), '18 of 20 on Sunday: 2 may come later');
  assert.equal(
    day([done(2, 9), done(2, 10), done(1, 9), done(1, 10), done(0, 9)]),
    at(1, 10),
    'a tie between Saturday and Sunday goes to Sunday. Saturday is before it, so only Monday came later',
  );
  assert.equal(
    day([done(2, 9), done(1, 9), done(1, 10), done(1, 11)]),
    at(1, 11),
    'a step on an earlier day counts for neither',
  );
  assert.equal(
    day([{ done: true, skipped: true, doneAt: at(1, 9) }, done(1, 10), open]),
    at(1, 10),
    'a skipped step counts as done',
  );
  assert.equal(day([]), null, 'no steps');
});
