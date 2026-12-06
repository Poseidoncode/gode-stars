import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugsFromJSON, slugsFromText, toUnix } from './build.mjs';

test('urls in text', () => {
  assert.deepEqual([...slugsFromText('see https://github.com/a/b.git and git@github.com:c/d and github.com/e/f/tree/main/x')].sort(), ['a/b', 'c/d', 'e/f']);
  assert.deepEqual([...slugsFromText('https://github.com/a/..')], []);
  assert.deepEqual([...slugsFromText('https://gitlab.com/a/b')], []);
});

test('json walk takes urls anywhere and shorthand only under source keys', () => {
  const got = slugsFromJSON({
    plugins: [
      { name: 'x', source: './plugins/x', homepage: 'https://github.com/o/home' },
      { name: 'y', source: { source: 'github', repo: 'o/y' } },
      { name: 'z', source: { source: 'url', url: 'https://github.com/o/z.git' }, category: 'dev/tools' },
      { name: 'w', source: 'plugins/w' },
    ],
  });
  assert.deepEqual([...got].sort(), ['o/home', 'o/y', 'o/z', 'plugins/w']);
});

test('toUnix turns GitHub timestamps into seconds and rejects junk', () => {
  assert.equal(toUnix('2026-12-06T03:27:01Z'), 1796527621);
  assert.equal(toUnix(undefined), 0);
  assert.equal(toUnix('not a date'), 0);
});
