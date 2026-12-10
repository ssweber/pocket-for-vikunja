// Projects and labels, the screens and their lists, search, moving overdue tasks, and New project.
import { collapseRows, colorOf, PRIOS, raw, store, TZ } from '../util.js';
import { askMeta, asksMeta, stepAsks } from '../asks.js';
import { allPages, api, ApiError, errText, NetError, partOf, why } from '../api.js';
import { addDays, dueInfo, fmtTime, isSet, repeats, shortDue, startOfDay } from '../dates.js';
import {
  CHECKLIST_MARK,
  closeAt,
  comesRound,
  DONE_MARK,
  hasNotes,
  isClosedDesc,
  isTemplateLabel,
  runRules,
  templateName,
} from '../checklists.js';
import { currentRoute } from '../routing.js';
import { labelsMatching, projectName } from '../quickadd.js';
import {
  batchMs,
  DONE_PART,
  doneParentIds,
  drawnOf,
  FIRST_ROWS,
  FOUND_PART,
  keptGroups,
  nextBatch,
  opened,
  OWN_META,
  parentIds,
  projectGroups,
  saved,
  searchedLabel,
  soonestFirst,
  TODAY_DAYS,
  todayGroups,
  todayKey,
  viewKey,
} from '../lists.js';
import { cardGroup, countdown, openSubs } from '../cards.js';
import {
  AUTO_CLOSED,
  closesText,
  couldnt,
  createdProject,
  dueRowSaid,
  headText,
  moreDone,
  offlineFor,
  projectNotSaved,
  SAID,
} from '../messages.js';
import { listViewOf } from '../order.js';
import { waitingPositions } from '../ops/index.js';
import { haptic } from '../haptics.js';
import { tickFeel } from '../progress.js';
import { shared } from './core.js';
import { droppedSince, putting, started } from './tasks.js';
import { TASK_COUNT, TASK_COUNT_REACTIONS } from '../tasks.js';

export let renderSeq = 0;
// Stop every screen load still on its way from showing or saving what it brings, as a user signs out.
export const dropLoads = () => renderSeq++;
let behindTimer,
  preloadTimer,
  shrinkTimer,
  preloading = false,
  drawSeq = 0,
  nearEnd = null,
  searched = '',
  // The open subtasks on Today's cards when the screen last loaded or regrouped (cardKids), so one that leaves its card
  // gets a row (regroupPlan). `at` is the screen they were on.
  kids = { at: '', ids: new Set() };
const NO_LABELS = Object.freeze([]); // one object for every row without labels, so the row has nothing to redraw
const PRELOAD_AGE = 60e3; // skip background reloads for copies newer than this
// The projects whose Done section is open, remembered on this phone: project id -> true, and `today` for Done today.
const doneOpen = {
  all() {
    try {
      return JSON.parse(store.get('done.open')) || {};
    } catch {
      return {};
    }
  },
  set(id, open) {
    const a = this.all();
    if (open) a[id] = true;
    else delete a[id];
    store.set('done.open', JSON.stringify(a));
  },
};
/* Compute a paged Done count from Vikunja's total, minus excluded templates and steps. Use was when Vikunja
   omitted the total. */
const counted = (part, skip, was) => (part.total == null ? was : Math.max(0, part.total - skip));

// Done tasks from `from`, and before `to` if given, newest first, with the reactions doneByMe reads.
const doneQuery = (from, to) =>
  new URLSearchParams([
    ['filter', `done = true && done_at >= '${from.toISOString()}'` + (to ? ` && done_at < '${to.toISOString()}'` : '')],
    ['filter_timezone', TZ],
    ['sort_by', 'done_at'],
    ['order_by', 'desc'],
    ['expand', 'reactions'],
    ['expand', 'comment_count'],
  ]);

export default {
  /* Read the projects, and the user's access to each in the same request (expand=permissions). Pocket reads them as
     it opens and as it catches up, so access changed in the web app reaches Pocket within a minute. */
  async loadProjects() {
    const list = await allPages('/projects?is_archived=false&expand=permissions');
    this.setProjects(
      list
        .filter(p => p.id > 0 && !p.is_archived)
        .sort((a, b) => (a.position || 0) - (b.position || 0) || a.title.localeCompare(b.title)),
    );
    for (const p of this.projects) if (typeof p.max_permission === 'number') this.perms[p.id] = p.max_permission;
    saved.set('projects', this.projects);
    saved.set('perms', this.perms);
  },
  // Index checklist projects once per project change. Parsing each description as HTML on every row would slow
  // long lists.
  setProjects(list) {
    this.projects = list;
    this.projById = new Map(list.map(p => [p.id, p]));
    this.checklistProjects = list.filter(p => this.isChecklistProject(p));
    this.checklistIds = new Set(this.checklistProjects.map(p => p.id));
  },
  async loadLabels(force) {
    if (this.labelsLoaded && !force) return this.labels;
    this.labels = await allPages('/labels');
    this.labelsLoaded = true;
    return this.labels;
  },
  get tree() {
    const kids = new Map();
    for (const p of this.projects) {
      const k = p.parent_project_id && this.projById.has(p.parent_project_id) ? p.parent_project_id : 0;
      if (!kids.has(k)) kids.set(k, []);
      kids.get(k).push(p);
    }
    const out = [];
    (function walk(pid, depth) {
      for (const p of kids.get(pid) || []) {
        out.push({ p, depth });
        walk(p.id, depth + 1);
      }
    })(0, 0);
    return out;
  },
  get favorites() {
    return this.projects.filter(p => p.is_favorite);
  },
  defaultProjectId() {
    if (this.route.name === 'project' && this.projById.has(this.route.id)) return this.route.id;
    // While Today is narrowed to a project, a new task goes there, so it shows.
    const o = this.route.name === 'today' && this.only;
    if (o?.kind === 'project' && this.projById.has(o.id)) return o.id;
    const d = this.user?.settings?.default_project_id;
    if (d && this.projById.has(d)) return d;
    return this.projects[0]?.id;
  },

  /* ---------- views ---------- */
  /* Give each screen a history entry and remember its predecessor. Replace an open sheet's entry so Back does not
     reopen that sheet. */
  go(hash) {
    if (hash === location.hash && !history.state?.sheet) {
      this.navigated();
      return;
    }
    const from = location.hash || '#/today';
    if (history.state?.sheet) history.replaceState({ from }, '', hash);
    else history.pushState({ from }, '', hash);
    shared.onClosedSheet = false;
    this.navigated();
  },
  navigated() {
    this.headerTucked = false;
    this.light(null);
    this.runBoxAt = null;
    this.resetCards();
    this.foldLines();
    if (!this.signedIn) return;
    this.closeSheet(true);
    this.render();
  },
  // Use history.back when it leads to the requested screen. Otherwise open that screen with go().
  back(to) {
    if (history.state?.from !== to || history.state?.sheet === true) {
      this.go(to);
      return;
    }
    const closed = history.state?.sheet === 'closed'; // also go back past the closed sheet's history entry
    shared.onClosedSheet = false;
    history.go(closed ? -2 : -1);
  },
  // The heading of each screen. Project and checklist screens also show the parent project above the title.
  get head() {
    const r = this.route;
    if (r.name === 'projects') return { kicker: '', title: 'Projects' };
    if (r.name === 'search') return { kicker: '', title: 'Search' };
    if (r.name === 'checklists') return { kicker: '', title: 'Checklists' };
    if (r.name === 'run') {
      const run = this.runTask;
      return { kicker: this.projById.get(run?.project_id)?.title || '', title: run?.title || 'Checklist' };
    }
    if (r.name === 'project') {
      const p = this.view.project;
      if (!p) return { kicker: '', title: 'Project' };
      return { kicker: this.projById.get(p.parent_project_id)?.title || '', title: p.title };
    }
    return { kicker: '', title: 'Today' };
  },
  // Shown on the Today heading, so "Friday" on a task can be read against today.
  get todayDate() {
    return new Date(this.groupedAt || Date.now()).toLocaleDateString([], {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
  },
  get emptyText() {
    const hides = Object.keys(this.todayFilter).length ? ' Tap a chip above to show what it hides.' : '';
    if (this.route.name === 'today' && this.only)
      return {
        title:
          this.only.kind === 'project'
            ? `Nothing from ${this.only.title} is due this week.`
            : `Nothing due this week has *${this.only.title}.`,
        body: 'Search finds the tasks due later or with no date.' + hides,
      };
    if (this.route.name === 'today')
      return {
        title: 'Nothing due this week.',
        body: `Today is ${this.todayDate}. Add a task below — try “Call the plumber tomorrow !3”.` + hides,
      };
    const name = this.route.name === 'search' && searchedLabel(this.searchQ.trim());
    if (typeof name === 'string') {
      const known = this.labels.find(l => l.title.toLowerCase() === name.toLowerCase());
      if (known) return { title: `No open task has *${known.title}.`, body: 'Search by label shows open tasks only.' };
      return !name || !this.labelsLoaded || this.searchLabels.length
        ? { title: 'Search by label.', body: 'Tap a label, or type its name after the *.' }
        : { title: `No label is called “${name}”.`, body: 'Leave out the * to search titles and notes.' };
    }
    if (this.route.name === 'search')
      return this.searchQ.trim()
        ? {
            title: `No tasks match “${this.searchQ.trim()}”.`,
            body: 'Searching looks at titles and notes, in open and done tasks.',
          }
        : {
            title: 'Search your tasks.',
            body: 'Finds open and done tasks in all your projects by words in their title or notes, or by number, like #12.',
          };
    if (!this.view.project) return { title: 'Project not found.', body: 'It may be archived or you lost access.' };
    return { title: 'All clear.', body: 'New tasks you add now land in this project.' };
  },
  // A row's title: a template's without its "TEMPLATE: ".
  rowTitle(t) {
    return this.role(t) === 'template' ? templateName(t.title) : t.title;
  },
  // Whether a row shows the notes icon after its title. The sheet's own row and a checklist's top row have their notes
  // below them. A checklist's step shows its notes on its card, and a template's step shows their first line.
  rowNotes(t, g) {
    return !g.own && !g.top && !g.run && !g.step && hasNotes(t.description);
  },
  // Send a row's tick to the action for its place: a checklist step, the sheet's own task, a sheet subtask or a list
  // row. Tapping the tick of a marked row undoes the mark instead. The phone vibrates once. A step that can't be ticked
  // yet says when it can instead (lockedTap).
  tickRow(t, g, row) {
    if (!t.done && this.lockedTap(t, !!g.run)) return;
    if (g.run) return this.tickStep(t, t.done ? 'undone' : 'done');
    haptic(tickFeel(t.done));
    if (g.own) return this.sheetDone();
    if (g.card) this.pinCard(g.card); // the next step joins the card after this one leaves (app/cards.js)
    if (this.unmark(t.id)) return;
    if (g.sheet) return this.toggleSubtask(t);
    this.toggleDone(t, row);
  },
  /* Open the item a row stands for. A checklist step's title selects its card, the sheet's own title edits in place,
     and a sheet subtask opens its task. A list row opens a task, a checklist, or the Start sheet of an open template.
     A pending row has no saved task to open. */
  tapRow(t, g, e) {
    if (g.run) return this.showStep(t.i, true);
    if (g.step) return this.sheet.kind === 'newtpl' || this.canEdit ? this.editStep(t) : null;
    // The project's pill on a Today row is inside the row's button, so its tap arrives here (rowMeta).
    if (e?.target.closest?.('.proj')) return this.narrowToProject(t);
    if (t.pending) return;
    if (g.own) return this.editTitle();
    return g.sheet || g.top ? this.openTask(t.id) : this.openRow(t);
  },
  /* Send a ring tap to the checklist screen's own handler, or to ringTap with its row and sheet. That lets the
     confirmation and Undo appear where the tap happened. */
  tapRing(t, r, el) {
    if (r.tap) return r.tap();
    const sheet = !!el.closest('#sheet');
    return this.ringTap(t, sheet ? null : el.closest('.day-card, .row'), sheet);
  },
  /* Build compact metadata for a one-line row. Show priority, a short due date or countdown, and the project dot
     only when the card heading does not already show it. Leave labels and counts off Today, and put the fuller
     metadata in said for screen readers. Compute this once per row. */
  rowWhen(t, g) {
    const meta = this.rowMeta(t, g),
      left = meta.find(m => m.key === 'due')?.countdown,
      p = this.projById.get(t.project_id);
    const due = left
      ? { text: left.text, cls: left.late ? 'overdue' : 'today' }
      : shortDue(t.due_date, new Date(this.rowNow()), { underToday: g?.key === 'today' });
    const said = meta
      .filter(m => !m.extra)
      .map(m => (m.key === 'due' ? m.label || dueRowSaid(m.cls.includes('overdue'), m.text) : m.label || m.text))
      .filter(Boolean);
    return {
      prio: t.priority || 0,
      due,
      color: p && g?.card?.project !== t.project_id ? colorOf(p.hex_color) : null,
      said: said.join(', '),
    };
  },
  // On Today a row's project `p` is a pill in its colour, and a tap on it narrows Today to the project (tapRow).
  projPill(p) {
    return this.route.name === 'today' ? { cls: 'lab-pill proj', lc: colorOf(p.hex_color) } : {};
  },
  // The labels on a row's own line under the title, without `template`. A checklist's steps show none.
  rowLabels(t) {
    return t.labels?.length && this.stepRun(t) == null ? t.labels.filter(l => !isTemplateLabel(l)) : NO_LABELS;
  },
  // Tapping a label on Today narrows Today to it. Elsewhere it searches for the label.
  tapLabel(l) {
    if (this.route.name === 'today') this.narrowToday(l);
    else this.searchLabel(l.title);
  },
  labelSaid(l) {
    return (this.route.name === 'today' ? 'Show only ' : 'Search for ') + l.title;
  },
  /* Show only the tasks in project or label `o` (`kind`) on Today, or every task with null. One at a time. Its chip
     opens with the settings (wideOnly). Leaving Today shows every task again (render). The page goes to its top, where
     the chip is. */
  narrowToday(o, kind = 'label') {
    this.only = o && { kind, id: o.id, title: o.title, hex_color: o.hex_color };
    this.wideOnly(!!o);
    if (o && scrollY) scrollTo(0, 0);
  },
  // Narrow Today to task `t`'s project, from the pill on its row or its ⋯ menu.
  narrowToProject(t) {
    const p = this.projById.get(t.project_id);
    if (p) this.narrowToday(p, 'project');
  },
  /* Open or shrink the chip of what Today is narrowed to. Open, it shows the settings. It shrinks 3 seconds after the
     last touch (holdOnly), so the other chips show again. Both sizes are one line, so no row moves. */
  wideOnly(open) {
    clearTimeout(shrinkTimer);
    this.onlyWide = open;
    if (open) shrinkTimer = setTimeout(() => (this.onlyWide = false), 3000);
  },
  // A finger on the page (`down`) keeps the open chip open until it lifts, so a setting can't shrink away under it.
  holdOnly(down) {
    if (!this.onlyWide) return;
    if (down) clearTimeout(shrinkTimer);
    else this.wideOnly(true);
  },
  // What Today shows from project or label `o`: 'all', 'yours' or 'none' (todayShows).
  todaySet(o) {
    return this.todayFilter[todayKey(o)]?.set || 'all';
  },
  // Set what Today shows from project or label `o` (todaySet). The choice is kept on this phone.
  setToday(o, set) {
    const f = { ...this.todayFilter },
      key = todayKey(o);
    delete f[key];
    if (set !== 'all') f[key] = { kind: o.kind, id: o.id, title: o.title, hex_color: o.hex_color, set };
    this.todayFilter = f;
    store.set('today.filter', JSON.stringify(f));
    this.setBadge(this.view.groups.find(g => g.key === 'overdue')?.tasks || []);
  },
  // A setting tapped on the open chip applies at once, and Today shows every project and label again.
  pickToday(set) {
    this.setToday(this.only, set);
    this.narrowToday(null);
  },
  /* The chips at the top of Today after the narrowed one: each project and label set to Yours or None, in the order
     they were set, as todayFilter has them with their `key`. A chip stays while nothing of its project or label is on
     Today, so it can always be set back to All. It shows the current name and colour, when Pocket has them. */
  get todayChips() {
    if (this.route.name !== 'today') return [];
    const at = this.only && todayKey(this.only);
    return Object.entries(this.todayFilter)
      .filter(([key]) => key !== at)
      .map(([key, c]) => {
        const now = (c.kind === 'project' ? this.projById.get(c.id) : this.labels.find(l => l.id === c.id)) || c;
        return { ...c, key, title: now.title, hex_color: now.hex_color };
      });
  },
  // A project or label's name on a chip: a label's with *, as search writes it.
  onlyName(o) {
    return (o.kind === 'label' ? '*' : '') + o.title;
  },
  // Open search for the tasks with label `title`, without the keyboard, which would cover them.
  searchLabel(title) {
    if (this.route.name !== 'search') this.searchFrom = location.hash || '#/today';
    this.searchQ = '*' + title;
    this.go('#/search');
  },
  // Use Today's grouping minute for due text so its rows redraw only once a minute.
  rowNow() {
    return (this.route.name === 'today' && this.groupedAt) || Date.now();
  },
  // The time a step's countdown and padlock read. On Today it moves each second while a step is within a minute of its
  // time (tickSteps), so only step rows redraw then.
  stepNow() {
    return this.route.name === 'today' ? Math.max(this.rowNow(), this.stepClock) : this.rowNow();
  },
  /* Build metadata for each row context. Sheet subtasks show due dates, while the sheet's own row omits details
     already shown elsewhere in the sheet. A checklist's top row uses its assignee slot. Checklist steps show how
     they were added, their comments and their timing. One-line rows omit extra labels and counts. */
  // A step's files, with those still uploading. Read by the step's id, so an upload redraws only its own row.
  stepFiles(t) {
    return (t.attachments?.length || 0) + (this.waiting.files[t.id] || 0);
  },
  rowMeta(t, g) {
    if (g?.top) return [];
    // A template step's row shows when it is due in a checklist, or what is wrong with it, and the first line of its notes.
    if (g?.step) {
      const s = this.stepShown(t),
        note = this.stepNote(t),
        { asks, bad } = stepAsks(t.description);
      // With "Enforce step times" on, an hourglass beside a step's time says the step can't be ticked before it.
      return [
        (s.problem || s.text) && {
          key: 'when',
          cls: 'num' + (s.problem ? ' due overdue' : ''),
          text: s.problem || s.text,
          ...(!s.problem && s.timed && this.templateRules.wait && { icon: 'hourglass' }),
        },
        asks.length && asksMeta(asks),
        bad.length && { key: 'bad', cls: 'due overdue', text: `“${bad[0].line}”: ${bad[0].why}` },
        note && { key: 'note', cls: 'step-note', text: note },
      ].filter(Boolean);
    }
    if (g?.own) return this.rowMeta(t, { depth: {} }).filter(m => OWN_META.includes(m.key));
    if (g?.run) {
      const files = this.stepFiles(t);
      return [
        t.added && { key: 'added', cls: 'added', text: t.added },
        // The latest comment's first line, cut to fit, so a skip's reason or a problem reads without opening the step
        t.said && {
          key: 'said',
          cls: 'step-said',
          icon: 'comment',
          text: t.said.text ? t.said.who + ': ' + t.said.text : t.said.who + ' commented',
          label: 'Latest comment, by ' + t.said.who + (t.said.text ? ': ' + t.said.text : ''),
        },
        files && {
          key: 'att',
          cls: 'note-mark num strong',
          icon: 'clip',
          text: String(files),
          label: files === 1 ? 'A file attached' : files + ' files attached',
        },
        t.dueText && !t.done && { key: 'due', cls: 'due num' + (t.late ? ' overdue' : ''), text: t.dueText },
        ...askMeta(t),
      ].filter(Boolean);
    }
    // A finished checklist under Checklists: whether Pocket closed it, when it finished (the time alone if today), how
    // many steps were skipped and how many comments it has
    if (g?.ended) {
      const e = g.ended[t.id] || {},
        d = new Date(t.done_at),
        at =
          +startOfDay(d) === +startOfDay()
            ? fmtTime(d)
            : d.toLocaleString([], {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              });
      return [
        isClosedDesc(t.description) && { key: 'closed', text: AUTO_CLOSED },
        { key: 'at', cls: 'num', text: at, label: 'Finished ' + at },
        e.skipped && { key: 'skip', cls: 'num', text: e.skipped + ' skipped' },
        e.comments && {
          key: 'com',
          cls: 'note-mark num strong',
          icon: 'comment',
          text: String(e.comments),
          label: e.comments === 1 ? 'A comment' : e.comments + ' comments',
        },
      ].filter(Boolean);
    }
    const out = [],
      due = dueInfo(t.due_date),
      card = g?.card;
    // A done task stays on the open list while it has open subtasks. Show a message that says why.
    if (!g?.sheet && t.done && g?.heads?.includes(t.id))
      out.push({ key: 'head', text: headText(g.tasks.filter(x => !x.done && parentIds(x).includes(t.id)).length) });
    // A checklist step that is not done and is due within a day shows a countdown. On Today, stepNow redraws it each
    // second in its last minute, so it counts that minute to the second.
    const left =
      due &&
      !t.done &&
      this.stepRun(t) &&
      countdown(+new Date(t.due_date), this.stepNow(), this.route.name === 'today');
    if (left)
      out.push({
        key: 'due',
        cls: 'due num ' + (left.late ? 'overdue' : 'today'),
        text: left.text,
        label: left.late ? 'Late: ' + left.text : 'Due ' + left.text,
        countdown: left,
      });
    else if (due && g?.key === 'today' && due.diff === 0) {
      // Under the Today heading the time alone, since the heading gives the day. A task with no time shows none.
      const at = due.label.replace(/^Today ?/, '');
      if (at)
        out.push({
          key: 'due',
          cls: 'due num ' + due.cls,
          text: at,
          label: dueRowSaid(due.cls === 'overdue', due.label),
        });
    } else if (due) out.push({ key: 'due', cls: 'due num ' + due.cls, text: due.label });
    if (g?.sheet) return out;
    // An open checklist with a close time says when Pocket will close it (closeAt).
    const close = !t.done && this.isRunTask(t) && isSet(t.created) && runRules(t.description).close;
    if (close) out.push({ key: 'close', cls: 'num', text: closesText(closeAt(t.created, close)) });
    if (t.priority)
      out.push({ key: 'prio', prio: t.priority, text: '', label: 'Priority: ' + PRIOS[t.priority].label });
    /* Show a repeating template's Start action and project instead of labels and counts, so matching names in
       different projects are clear. The slot shows who its checklists are for. */
    if (comesRound(t) && this.checklistIds.has(t.project_id)) {
      out.push({
        key: 'tpl',
        text: !this.canWrite(t.project_id)
          ? 'Checklist'
          : this.tickOf(t)
            ? 'Checklist. Tap to start.'
            : 'Checklist, not due yet',
      });
      const tp = this.projById.get(t.project_id);
      if (tp && this.route.name !== 'project')
        out.push({ key: 'p', color: colorOf(tp.hex_color), text: tp.title, ...this.projPill(tp) });
      return out;
    }
    // Avoid repeating the project of a card, or of a group in search by label, except on a row in another project.
    const p =
      (!card || card.project !== t.project_id) &&
      g?.project !== t.project_id &&
      (this.route.name === 'today' || this.route.name === 'search') &&
      this.projById.get(t.project_id);
    // Name the checklist on Today and search step rows, so steps with the same name can be told apart. Project lists
    // already show the checklist above its steps.
    const run =
      !card &&
      (this.route.name === 'today' || this.route.name === 'search') &&
      this.stepRun(t) &&
      t.related_tasks.parenttask[0];
    if (run) out.push({ key: 'run', icon: 'checklist', text: run.title, label: 'Step of ' + run.title });
    else if (p) out.push({ key: 'p', color: colorOf(p.hex_color), text: p.title, ...this.projPill(p) });
    // Name an absent parent so an isolated subtask can be identified.
    const up = !card && !run && p && !g?.depth?.[t.id] && t.related_tasks?.parenttask?.[0];
    if (up) out.push({ key: 'up', text: '↳ ' + up.title, label: 'Subtask of ' + up.title });
    if (repeats(t)) out.push({ key: 'rep', text: '↻', label: 'Repeats' });
    // Show the count of done subtasks. A task with a ring (a checklist or an open parent) shows it in the ring (rowRing).
    const subs = t.related_tasks?.subtask || [];
    if (subs.length && !this.isRunTask(t) && !this.rowRing(t, g || {}))
      out.push({
        key: 'sub',
        icon: 'subtasks',
        cls: 'num',
        text: subs.filter(s => this.subRow(s).done).length + '/' + subs.length,
        label: 'Subtasks done',
        extra: true,
      });
    if (t.comment_count)
      out.push({
        key: 'com',
        icon: 'comment',
        cls: 'num',
        text: String(t.comment_count),
        label: 'Comments',
        extra: true,
      });
    // Include pending uploads in file counts immediately. Describe waiting files as work still to send instead of
    // a single total.
    const att = t.attachments?.length || 0,
      waiting = t.pending ? t.waiting : this.waiting.files[t.id] || 0;
    if (att + waiting)
      out.push({
        key: 'att',
        icon: 'clip',
        cls: 'num',
        text: String(att + waiting),
        label: 'Attachments' + (waiting ? `, ${waiting} waiting to upload` : ''),
        extra: !waiting,
      });
    // Skip checklist steps. Their reminder is Pocket's own, for the countdown the step shows.
    if (!this.stepRun(t) && (t.reminders || []).some(r => new Date(r.reminder) > new Date()))
      out.push({ key: 'rem', icon: 'bell', text: '', label: 'A reminder is still to come' });
    return out;
  },

  // With kept, show only a cached screen before the signed-in account is known. Return whether a cached screen was
  // shown.
  async render({ kept = false } = {}) {
    let r = currentRoute();
    // An old link to a project's done tasks. Open the project's list with its Done section open.
    if (r.name === 'project' && r.showDone) {
      doneOpen.set(r.id, true);
      history.replaceState(history.state, '', '#/project/' + r.id);
      r = currentRoute();
    }
    if (r.name === 'add') {
      // deep link: #/add?text=Buy+milk+tomorrow
      if (kept) return false;
      history.replaceState(null, '', '#/today');
      await this.render();
      this.cap.text = r.text;
      this.$nextTick(() => this.$refs.capture.focus());
      return;
    }
    // Keep the same route object when refreshing a screen. Every row reads it, so replacing an unchanged route
    // would recompute the whole list after every send or refresh.
    if (JSON.stringify(raw(this.route)) !== JSON.stringify(r)) this.route = r;
    if (r.name !== 'today') this.only = null;
    if (r.name !== 'run') this.runFrom = location.hash || '#/today';
    if (r.name !== 'run' && r.name !== 'project') this.projectFrom = location.hash || '#/today';
    const seq = ++renderSeq;
    /* Open from the cached screen immediately and refresh its rows in place. Without a copy, show Loading. Report
       loads taking over a second under the header so the message does not cover the rows. */
    const fresh = this.view.route !== location.hash;
    if (fresh) {
      const s = r.name === 'projects' ? this.projects.length && {} : this.savedView(r);
      if (kept && !s) return false;
      this.drawFrom(0); // draw the first rows now and the rest in batches
      Object.assign(this.view, {
        loading: !s,
        groups: [],
        cards: {},
        project: null,
        savedAt: null,
        checklists: [],
        shownRun: null,
        listView: null,
      });
      this.view.route = location.hash; // the screen it shows, so its rows can move (regroup)
      if (s) this.showSaved(r, s);
      if (scrollY) scrollTo(0, 0); // a new screen starts at its top
      Object.assign(this.hint, { at: null, pick: true }); // show the hint, if not yet shown, on the first row (pickHint)
    }
    this.view.route = location.hash;
    this.view.error = '';
    this.view.bootFailed = false;
    if (kept) return fresh;
    this.view.updating = !this.view.loading;
    this.view.behind = false;
    clearTimeout(behindTimer);
    behindTimer = setTimeout(() => {
      if (seq === renderSeq && this.view.updating) this.view.behind = true;
    }, 1000);
    try {
      if (r.name === 'today') await this.loadToday(seq);
      else if (r.name === 'projects') {
        if (!this.projects.length) await this.loadProjects();
      } else if (r.name === 'project') await this.loadProject(seq, r);
      else if (r.name === 'search') await this.loadSearch(seq);
      else if (r.name === 'checklists') await this.loadChecklists(seq);
      else if (r.name === 'run') await this.loadRun(seq, r.id);
      if (seq === renderSeq) {
        this.view.loading = false;
        this.view.savedAt = null;
        this.schedulePreload();
      } // fresh from Vikunja
    } catch (e) {
      if (seq !== renderSeq || (e instanceof ApiError && e.status === 401)) return;
      if (e instanceof NetError) {
        // Keep visible rows after a failed load and show the offline banner. Move the rows that belong elsewhere now.
        if (!this.view.loading) {
          this.regroupSoon();
          return;
        }
        const s = this.keptScreen(viewKey(r));
        if (s && (r.name !== 'run' || s.shownRun)) {
          this.showSaved(r, s);
          return;
        }
      }
      if (r.name === 'run' && e.runGone) {
        this.runGone(r.id);
        return;
      }
      // The project was deleted elsewhere. Go back to the Projects list.
      if (r.name === 'project' && e instanceof ApiError && e.status === 404) {
        await this.loadProjects().catch(() => {});
        this.go('#/projects');
        this.notify(SAID.projectGone);
        return;
      }
      // Show a failed refresh as a message, unless it would replace a message still being read. The rows on screen stay.
      if (!this.view.loading) {
        if (!(this.toast.show && this.toast.until - Date.now() > 1500))
          this.notify(couldnt(r.name === 'search' ? 'search' : 'refresh', e.message));
        return;
      }
      Object.assign(this.view, { loading: false, error: errText(e) });
    } finally {
      if (seq === renderSeq) {
        clearTimeout(behindTimer);
        this.view.updating = this.view.behind = false;
      }
    }
  },
  /* ---------- drawing a long screen ---------- */
  /* Draw FIRST_ROWS immediately, then add batches after the first paint. Adjust batch size from measured rendering
     time. Keep aria-busy set until all rows are drawn. Draw the rest when scrolling near the end or starting a
     reorder, so a partial list cannot look complete or omit siblings needed for a move. */
  drawFrom(n) {
    this.drawTo = Math.min(this.drawTo, n + FIRST_ROWS);
    if (this.drawing) return;
    this.drawing = true;
    const seq = ++drawSeq;
    let rows = FIRST_ROWS,
      took = null,
      y = scrollY;
    // Only scrolling down counts. Jumping to the top of a new screen is not nearing the end.
    nearEnd = () => {
      const down = scrollY > y;
      y = scrollY;
      if (down && scrollY + 2 * innerHeight >= document.documentElement.scrollHeight) this.drawAll();
    };
    const step = () => {
      if (seq !== drawSeq) return;
      if (!this.view.loading) {
        // without a saved copy, the rows arrive with the load
        if (this.drawTo >= this.view.groups.reduce((k, g) => k + g.tasks.length, 0)) return this.drawAll();
        if (took !== null) rows = nextBatch(rows, took, batchMs(this.drawTo - n));
        this.drawTo += rows;
        // Measure the batch after Alpine renders it but before later queued work runs.
        const t0 = performance.now();
        took = null;
        queueMicrotask(() => {
          took = performance.now() - t0;
        });
      }
      requestAnimationFrame(step);
    };
    addEventListener('scroll', nearEnd, { passive: true });
    requestAnimationFrame(() => requestAnimationFrame(step)); // the second frame: after the first rows are painted
  },
  // Draw all remaining rows at once, and any rows added later.
  drawAll() {
    drawSeq++;
    this.drawTo = Infinity;
    this.drawing = false;
    removeEventListener('scroll', nearEnd);
    nearEnd = null;
  },
  /* Return the rows or cards drawn so far from an unwatched list. Otherwise x-for would read every drawn item
     through Alpine again for every batch. */
  // A folded group draws no rows. Done today has its tasks while folded, and hidden rows would still be on the page.
  drawn(g) {
    return g.fold && !g.open ? [] : drawnOf(raw(g.cards ? g.items : g.tasks), g.before, this.drawTo);
  },
  /* Today, a project, Checklists and a checklist open from the screen saved on the phone while they reload, including
     background loads. Each account has its own. */
  savedView(r) {
    if (
      !['today', 'project', 'checklists', 'run'].includes(r.name) ||
      !this.user ||
      saved.get('user')?.id !== this.user.id
    )
      return null;
    const s = this.keptScreen(viewKey(r));
    return s && (r.name !== 'project' || s.project?.id === r.id) && (r.name !== 'run' || s.shownRun?.id === r.id)
      ? s
      : null;
  },
  // Show a saved screen's ids as the store's rows. Keep the project's current Done toggle, and load Done tasks
  // separately because the saved screen keeps only their count.
  showSaved(r, s) {
    this.rowsOf(s.steps);
    if (s.shownRun) this.rowsOf([s.shownRun.id, ...s.shownRun.steps]);
    const open = r.name === 'project' && !!doneOpen.all()[r.id];
    for (const g of s.groups || []) this.rowsOf((g.left || []).map(l => l.id)); // rows a Cancel can put back (offList)
    const groups = keptGroups(s.groups || []).map(g => ({
      ...g,
      loading: false,
      tasks: this.rowsOf(g.tasks),
      ...(g.key === 'done' && { open }),
      ...(g.key === 'donetoday' && { open: !!doneOpen.all().today }),
    }));
    const checklists = (s.checklists || []).map(cl => ({
      ...cl,
      runs: this.rowsOf(cl.runs),
      finished: this.rowsOf(cl.finished),
    }));
    const project = s.project && (this.projById.get(s.project.id) || s.project);
    Object.assign(this.view, {
      loading: false,
      groups,
      cards: s.cards || {},
      project: project || null,
      checklists,
      shownRun: s.shownRun ? this.savedRun(r, s.shownRun) : null,
      savedAt: s.at,
      listView: s.listView || null,
    });
    // Restore the tasks' positions in the project's List view, unless this session has newer ones from a move.
    for (const [id, pos] of Object.entries(s.positions || {})) if (!(id in this.positions)) this.positions[id] = pos;
    if (r.name === 'today') this.regroup();
  },
  /* ---------- the other tabs, loaded in the background ---------- */
  /* Refresh cached Today, the last project or first favourite, and Checklists in the background when the phone is
     idle. Load project access first when needed. Read without changing Vikunja or visible rows. Skip offline, slow
     or Save-Data connections, fresh copies and screens still drawing their rows. */
  schedulePreload() {
    clearTimeout(preloadTimer);
    const idle = window.requestIdleCallback || (f => setTimeout(f));
    preloadTimer = setTimeout(() => idle(() => this.preload(), { timeout: 5000 }), 2000);
  },
  async preload() {
    if (this.drawing) return this.schedulePreload();
    const c = navigator.connection;
    if (
      preloading ||
      this.offline ||
      !this.signedIn ||
      !this.user ||
      document.visibilityState !== 'visible' ||
      c?.saveData ||
      /2g/.test(c?.effectiveType || '')
    )
      return;
    preloading = true;
    try {
      await this.refreshPeople(); // who can see each project, for the claim slots (claimSlot)
      for (const k of this.preloads()) {
        const kept = saved.get(k.key);
        if (location.hash === k.hash || (kept && Date.now() - Date.parse(kept.at) < PRELOAD_AGE)) continue;
        if (this.offline || saved.get('user')?.id !== this.user?.id) break;
        try {
          const at = started(),
            s = await k.load();
          if (droppedSince(at)) break;
          this.keepScreen(k.key, { ...s, at: new Date().toISOString() });
        } catch {
          /* retried after the next screen loads */
        }
      }
    } finally {
      preloading = false;
    }
  },
  // Describe a background load as {hash, key, load}. Keep Vikunja's task objects separate from those on screen. The
  // reads put them in Vikunja's copies, which the screen is saved from.
  preloads() {
    const out = [{ hash: '#/today', key: 'today', load: async () => this.todayFrom(await this.readToday(), t => t) }];
    const p = this.projById.get(saved.get('projects.recent')?.[0]) || this.favorites[0];
    if (p)
      out.push({
        hash: '#/project/' + p.id,
        key: viewKey({ name: 'project', id: p.id }),
        load: async () => {
          const d = await this.readProject(p, false); // Done's count only (keptGroups)
          // A favourite loaded before any project was opened is kept as the one last opened.
          if (!saved.get('projects.recent')?.length) opened('project', p.id);
          return {
            groups: [
              { key: 'open', cls: '', title: 'Open', tasks: d.list, heads: d.heads },
              this.doneGroup(null, d.count, false, t => t),
            ],
            project: d.project,
            listView: d.listView,
            positions: d.positions,
          };
        },
      });
    if (this.checklistProjects.length)
      out.push({
        hash: '#/checklists',
        key: 'checklists',
        load: async () => ({ checklists: await this.readChecklists(t => t) }),
      });
    return out;
  },
  /* Collapse rows removed by a refresh and fade in new rows. Keep marked rows in place until their batch clears.
     Return whether this load is still current. */
  async settle(ids, seq) {
    if (this.view.loading) return seq === renderSeq;
    if (!(await this.lifted(seq))) return false;
    const now = new Set(ids),
      shown = [
        ...this.view.groups.flatMap(g => g.tasks),
        ...this.view.checklists.flatMap(cl => [...(cl.runs || []), ...(cl.finished || [])]),
      ].map(t => t.id);
    const gone = shown.filter(id => !now.has(id) && !this.lines[id] && !this.leaving[id]),
      was = new Set(shown),
      arrived = ids.filter(id => !was.has(id));
    // Find the elements in one pass over the page, not once per removed row. Closing a project's Done section can
    // remove 2,000 rows.
    const out = new Set(gone.map(String));
    if (gone.length)
      await collapseRows(
        [...document.querySelectorAll('#view :is(.row:not(.step-line), .day-card)[data-id]')].filter(el =>
          out.has(el.dataset.id),
        ),
      );
    if (seq !== renderSeq) return false;
    if (arrived.length) this.flash(arrived, 'arrived');
    return true;
  },
  // No row moves under a finger. A reload waits, as the batch does, until the user stops touching and scrolling. Returns
  // whether load `seq` is still current.
  async lifted(seq) {
    const touched = !this.view.loading && this.untouched();
    if (touched) await touched;
    return seq === renderSeq;
  },
  /* Keep marked and held rows through list refreshes until their batch clears. On Today, also keep their previous
     groups when repeating tasks have advanced to a new date in Vikunja. */
  keepMarked(groups) {
    const now = new Map(groups.flatMap(g => g.tasks.map(t => [t.id, g]))),
      today = this.route.name === 'today';
    for (const old of this.view.groups)
      old.tasks.forEach((t, i) => {
        const g = this.leaving[t.id] && groups.find(x => x.key === old.key),
          has = now.get(t.id);
        if (!g || has === g || (has && !today)) return;
        if (has)
          has.tasks.splice(
            has.tasks.findIndex(x => x.id === t.id),
            1,
          );
        g.tasks.splice(Math.min(i, g.tasks.length), 0, t);
        now.set(t.id, g);
      });
    return groups;
  },
  /* ---------- rows moving where they belong ---------- */
  /* The rows on the screen's lists that belong in another group now (belongsIn), each {t, from, to}: the row, the group
     it is in, and the group it belongs in, or null when it belongs on none. A row is judged as it will show once its
     mark is gone (`going`, the ids whose marks are being cleared). Any other marked row stays where it is, and so does
     a row being deleted, since Vikunja may refuse the delete. On Today, an open subtask that has left its card and
     has no parent now gets a row of its own (`from` null). */
  regroupPlan(going = new Set()) {
    const out = [],
      skip = t =>
        (!!this.leaving[t.id] && !going.has(t.id)) || this.leaving[t.id] === 'deleted' || this.beingDeleted(t.id),
      now = t => (going.has(t.id) && this.shownAs(t.id)) || t;
    if (this.route.name === 'checklists') {
      for (const cl of this.view.checklists || []) {
        const runs = { key: 'runs', tasks: cl.runs },
          finished = { key: 'finished', tasks: cl.finished };
        for (const t of cl.runs) if (!skip(t) && now(t).done) out.push({ t, from: runs, to: finished });
        for (const t of cl.finished) if (!skip(t) && !now(t).done) out.push({ t, from: finished, to: runs });
      }
      return out;
    }
    const groups = this.view.groups,
      listed = new Set();
    for (const g of groups)
      for (const t of g.tasks) {
        listed.add(t.id);
        const k = skip(t) ? g.key : this.belongsIn(now(t), g.key);
        if (k !== undefined && k !== g.key) out.push({ t, from: g, to: groups.find(x => x.key === k) || null });
      }
    // A row that left while an op waited goes back once it belongs in its group again, as after a Cancel (offList).
    // `from` is the list it left for, whose count goes down.
    for (const g of groups)
      for (const l of g.left || []) {
        const t = this.tasks[l.id];
        if (t && !listed.has(t.id) && !skip(t) && this.belongsIn(now(t), g.key) === g.key)
          out.push({ t, from: groups.find(x => x.key === l.to) || null, to: g });
      }
    if (this.route.name === 'today' && kids.at === this.view.route) {
      const on = this.cardKids();
      for (const id of kids.ids) {
        const t = this.tasks[id],
          loose = t && !on.has(id) && !listed.has(id) && !t.done && !skip(t) && !t.related_tasks?.parenttask?.length,
          g = loose && groups.find(x => x.key === this.belongsIn(t, 'card'));
        if (g) out.push({ t, from: null, to: g });
      }
    }
    return out;
  },
  // Whether task `t`'s row moves or leaves once the batch clears.
  moves(t) {
    return this.regroupPlan().some(p => p.t.id === t.id);
  },
  // The ids of the tasks on the screen's lists.
  listedIds() {
    return new Set(
      [
        ...this.view.groups.flatMap(g => g.tasks),
        ...(this.view.checklists || []).flatMap(cl => [...(cl.runs || []), ...(cl.finished || [])]),
      ].map(t => t.id),
    );
  },
  /* Move each row that belongs in another group now (regroupPlan) there, with the arrival flash, and save the screen as
     it now shows. Only the moved tasks are spliced, so every other group stays the same object (sameGroup, lists.js).
     Done goes newest first. On Today, the cards' dates and any new card are worked out first, because they place the
     cards. */
  regroup() {
    if (this.view.route !== location.hash) return;
    const r = this.route,
      today = r.name === 'today',
      cards = today && this.keepCards(),
      plan = this.regroupPlan(),
      off = this.offList(plan);
    for (const { t, from, to } of plan) {
      // A done task kept above its open subtasks was counted in Done as it was ticked (makeHead).
      const head = !!from?.heads?.includes(t.id),
        i = from ? from.tasks.indexOf(t) : -1;
      if (from) {
        if (i >= 0) from.tasks.splice(i, 1);
        if (head) from.heads = from.heads.filter(id => id !== t.id);
        if (typeof from.count === 'number') from.count = Math.max(0, from.count - 1);
      }
      if (!to) continue;
      if (typeof to.count === 'number' && !head) to.count++;
      if (to.loaded === false || to.tasks.includes(t)) continue;
      if (['done', 'donetoday', 'finished'].includes(to.key) || r.name === 'search') to.tasks.unshift(t);
      else to.tasks.push(t);
    }
    if (today) {
      kids = { at: this.view.route, ids: this.cardKids() };
      this.setBadge(this.view.groups.find(g => g.key === 'overdue')?.tasks || []);
    }
    if (!plan.length && !cards && !off) return;
    // A row that has just come due keeps that highlight (tickToday).
    const moved = plan.filter(p => p.to && !this.flashed?.due?.[p.t.id]).map(p => p.t.id);
    if (moved.length) this.flash(moved, 'arrived');
    const k = viewKey(r),
      s = saved.get(k);
    if (s)
      this.keepScreen(
        k,
        {
          ...s,
          ...(r.name === 'checklists'
            ? { checklists: this.view.checklists }
            : { groups: keptGroups(this.view.groups) }),
          ...(today && { cards: this.view.cards }),
        },
        false,
      );
    // A task back on a project's open list goes to its place in the List view, which a load reads.
    if (r.name === 'project' && plan.some(p => p.to?.key === 'open')) this.render();
  },
  /* Record in each group's `left` the rows that leave it, while an op waits on their task, for a list the screen
     hasn't loaded or for none. The screen is saved without those rows, so without the record a Cancel made offline
     would lose them until the next load. regroupPlan puts a recorded row back once it belongs in the group again. A
     record is kept while its row is off the screen's lists and an op still waits on its task. Returns whether any
     group's `left` changed. */
  offList(plan) {
    const listed = this.listedIds(),
      going = plan.filter(
        p => p.from?.tasks.includes(p.t) && (!p.to || p.to.loaded === false) && this.opsOf(p.t.id).length,
      ),
      back = new Set(plan.filter(p => !p.from?.tasks.includes(p.t)).map(p => p.t.id)),
      out = new Set(going.map(p => p.t.id));
    let changed = false;
    for (const g of this.view.groups) {
      const was = g.left || [],
        left = [
          ...was.filter(l => !back.has(l.id) && !out.has(l.id) && !listed.has(l.id) && this.opsOf(l.id).length),
          ...going.filter(p => p.from === g).map(p => ({ id: p.t.id, to: p.to?.key ?? null })),
        ];
      if (JSON.stringify(left) === JSON.stringify(was)) continue;
      changed = true;
      if (left.length) g.left = left;
      else delete g.left;
    }
    return changed;
  },
  // Keep each card's dates on Today as todayDates gives them, and make a card of a row that has open subtasks now.
  // Returns whether anything changed.
  keepCards() {
    const cards = this.view.cards;
    let changed = false;
    for (const g of this.view.groups)
      for (const t of g.tasks) {
        const d = this.todayDates(t);
        if (!d?.card) continue;
        const c = cards[t.id],
          when = d.when ?? null;
        if (c && (c.when ?? null) === when && (c.made || t.created) === d.made) continue;
        if (c) Object.assign(c, { when, made: d.made ?? null });
        else cards[t.id] = { when, made: d.made ?? null, focus: null };
        changed = true;
      }
    return changed;
  },
  // The ids of the open subtasks on Today's cards.
  cardKids() {
    const ids = new Set();
    for (const g of this.view.groups)
      for (const t of g.tasks)
        if (this.view.cards?.[t.id]) for (const s of this.cardSubs(t)) if (!s.done) ids.add(s.id);
    return ids;
  },
  async loadToday(seq) {
    const got = await this.readToday();
    // The rows are placed once the finger lifts, by the dates they show then, so a row thrown meanwhile stays put.
    if (seq !== renderSeq || !(await this.lifted(seq))) return;
    const { groups, cards, steps, positions } = this.todayFrom(got, t => this.row(t));
    if (
      !(await this.settle(
        groups.flatMap(g => g.tasks.map(t => t.id)),
        seq,
      ))
    )
      return;
    this.todayDay = +startOfDay();
    Object.assign(this.positions, positions);
    Object.assign(this.view, { cards, groups: this.keepMarked(groups) });
    kids = { at: this.view.route, ids: this.cardKids() };
    // The cards' dates were read before the wait. A card thrown meanwhile moves back to the date it was thrown to.
    this.regroup();
    this.keepScreen('today', { groups, cards, steps, positions, at: new Date().toISOString() });
  },
  /* Load Today's tasks and cards with their open subtasks before assigning date groups. */
  async readToday() {
    const end = addDays(startOfDay(), TODAY_DAYS);
    const t0 = startOfDay();
    const q = new URLSearchParams({
      filter: `done = false && due_date < '${end.toISOString()}'`,
      filter_timezone: TZ,
      sort_by: 'due_date',
      order_by: 'asc',
      expand: 'comment_count',
    });
    const qNew = new URLSearchParams({
      filter: `done = false && created >= '${t0.toISOString()}'`,
      filter_timezone: TZ,
      sort_by: 'created',
      order_by: 'desc',
      expand: 'comment_count',
    });
    // Also open steps you claimed in a checklist someone else started. These may have no due date yet.
    const qMine = new URLSearchParams({
      filter: `done = false && assignees in ${this.user?.username}`,
      filter_timezone: TZ,
      expand: 'comment_count',
    });
    const qDone = doneQuery(t0);
    const counted = putting(TASK_COUNT);
    const [all, allAdded, { index: runs, mine, open = [] }, claimed, doneAll] = await Promise.all([
      allPages('/tasks?' + q).then(counted),
      allPages('/tasks?' + qNew).then(counted),
      this.loadRunIndex(),
      this.checklistIds.size && this.user
        ? allPages('/tasks?' + qMine)
            .then(counted)
            .catch(() => [])
        : [],
      allPages('/tasks?' + qDone)
        .then(putting(TASK_COUNT_REACTIONS))
        .catch(() => []),
    ]);
    const { rows, cards } = this.todayReasons({ due: all, added: allAdded, mine, claimed }, runs);
    const read = cards.size
      ? await this.readCards(cards, [...all, ...allAdded, ...mine, ...claimed, ...open])
      : { parents: [], steps: [], positions: {} };
    return { rows, cards, done: this.withoutTemplates(doneAll, true).filter(t => this.doneByMe(t)), ...read };
  },
  /* The tasks Copy week lists: those Done today would have listed on each day of `week` (doneWeek). A tick or an
     untick not yet sent counts as made. So a task unticked in Pocket is left out, and when the week includes today,
     Done today's rows are added. */
  async readDoneWeek({ from, to }) {
    const read = this.withoutTemplates(await allPages('/tasks?' + doneQuery(from, to)), true).filter(
        t => this.doneByMe(t) && this.tasks[t.id]?.done !== false,
      ),
      ids = new Set(read.map(t => t.id)),
      today = to > Date.now() ? this.listBase.find(g => g.key === 'donetoday')?.tasks || [] : [];
    return [...read, ...today.filter(t => t.done && !ids.has(t.id))];
  },
  /* Whether Done today lists `t`, a task done today. Vikunja doesn't record who ticked a task, so Pocket puts the
     user's ✅ on what they tick (mark, ops/stages.js), as on a checklist's step. A task ticked in Vikunja's web app has
     none, so it counts only when it is assigned to the user, is in a project only they can see, or is a checklist they
     started. */
  doneByMe(t) {
    const me = this.user?.id,
      has = us => (us || []).some(u => u.id === me);
    return (
      has(t.reactions?.[DONE_MARK]) ||
      has(t.assignees) ||
      this.seenBy?.[t.project_id] === 0 ||
      (this.isRunTask(t) && t.created_by?.id === me)
    );
  },
  /* Group Today's tasks using own for either visible or background task objects. Place cards by what brought them
     onto Today, or use their original rows if the parent cannot be read. Return {groups, cards, steps, positions}. */
  todayFrom({ rows, cards, parents, steps, positions, done = [] }, own) {
    const groups = todayGroups(),
      at = Object.fromEntries(groups.map(g => [g.key, g])),
      dated = [],
      shown = {},
      seen = new Set();
    const put = (t, key) => {
      if (seen.has(t.id)) return;
      seen.add(t.id);
      if (key === 'dated') dated.push(own(t));
      else at[key].tasks.push(own(t));
    };
    const byId = new Map(parents.map(p => [p.id, p]));
    for (const [id, c] of cards) {
      const p = byId.get(id);
      if (p) {
        shown[id] = { when: c.when, made: c.made, focus: c.focus };
        put(p, cardGroup(c, this.isRunTask(p)));
      }
    }
    for (const { t, key } of rows) put(t, key);
    for (const [id, c] of cards)
      if (!byId.has(id))
        for (const t of c.from) put(t, isSet(t.due_date) ? 'dated' : this.stepRun(t) ? 'runs' : 'nodate');
    this.placeDated(groups, dated, shown);
    // A done task that is the card of its open subtasks is not also listed under Done today (belongsIn).
    Object.assign(at.donetoday, {
      tasks: done.filter(t => !shown[t.id] || this.isRunTask(t)).map(own),
      open: !!doneOpen.all().today,
    });
    return { groups, cards: shown, steps: steps.map(own), positions };
  },
  /* Load open project tasks in List view order with subtasks under each parent. Count Done separately and load its
     rows when opened. Without a readable List view, use creation order and disable reordering. */
  async loadProject(seq, r) {
    if (!this.projById.has(r.id)) await this.loadProjects();
    const p = this.projById.get(r.id),
      open = p && doneOpen.all()[p.id];
    this.view.project = p || null;
    if (!p) {
      this.view.groups = [];
      return;
    }
    // If the Done section is open, reload as many Done tasks as it shows now. A new visit has none yet, so it loads
    // the latest DONE_PART.
    const d = await this.readProject(
      p,
      open && Math.max(DONE_PART, this.view.groups.find(g => g.key === 'done')?.tasks.length || 0),
    );
    if (seq !== renderSeq) return;
    const groups = [
      { key: 'open', cls: '', title: 'Open', tasks: d.list.map(t => this.row(t)), heads: d.heads },
      this.doneGroup(d.finished, d.count, open),
    ];
    // Animate Done rows as an opened section when replacing a count-only cache, rather than fading them in as new
    // tasks.
    const shown = this.view.groups.find(g => g.key === 'done'),
      quiet = g => g.key === 'done' && shown && !shown.loaded;
    if (
      !(await this.settle(
        groups.flatMap(g => (quiet(g) ? [] : g.tasks.map(t => t.id))),
        seq,
      ))
    )
      return;
    Object.assign(this.positions, d.positions);
    Object.assign(this.positions, waitingPositions(this.pending)); // a move made while loading
    Object.assign(this.view, { project: d.project, listView: d.listView, groups: this.keepMarked(groups) });
    opened('project', p.id); // preloads now loads this project in the background
    this.saveProject();
    if (open && !d.finished) this.loadDoneSection(this.view.groups[1]);
  },
  /* Read project tasks, missing parent headings, positions and Done counts from Vikunja. Include up to withDone
     completed tasks when requested. */
  async readProject(p, withDone) {
    const q = { filter_timezone: TZ, expand: 'comment_count' },
      id = p.id;
    /* Use Vikunja's Done count outside checklist projects. Checklist projects need their tasks loaded first to
       exclude template and checklist steps. */
    const count = this.checklistIds.has(id)
      ? null
      : api(`/projects/${p.id}/tasks?` + new URLSearchParams({ filter: 'done = true', per_page: 1 })).then(
          d => d?.total ?? null,
          () => null,
        );
    const done = withDone ? this.doneTasks(p, 0, withDone).catch(() => null) : null;
    let lv = listViewOf(p),
      tasks = null;
    // Look up project views again once if the cached List view was removed or cannot be read.
    for (let tries = 0; lv && !tasks && tries < 2; tries++) {
      try {
        tasks = await allPages(`/projects/${p.id}/views/${lv.id}/tasks?expand=subtasks&` + new URLSearchParams(q)).then(
          putting(TASK_COUNT),
        );
      } catch (e) {
        if (!(e instanceof ApiError && [403, 404].includes(e.status))) throw e;
        await this.loadProjects();
        p = this.projById.get(id) || p;
        const again = listViewOf(p);
        lv = again && again.id !== lv.id ? again : null;
      }
    }
    if (!tasks) {
      lv = null;
      tasks = await allPages(`/projects/${p.id}/tasks?` + new URLSearchParams({ ...q, filter: 'done = false' })).then(
        putting(TASK_COUNT),
      );
    }
    /* Show a completed parent above its remaining open subtasks, reading missing parents in one request. Active
       checklists also show their steps as cards. Finished checklists belong in Done, and their unfinished steps
       stay off the open list. */
    const shown = this.onProjectList(tasks),
      headIds = doneParentIds(shown, p.id),
      given = new Map(tasks.map(t => [t.id, t])),
      missing = headIds.filter(id => !given.has(id));
    const read = missing.length
      ? await allPages('/tasks?' + new URLSearchParams({ ...q, filter: 'id in ' + missing.join(', ') }))
          .then(putting(TASK_COUNT))
          .catch(() => [])
      : [];
    const named = id => tasks.flatMap(t => t.related_tasks?.parenttask || []).find(x => x.id === id);
    const heads = headIds.map(id => given.get(id) || read.find(t => t.id === id) || named(id));
    const [n, finished] = await Promise.all([count, done]);
    // The List view returns each open task's subtasks, including done ones. Done subtasks belong in the Done section.
    const list = [...shown.filter(t => !t.done), ...heads],
      positions = {};
    if (lv) {
      for (const t of tasks) positions[t.id] = t.position || 0;
      // Place a missing parent heading at its first open subtask because completed parents have no readable
      // position in the view.
      for (const h of heads.filter(h => !given.has(h.id))) {
        const at = Math.min(
          ...list
            .filter(t => !t.done && (t.related_tasks?.parenttask || []).some(x => x.id === h.id))
            .map(t => positions[t.id] || Infinity),
        );
        positions[h.id] = at < Infinity ? at : 0;
      }
      // Use the positions that moves still waiting to be sent will give.
      Object.assign(positions, waitingPositions(this.pending));
    }
    return { project: p, listView: lv?.id || null, tasks, read, list, heads: headIds, positions, count: n, finished };
  },
  /* Build the Done section from a loaded part and total count, using own for row objects. Show the latest
     DONE_PART and offer another part at the end. */
  doneGroup(part, count, open, own = t => this.row(t)) {
    return {
      key: 'done',
      cls: 'done-sec',
      title: 'Done',
      fold: true,
      open: !!open,
      loading: false,
      loaded: !!part,
      per: DONE_PART,
      skip: part?.skip || 0,
      count: part ? counted(part, part.skip, count) : count,
      tasks: (part?.tasks || []).map(own),
    };
  },
  /* Load n completed tasks from index from, newest first, returning {tasks, total, skip}. Exclude templates and
     template or checklist steps before paging. Read all tasks in checklist projects so their pages and counts include
     only eligible Done rows. */
  async doneTasks(p, from = 0, n = DONE_PART) {
    const path =
      `/projects/${p.id}/tasks?` +
      new URLSearchParams({
        filter: 'done = true',
        filter_timezone: TZ,
        sort_by: 'done_at',
        order_by: 'desc',
        expand: 'comment_count',
      });
    if (this.checklistIds.has(p.id)) {
      const list = this.withoutTemplates(await allPages(path).then(putting(TASK_COUNT)), true);
      return { tasks: list.slice(from, from + n), total: list.length, skip: 0 };
    }
    const at = started(),
      { items: list, total } = await partOf(path, from, n);
    this.change(w => w.read(list, TASK_COUNT, at));
    const tasks = this.withoutTemplates(list, true);
    return { tasks, total, skip: list.length - tasks.length };
  },
  // Open or close the Done section, loading it the first time it opens. Pocket remembers each project's choice, and
  // Today's for Done today, which loads with Today.
  toggleDoneSection() {
    const today = this.route.name === 'today' && this.view.groups.find(x => x.key === 'donetoday');
    if (today) {
      today.open = !today.open;
      doneOpen.set('today', today.open);
      return;
    }
    const p = this.view.project,
      g = this.view.groups.find(x => x.key === 'done');
    if (!p || !g) return;
    g.open = !g.open;
    doneOpen.set(p.id, g.open);
    if (g.open) this.loadDoneSection(g);
  },
  async loadDoneSection(g) {
    const p = this.view.project;
    if (g.loaded || g.loading || !p) return;
    g.loading = true;
    try {
      const part = await this.doneTasks(p);
      if (this.view.project?.id !== p.id) return;
      this.drawFrom(this.listGroups.find(x => x.key === 'done')?.before ?? 0); // draw the first rows now and the rest in batches
      Object.assign(g, {
        tasks: part.tasks.map(t => this.row(t)),
        loaded: true,
        per: DONE_PART,
        skip: part.skip,
        count: counted(part, part.skip, g.count),
      });
      this.saveProject();
    } catch (e) {
      g.open = false;
      this.say(couldnt('load the done tasks', why(e)), { place: 'done', cls: 'failed' });
    } finally {
      g.loading = false;
    }
  },
  /* Describe the next Done page as {title, note}. Return null when all rows are shown or the section has not
     loaded. */
  moreOf(key) {
    const g = this.view.groups.find(x => x.key === key);
    return g?.per && g.loaded !== false && typeof g.count === 'number'
      ? moreDone(g.count - g.tasks.length, g.per)
      : null;
  },
  /* Load the next part after the current list, counting excluded rows in the offset and omitting duplicates. Draw
     the new rows in batches. Keep focus on Show more, or move it to the first new row when the button disappears.
     New visits start at the latest part. */
  async showMore(key) {
    const g = this.view.groups.find(x => x.key === key),
      p = this.view.project,
      s = this.searchQ.trim(),
      at = g?.tasks.length;
    if (!g || this.showingMore || !this.moreOf(key)) return;
    this.showingMore = key;
    try {
      const part =
        this.route.name === 'search' ? await this.foundDone(s, at + g.skip) : await this.doneTasks(p, at + g.skip);
      if (this.view.groups.find(x => x.key === key) !== g) return; // the group was replaced meanwhile by another screen or a reload
      const have = new Set(g.tasks.map(t => t.id)),
        add = part.tasks.filter(t => !have.has(t.id));
      this.drawFrom((this.listGroups.find(x => x.key === key)?.before ?? 0) + g.tasks.length);
      g.skip += part.skip;
      g.count = counted(part, g.skip, g.count);
      g.tasks.push(...add.map(t => this.row(t)));
      if (add.length && !this.moreOf(key))
        this.$nextTick(() =>
          document.querySelector(`#view .row[data-id="${add[0].id}"] > button.body`)?.focus({ preventScroll: true }),
        );
    } catch (e) {
      this.say(couldnt('load the done tasks', why(e)), { place: 'more', cls: 'failed' });
    } finally {
      this.showingMore = null;
    }
  },
  // Save the visible project with its List view positions for offline opening.
  saveProject() {
    const p = this.view.project;
    if (!p || this.route.name !== 'project') return;
    const groups = keptGroups(this.view.groups),
      ids = groups
        .flatMap(g => [...g.tasks.map(t => t.id), ...(g.left || []).map(l => l.id)])
        .filter(id => id in this.positions);
    this.keepScreen(viewKey(this.route), {
      groups,
      project: p,
      listView: this.view.listView,
      at: new Date().toISOString(),
      positions: Object.fromEntries(ids.map(id => [id, this.positions[id]])),
    });
  },
  /* Check for a newer Pocket alongside refreshes. Reload only when no drafts or actions would be lost, otherwise
     try on the next refresh or return. The server answers in a few bytes when its page has this copy's build id. */
  async updateIfNew() {
    const build = document.querySelector('meta[name="pocket-build"]')?.content;
    if (!build || !this.signedIn || this.screen !== 'app') return;
    let page;
    try {
      // eslint-disable-next-line no-restricted-globals -- Pocket's own page, not Vikunja's API
      const res = await fetch(new URL('.', location.href), {
        cache: 'no-store',
        headers: { 'If-None-Match': `W/"${build}"` },
      });
      page = res.status === 200 ? await res.text() : '';
    } catch {
      return; // offline, so there is nothing to check
    }
    // A 200 can be the page this copy already runs. sw.js answers with its saved copy when the network fails or the
    // server sends an error.
    const id = page.match(/<meta name="pocket-build" content="(\w+)">/)?.[1];
    if (!id || id === build) return;
    const busy =
      this.sheet.open ||
      this.cap.text.trim() ||
      this.runInsert.text.trim() ||
      this.capPhotos.length ||
      this.cap.busy ||
      this.searchQ ||
      this.movingOverdue ||
      this.starting ||
      this.pending.length ||
      this.untouched() || // a finger on the screen, or a scroll still moving
      document.querySelector('.row-red.open'); // a row resting open on Delete
    if (!busy) location.reload();
  },
  async refresh() {
    this.updateIfNew();
    this.refreshing = true;
    this.people = null;
    this.access = {};
    this.userKnown = {};
    this.labelsLoaded = false; // sharing and labels may have changed too
    // Reload the user's settings and the server's info (for example reminder emails), which may have changed in Vikunja
    // since Pocket opened.
    api('/user').then(
      u => {
        if (u?.id === this.user?.id) {
          this.user = u;
          saved.set('user', u);
        }
      },
      () => {},
    );
    api('/info', { auth: false }).then(
      i => {
        if (i) {
          this.info = i;
          saved.set('info', i);
        }
      },
      () => {},
    );
    try {
      await this.loadProjects();
      await this.render();
    } catch (e) {
      this.notify(e.message);
    } finally {
      this.refreshing = false;
    }
  },

  /* ---------- search ---------- */
  // Open search from the magnifier. The search box is focused inside the tap, because a phone opens its keyboard only
  // for focus set during a tap.
  openSearch() {
    this.$refs.header.classList.add('searching');
    this.$refs.searchIn.focus();
    if (this.route.name !== 'search') {
      this.searchFrom = location.hash || '#/today';
      this.searchQ = '';
    }
    this.go('#/search');
  },
  closeSearch() {
    this.searchQ = '';
    this.back(this.searchFrom && this.searchFrom !== '#/search' ? this.searchFrom : '#/today');
  },
  /* Search titles, notes or task numbers. Show open tasks soonest first and page completed matches newest first.
     Exclude templates and their steps. Load open subtasks, assignees and positions for collapsed parent cards.
     A search starting with * is for a label (searchedLabel): it uses Vikunja's label filter and shows open tasks
     only, grouped by project (projectGroups). Every label with that name counts, as one made by a teammate. */
  async loadSearch(seq) {
    const s = this.searchQ.trim(),
      name = searchedLabel(s)?.toLowerCase();
    if (!s) {
      this.view.groups = [];
      return;
    }
    const ids = name != null && (await this.loadLabels()).filter(l => l.title.toLowerCase() === name).map(l => l.id);
    if (seq !== renderSeq) return;
    if (ids && !ids.length) {
      this.view.groups = [];
      return;
    }
    const open = new URLSearchParams({
      ...(ids ? { filter: `labels in ${ids.join(', ')} && done = false` } : { q: s, filter: 'done = false' }),
      filter_timezone: TZ,
      expand: 'comment_count',
    });
    const again = s === searched ? this.view.groups.find(g => g.key === 'done')?.tasks.length || 0 : 0;
    const [opened, found] = await Promise.all([
      allPages('/tasks?' + open).then(putting(TASK_COUNT)),
      ids ? null : this.foundDone(s, 0, Math.max(FOUND_PART, again)),
    ]);
    if (seq !== renderSeq) return;
    const finished = found?.list || [];
    searched = s;
    const parents = opened.filter(t => openSubs(t).length && this.role(t) !== 'template');
    const read = parents.length
      ? await this.readCards(new Map(parents.map(t => [t.id, { project: t.project_id }])), [...opened, ...finished])
      : { steps: [], positions: {} };
    if (seq !== renderSeq) return;
    for (const t of read.steps) this.row(t);
    Object.assign(this.positions, read.positions);
    if (!(await this.lifted(seq))) return;
    const rows = soonestFirst(this.withoutTemplates(opened)).map(t => this.row(t));
    this.view.groups = this.keepMarked(
      ids
        ? projectGroups(rows, name, this.projById)
        : [
            { key: 'open', cls: '', title: 'Open', tasks: rows },
            {
              key: 'done',
              cls: '',
              title: 'Done',
              per: FOUND_PART,
              skip: found.skip,
              count: counted(found, found.skip, null),
              tasks: found.tasks.map(t => this.row(t)),
            },
          ],
    );
  },
  // The labels offered as chips while a search starts with *, at most 12, without template (labelsMatching)
  get searchLabels() {
    const name = this.route.name === 'search' ? searchedLabel(this.searchQ.trim()) : null;
    return name === null
      ? []
      : labelsMatching(
          this.labels.filter(l => !isTemplateLabel(l)),
          name,
        ).slice(0, 12);
  },

  /* Load n completed search matches from index from, returning {tasks, list, total, skip} like doneTasks. */
  async foundDone(s, from, n = FOUND_PART) {
    const at = started(),
      { items: list, total } = await partOf(
        '/tasks?' +
          new URLSearchParams({
            q: s,
            filter: 'done = true',
            filter_timezone: TZ,
            sort_by: 'done_at',
            order_by: 'desc',
            expand: 'comment_count',
          }),
        from,
        n,
      );
    this.change(w => w.read(list, TASK_COUNT, at));
    const tasks = this.withoutTemplates(list);
    return { tasks, list, total, skip: list.length - tasks.length };
  },

  /* ---------- new project ---------- */
  openNewProject() {
    this.openSheet('newproj');
    this.sheet.newProj = { name: '', parent: '', checklists: false, busy: false };
    this.$nextTick(() => document.getElementById('np-name')?.focus());
  },
  // Create a project from the New project sheet, inside another project if one is picked, and as a checklists project
  // if asked. Then open it.
  async makeProject() {
    const np = this.sheet.newProj,
      name = np?.name.trim();
    if (!name || np.busy) return;
    np.busy = true;
    try {
      const body = {
        title: name,
        ...(np.parent ? { parent_project_id: +np.parent } : {}),
        ...(np.checklists ? { description: `<p>${CHECKLIST_MARK}</p>` } : {}),
      };
      const p = await api('/projects', { method: 'POST', body });
      this.setProjects([...this.projects, p]);
      saved.set('projects', this.projects);
      if (this.sheet.newProj === np) this.closeSheet(true);
      // The user is the admin (2) of a project they just created. Getting started shows only for a project's admin.
      if (np.checklists) {
        this.perms[p.id] = 2;
        saved.set('perms', this.perms);
      }
      // Open the new project, which shows it was created. A checklists project opens Checklists, where Getting started
      // says what to do next.
      this.go(np.checklists ? '#/checklists' : '#/project/' + p.id);
      if (np.checklists) this.say(createdProject(p.title, true), { place: 'checklists' });
      else this.said = createdProject(p.title);
    } catch (e) {
      np.busy = false;
      this.say(e instanceof NetError ? offlineFor('create the project') : projectNotSaved(e), {
        place: 'sheet:top',
        cls: 'failed',
      });
    }
  },
  async createProject(name) {
    if (this.creatingProject) return;
    this.creatingProject = true;
    try {
      const p = await api('/projects', { method: 'POST', body: { title: projectName(name) } });
      this.setProjects([...this.projects, p]);
      saved.set('projects', this.projects);
    } catch (e) {
      this.say(e instanceof NetError ? offlineFor('create the project') : projectNotSaved(e), {
        place: 'cap',
        cls: 'failed',
      });
    } finally {
      this.creatingProject = false;
    }
  },
};
