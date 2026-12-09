import { minimatch } from 'minimatch';

/**
 * The `.cells/ignore` file.
 *
 * The file declares files that are intentionally free of cells, such as examples,
 * scripts, and scratch files. The syntax is the same as in a `.gitignore` file. The code
 * census (`listCodeFiles`) excludes these files. Therefore the files do not count as code
 * and do not appear as orphans.
 *
 * This module parses and matches only. The IO layer reads the file and applies the
 * patterns.
 */

/** Parse a `.cells/ignore` file. Each line holds one glob. Blank lines and lines that
 *  start with `#` are dropped. Pure. */
export function parseIgnore(content: string): string[] {
  return content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
}

/**
 * Test whether `path` matches the ignore patterns, with gitignore semantics:
 *
 * - A pattern is tested against the path AND every ancestor directory, so a pattern that
 *   names a directory ignores the tree below it (`src/gen`, `gen`, `docs/*`).
 * - A trailing `/` matches directories only.
 * - A leading or middle `/` anchors the pattern to the root (`/build` is `build/...` and not
 *   `a/build/...`). A pattern with no other `/` matches a name at any depth.
 * - The patterns evaluate from top to bottom and the last match wins. A `!` prefix includes
 *   again a path that an earlier pattern ignored.
 *
 * Three exceptions to gitignore, kept for compatibility with existing ignore files:
 *
 * 1. A directory pattern with a middle `/` and no leading `/` (`migrations/versions/`)
 *    matches at any depth.
 * 2. A file can be included again (`!`) below an ignored directory.
 * 3. A plain glob does not match a leading dot (`*.tmp` misses `.notes.tmp`). Only a `**`
 *    pattern gets `dot: true`, so `dir/**` traverses hidden directories.
 *
 * Pure.
 */
export function isIgnored(path: string, patterns: string[]): boolean {
  const segs = path.split('/');
  const ancestors = segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join('/'));
  let ignored = false;
  for (const raw of patterns) {
    const negate = raw.startsWith('!');
    let p = negate ? raw.slice(1) : raw;
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.slice(0, -1);
    // Compatibility, not gitignore: a directory pattern (`migrations/versions/`) matches at
    // any depth unless a leading `/` anchors it. Repositories rely on this older behavior.
    const anchored = p.startsWith('/') || (p.includes('/') && !dirOnly);
    if (p.startsWith('/')) p = p.slice(1);
    const candidates = dirOnly ? ancestors : [...ancestors, path];
    const opts = { dot: p.includes('**') };
    const test = (c: string): boolean => {
      if (anchored) return minimatch(c, p, opts);
      if (!p.includes('/')) return minimatch(c.slice(c.lastIndexOf('/') + 1), p, opts); // A bare name matches at any depth.
      return minimatch(c, `**/${p}`, { dot: true });
    };
    const hit = candidates.some(test);
    if (hit) ignored = !negate;
  }
  return ignored;
}
