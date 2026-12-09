import { describe, expect, it } from 'vitest';
import { isIgnored, parseIgnore } from '../src/ignore.js';

describe('parseIgnore', () => {
  it('collects non-empty, non-comment lines (trimmed)', () => {
    const text = '# a comment\nexamples/**\n\n  *.tmp  \nscratch/foo.ts\n';
    expect(parseIgnore(text)).toEqual(['examples/**', '*.tmp', 'scratch/foo.ts']);
  });

  it('returns [] for empty / comment-only input', () => {
    expect(parseIgnore('# nothing here\n\n')).toEqual([]);
  });
});

describe('isIgnored', () => {
  const patterns = ['examples/**', '*.tmp', 'scratch/foo.ts'];

  it('matches a ** glob at any depth', () => {
    expect(isIgnored('examples/foo.ts', patterns)).toBe(true);
    expect(isIgnored('examples/sub/bar.ts', patterns)).toBe(true);
  });

  it('matches a suffix glob', () => {
    expect(isIgnored('notes.tmp', patterns)).toBe(true);
    expect(isIgnored('.notes.tmp', patterns)).toBe(false); // `*` keeps the gitignore rule for a leading dot. Only a `**` pattern gets `dot`.
  });

  it('matches an exact path', () => {
    expect(isIgnored('scratch/foo.ts', patterns)).toBe(true);
  });

  it('last matching pattern wins — `!` re-includes (gitignore negation semantics)', () => {
    expect(isIgnored('keep.ts', ['*.ts', '!keep.ts'])).toBe(false); // The later negation includes the file again.
    expect(isIgnored('other.ts', ['*.ts', '!keep.ts'])).toBe(true); // Only keep.ts is exempt.
    expect(isIgnored('keep.ts', ['!keep.ts', '*.ts'])).toBe(true); // The order matters. A later positive pattern ignores the file again.
    expect(isIgnored('dist/keep.js', ['dist/', '!dist/keep.js'])).toBe(false); // A directory pattern and a file negation.
    expect(isIgnored('dist/x.js', ['dist/', '!dist/keep.js'])).toBe(true);
  });

  it('does not match an unlisted path', () => {
    expect(isIgnored('src/cli.ts', patterns)).toBe(false);
  });

  it('returns false when there are no patterns', () => {
    expect(isIgnored('anything.ts', [])).toBe(false);
  });

  it('trailing slash ignores the whole tree (gitignore dir semantics)', () => {
    expect(isIgnored('dist/x.js', ['dist/'])).toBe(true);
    expect(isIgnored('dist/a/b.js', ['dist/'])).toBe(true);
    expect(isIgnored('src/dist/foo.ts', ['dist/'])).toBe(true);
    expect(isIgnored('src/x.js', ['dist/'])).toBe(false);
  });

  it('traverses hidden dirs under a glob (gitignore parity — dot:true)', () => {
    expect(isIgnored('playground/optimize-deps/.hidden-dir/foo.js', ['playground/**'])).toBe(true);
    expect(isIgnored('playground/.cache/foo.js', ['playground/**'])).toBe(true);
    expect(isIgnored('src/x.ts', ['playground/**'])).toBe(false);
  });

  it('gitignore anchoring and ancestor matching', () => {
    const cases: [pattern: string, path: string, ignored: boolean][] = [
      ['src/gen', 'src/gen/a.ts', true], // a middle slash anchors; the directory ignores its tree
      ['src/gen', 'lib/src/gen/a.ts', false],
      ['/build', 'build/x.ts', true], // a leading slash anchors
      ['/build/', 'a/build/x.ts', false],
      ['/build/', 'build/x.ts', true],
      ['gen', 'src/gen/a.ts', true], // a bare name matches a directory at any depth
      ['gen', 'src/gen.ts', false],
      ['docs/*', 'docs/sub/x.ts', true], // the * matches the `sub` directory
      ['docs/*', 'docs/x.ts', true],
      ['foo/', 'src/foo', false], // a trailing slash never matches a file
      ['*.gen.ts', 'src/deep/a.gen.ts', true],
      ['migrations/versions/', 'backend/db/migrations/versions/0001.py', true], // compatibility: a dir pattern matches at any depth
      ['/migrations/versions/', 'backend/db/migrations/versions/0001.py', false],
    ];
    for (const [pattern, path, ignored] of cases) expect(isIgnored(path, [pattern]), `${pattern} vs ${path}`).toBe(ignored);
  });
});
