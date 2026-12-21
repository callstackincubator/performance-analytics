import { existsSync, readFileSync } from 'node:fs';

const types = new Map([
  ['feat', 'Features'],
  ['fix', 'Fixes'],
  ['perf', 'Performance'],
]);
const sections = ['Breaking changes', ...types.values(), 'Other changes'];
const omitted = new Set(['chore', 'ci', 'docs', 'release', 'test', 'triage']);
const titles = new Map([
  ['cli', 'CLI'],
  ['ios', 'iOS'],
  ['sdk', 'SDK'],
  ['react-native', 'React Native'],
  ['nitro-ui', 'Nitro UI'],
]);

function areaTitle(scope) {
  const title = titles.get(scope);
  if (title) return title;
  const first = scope.charAt(0);
  const rest = scope.slice(1);
  return first.toUpperCase() + rest;
}

function breakingChange(body, footer) {
  const message = [body, footer].join('\n');
  const change = /^BREAKING[ -]CHANGE: ([\s\S]*)/m.exec(message);
  if (change === null) return;
  const [description] = change[1].split(
    /\n(?:[\w-]+|BREAKING CHANGE)(?:: | #)/
  );
  const detail = description.trim();
  return detail.replace(/\s+/g, ' ');
}

function formatCommit({ header, body, footer, hash }, { repoUrl }) {
  // The Angular preset used for version bumps doesn't parse the ! marker.
  const pattern = /^(\w+)(?:\(([^)]+)\))?(!)?: (.+?)(?: \(#(\d+)\))?$/;
  const match = pattern.exec(header);
  if (match === null) return;
  const [, type, scope = 'general', breaking, summary, pr] = match;
  const [area, subarea] = scope.split('/', 2);
  if (omitted.has(type)) return;
  if (omitted.has(area)) return;

  const detail = breakingChange(body, footer);
  const category = types.get(type) || 'Other changes';
  const section = breaking || detail ? 'Breaking changes' : category;
  const shortHash = hash.slice(0, 7);
  const link = pr
    ? `[#${pr}](${repoUrl}/pull/${pr})`
    : `[${shortHash}](${repoUrl}/commit/${hash})`;
  const indent = subarea ? '    ' : '  ';
  let line = `${indent}- ${summary} (${link})`;
  if (detail) line += `\n${indent}  ${detail}`;
  return {
    section,
    area: areaTitle(area),
    subarea: subarea ? areaTitle(subarea) : '',
    line,
  };
}

function formatNotes({
  commitGroups,
  repoUrl,
  previousTag,
  currentTag,
  version,
}) {
  const lines = [];
  const introPath = `.github/release-notes/${version}.md`;
  if (existsSync(introPath)) {
    const intro = readFileSync(introPath, 'utf8');
    const text = intro.trim();
    lines.push(text, '');
  }

  for (const { title, commits } of commitGroups) {
    lines.push(`## ${title}`);
    let area;
    let subarea;
    for (const commit of commits) {
      if (area !== commit.area) {
        area = commit.area;
        subarea = '';
        lines.push(`- **${area}**`);
      }
      if (subarea !== commit.subarea) {
        subarea = commit.subarea;
        lines.push(`  - **${subarea}**`);
      }
      lines.push(commit.line);
    }
  }

  if (previousTag) {
    if (commitGroups.length) lines.push('');
    lines.push(
      `[Full changelog](${repoUrl}/compare/${previousTag}...${currentTag})`
    );
  }
  return { notes: lines.join('\n') };
}

export const releaseNotesWriter = {
  transform: formatCommit,
  groupBy: 'section',
  commitGroupsSort(left, right) {
    const leftIndex = sections.indexOf(left.title);
    const rightIndex = sections.indexOf(right.title);
    return leftIndex - rightIndex;
  },
  commitsSort(left, right) {
    const areaOrder = left.area.localeCompare(right.area);
    return areaOrder || left.subarea.localeCompare(right.subarea);
  },
  finalizeContext: formatNotes,
  mainTemplate: '{{{notes}}}',
};
