// Checks that ESLint can't do, run by npm run lint. It fails on a colour written out (#hex, rgb(), rgba(), hsl(),
// hsla()) in src/styles.css outside the :root blocks, or anywhere in src/markup/. Colours are custom properties set in
// :root, with their dark mode values beside them, so a colour written anywhere else would look the same in dark mode.
// It also fails on a :style bound to an object in the markup, because x-style does that (component.js says why). It
// also keeps docs/development.md under a size limit, with lines short enough to read, and fails on a package imported
// by two of the plugin's .go files, on an import cycle in src/js/, and on an x-for directly inside another x-for
// whose list has more than one item.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)?/gi;
const problems = [];
const lineOf = (text, at) => text.slice(0, at).split('\n').length;
const report = (file, text, at, what) => problems.push(`${relative(ROOT, file)}:${lineOf(text, at)}: ${what}`);

// The stylesheet: check each block of declarations (the innermost braces) except those of :root.
const cssFile = join(ROOT, 'src', 'styles.css');
const css = readFileSync(cssFile, 'utf8').replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n]/g, ' ')); // blank out comments but keep the line numbers
for (const block of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
  if (/:root\s*$/.test(block[1])) continue;
  const at = block.index + block[1].length + 1;
  for (const m of block[2].matchAll(COLOUR))
    report(cssFile, css, at + m.index, `${m[0]} is a colour: use a custom property from :root`);
}

// The markup: no colour is allowed anywhere, in a style or elsewhere.
const walk = (dir, ext) =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(join(dir, e.name), ext) : e.name.endsWith(ext) ? [join(dir, e.name)] : [],
  );
for (const file of walk(join(ROOT, 'src', 'markup'), '.html')) {
  const html = readFileSync(file, 'utf8');
  for (const m of html.matchAll(COLOUR))
    report(file, html, m.index, `${m[0]} is a colour: use a custom property from src/styles.css`);
  for (const m of html.matchAll(/(?:\s:|x-bind:)style="\s*\{/g))
    report(file, html, m.index, ':style with an object starts a timer each time: use x-style');
  // An x-for whose item is another x-for's template draws its rows out of order, because the inner template, not
  // the row, is what the outer one places. A one-item list, such as `g in [{depth: {}}]`, has no order to lose.
  for (const m of html.matchAll(/<template x-for="[^"]*? in ([^"]*)"[^>]*>/g))
    if (startsWithFor(html.slice(m.index + m[0].length)) && !oneItem(m[1]))
      report(
        file,
        html,
        m.index,
        'an x-for directly inside another draws its rows out of order: put an element between',
      );
}

// Whether markup starts with an x-for, after any comments, looking into an included file.
function startsWithFor(html) {
  const rest = html.replace(/^(?:\s|<!--(?!\s*include\b)[\s\S]*?-->)*/, '');
  const inc = /^<!--\s*include\s+(\S+)/.exec(rest);
  return inc ? startsWithFor(readFileSync(join(ROOT, 'src', inc[1]), 'utf8')) : rest.startsWith('<template x-for=');
}
// Whether an x-for's list has at most one item: a literal with one item, as in `[RUN_ROW]` or `[f(t)].filter(Boolean)`,
// or a choice between such lists, as in `c ? [] : [x]`.
function oneItem(list) {
  const top = []; // the indexes of the characters outside brackets and strings
  for (let i = 0, depth = 0, quote = ''; i < list.length; i++) {
    const c = list[i];
    if (quote) quote = c === quote ? '' : quote;
    else if (`'"\``.includes(c)) quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (!depth) top.push(i);
  }
  const q = top.find(i => list[i] === '?'),
    colon = top.find(i => i > q && list[i] === ':');
  if (q !== undefined && colon !== undefined)
    return oneItem(list.slice(q + 1, colon)) && oneItem(list.slice(colon + 1));
  const s = list.trim();
  if (!s.startsWith('[')) return false;
  let end = 0,
    commas = 0;
  for (let i = 0, depth = 0, quote = ''; i < s.length && !end; i++) {
    const c = s[i];
    if (quote) quote = c === quote ? '' : quote;
    else if (`'"\``.includes(c)) quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c) && !--depth) end = i;
    else if (c === ',' && depth === 1) commas++;
  }
  return !commas && /^(?:\.(?:filter|map)\(|$)/.test(s.slice(end + 1).trim());
}

// docs/development.md is a map: where things are, the rules that hold across files, and what has tripped people up. It
// once grew to 115 KB, one clause at a time, retelling what each function does, which the comments in the code already
// say. So it has a size limit and a line length limit. Table rows and lines in code blocks are exempt from the line limit.
const DOC_BYTES = 24000,
  DOC_LINE = 120;
const docFile = join(ROOT, 'docs', 'development.md'),
  doc = readFileSync(docFile);
if (doc.length > DOC_BYTES)
  problems.push(
    `${relative(ROOT, docFile)}: ${doc.length} bytes, over ${DOC_BYTES}: say what a function or a file does in a comment where it is, and keep here only the map and the rules that hold across files`,
  );
let fenced = false;
doc
  .toString('utf8')
  .split('\n')
  .forEach((line, i) => {
    if (line.startsWith('```')) fenced = !fenced;
    else if (!fenced && !line.startsWith('|') && line.length > DOC_LINE)
      problems.push(`${relative(ROOT, docFile)}:${i + 1}: a line of ${line.length} characters, over ${DOC_LINE}`);
  });

// Vikunja evaluates the plugin's .go files into one package, in name order, and Yaegi refuses to load a file that
// imports a package an earlier file imports ("redeclared in this block"). The whole plugin then fails to load.
const goDir = join(ROOT, 'pocket'),
  imported = new Map();
for (const name of readdirSync(goDir)
  .filter(n => n.endsWith('.go'))
  .sort()) {
  const file = join(goDir, name),
    go = readFileSync(file, 'utf8');
  for (const m of go.matchAll(/^import\s*(?:\(([^)]*)\)|("[^"]+"))/gm))
    for (const p of (m[1] || m[2]).matchAll(/"([^"]+)"/g)) {
      const at = m.index + m[0].indexOf(p[0]);
      if (imported.has(p[1]))
        report(file, go, at, `${p[1]} is imported by ${imported.get(p[1])} already: use that import`);
      else imported.set(p[1], name);
    }
}

/* No module in src/js/ imports itself through other modules. In a cycle, one module runs before a module it imports
   has run, so a top-level use of that import fails, and only when the cycle is entered at certain files. esbuild's
   metafile gives the imports as the build resolves them. Nothing is written, but several entry points need an
   outdir. */
const sources = walk(join(ROOT, 'src', 'js'), '.js'),
  { metafile } = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: sources,
    bundle: true,
    write: false,
    metafile: true,
    outdir: 'x',
  }),
  state = new Map(),
  path = [];
const visit = file => {
  state.set(file, 'open');
  path.push(file);
  for (const { path: next } of metafile.inputs[file].imports)
    if (state.get(next) === 'open')
      problems.push(
        `${[...path.slice(path.indexOf(next)), next].join(' -> ')}: an import cycle. Move what these modules share into a module of its own`,
      );
    else if (!state.has(next)) visit(next);
  path.pop();
  state.set(file, 'done');
};
for (const file of Object.keys(metafile.inputs)) if (!state.has(file)) visit(file);

if (problems.length) {
  console.error(problems.join('\n') + `\n${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  process.exit(1);
}
