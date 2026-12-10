// Fails when the release facts disagree (#180): the newest "release X.Y.Z" heading in CHANGELOG.md, the version in
// package.json, and the date the site's update notes say it came out (site/src/content/release-notes.ts).
// Plain node, no dependencies: `node scripts/check-release-drift.mjs`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** The newest released version and its last day, from the first "## … · release X.Y.Z" heading. */
export function newestRelease(changelog) {
  const heading = changelog.split('\n').find(line => /^## .*·\s*release\s+\d+\.\d+\.\d+\s*$/.test(line));
  if (!heading) return null;
  const version = heading.match(/release\s+(\d+\.\d+\.\d+)/)[1];
  // "24–28 November 2026" and "30 November – 2 December 2026": the last day named is the release day
  const days = [...heading.matchAll(/(\d{1,2})\s+([A-Z][a-z]+)(?:\s+(\d{4}))?/g)];
  const year = heading.match(/(\d{4})\s*·/)?.[1];
  const last = days.at(-1);
  const month = last ? MONTHS.indexOf(last[2]) + 1 : 0;
  const released =
    last && month > 0 && year ? `${year}-${String(month).padStart(2, '0')}-${last[1].padStart(2, '0')}` : null;
  return { version, released, heading: heading.slice(3).trim() };
}

/** The `released: 'YYYY-MM-DD'` field of release-notes.ts. */
export function notesReleased(source) {
  return source.match(/released:\s*'(\d{4}-\d{2}-\d{2})'/)?.[1] ?? null;
}

/** Every disagreement, as sentences; empty when the three agree. */
export function drift({ changelog, packageVersion, notes }) {
  const problems = [];
  const release = newestRelease(changelog);
  if (!release) return ['CHANGELOG.md has no "## <dates> · release X.Y.Z" heading.'];
  if (release.version !== packageVersion) {
    problems.push(
      `package.json says ${packageVersion}, but the newest release in CHANGELOG.md is ${release.version} ("${release.heading}").`,
    );
  }
  const released = notesReleased(notes);
  if (!released) problems.push("site/src/content/release-notes.ts has no released: 'YYYY-MM-DD'.");
  else if (release.released && released !== release.released) {
    problems.push(
      `site/src/content/release-notes.ts says released ${released}, but ${release.version} came out ${release.released} ("${release.heading}"). Update its date and notes.`,
    );
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('..', import.meta.url);
  const read = path => readFileSync(new URL(path, root), 'utf8');
  const problems = drift({
    changelog: read('CHANGELOG.md'),
    packageVersion: JSON.parse(read('package.json')).version,
    notes: read('site/src/content/release-notes.ts'),
  });
  if (problems.length) {
    for (const problem of problems) console.error(`Release drift: ${problem}`);
    process.exit(1);
  }
  console.log('Release facts agree.');
}
