# gode-stars

Daily snapshot of GitHub star counts for the plugins shown in the Gode AI Agents store.

A scheduled GitHub Action reads each CLI's official marketplace plus the Pi package
list from npm, asks GitHub (authenticated GraphQL, 100 repositories per query) for
the star counts, and publishes `stars.json` on GitHub Pages:

    https://poseidoncode.github.io/gode-stars/stars.json

    { "generatedAt": "2026-12-06T03:17:00.000Z",
      "stars":   { "owner/name": 1234, ... },
      "created": { "owner/name": 1700000000, ... },   // repository creation, Unix seconds
      "pushed":  { "owner/name": 1796000000, ... } }  // last push, Unix seconds

`created` and `pushed` are optional per repository; Gode shows "New" / "Updated" badges from them.
Keys are lower-case `owner/name`. Gode downloads the file at most once a day and
only calls the GitHub API itself for a repository missing from it.

Local run: `GITHUB_TOKEN=$(gh auth token) node scripts/build.mjs` (writes `site/stars.json`).
Tests: `node --test scripts/*.test.mjs`.

Add a marketplace by appending to `MARKETPLACES` in `scripts/build.mjs`.
