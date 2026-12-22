module.exports = {
  git: {
    requireCleanWorkingDir: false,
    // All or nothing: a rejected branch push must not leave a tag that starts publish.yml.
    pushArgs: ['--follow-tags', '--atomic'],
    addFiles: ['package.json', '../../CHANGELOG.md'],
    tagName: '@openplayerjs/core@${version}',
    commitMessage: 'chore(release): @openplayerjs/core@${version}',
  },

  github: {
    release: false,
  },

  // Publishing is handled by .github/workflows/publish.yml via OIDC Trusted
  // Publishers.  Disabling here prevents release-it from attempting to publish
  // with a local NPM_TOKEN (which no longer needs to exist).
  npm: {
    publish: false,
    // A retry after a failed push finds the version already set.
    allowSameVersion: true,
  },

  plugins: {
    '@release-it/conventional-changelog': {
      preset: {
        name: 'angular',
        types: [
          { type: 'feat',     section: 'Features' },
          { type: 'fix',      section: 'Bug Fixes' },
          { type: 'perf',     section: 'Performance Improvements' },
          { type: 'revert',   section: 'Reverts' },
          { type: 'refactor', section: 'Refactoring' },
          { type: 'chore',    section: 'Chores' },
          { type: 'test',     section: 'Tests' },
          { type: 'docs',     section: 'Documentation' },
          { type: 'style',    section: 'Styles' },
          { type: 'build',    section: 'Build System' },
          { type: 'ci',       section: 'CI' },
        ],
      },
      // Only for running release-it by hand; orchestrate-release.cjs always passes the version.
      tagOpts: { prefix: '@openplayerjs/core@' },
      commitsOpts: { path: '.' },
      gitRawCommitsOpts: { path: '.' },
    },
  },
};
