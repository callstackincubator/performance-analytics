import { releaseNotesWriter } from './scripts/release-notes.mjs';

export default {
  git: {
    commitMessage: 'chore: release ${version}',
    tagName: 'v${version}',
  },
  npm: { publish: false },
  github: { release: true },
  plugins: {
    '@release-it/conventional-changelog': {
      preset: { name: 'angular' },
      writerOpts: releaseNotesWriter,
    },
  },
};
