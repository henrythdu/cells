import { execSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectProject, listCodeFiles, loadDeclarations, loadOwnership, readFiles, writeOwnership } from '../src/io.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cells-detect-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('loadOwnership (ignored files are unowned)', () => {
  it('excludes owned files matching .cells/ignore patterns', () => {
    const repo = mkdtempSync(join(tmpdir(), 'cells-ig-own-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'ownership.toml'), '[a]\nfiles = ["src/a.ts", "dist/b.js"]\n');
    writeFileSync(join(repo, '.cells', 'ignore'), 'dist/\n');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      expect(loadOwnership()).toEqual({ a: ['src/a.ts'] });
    } finally {
      process.chdir(prev);
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('returns ownership unchanged when no ignore file exists', () => {
    const repo = mkdtempSync(join(tmpdir(), 'cells-ig-own-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'ownership.toml'), '[a]\nfiles = ["src/a.ts"]\n');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      expect(loadOwnership()).toEqual({ a: ['src/a.ts'] });
    } finally {
      process.chdir(prev);
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('writeOwnership drops ignored files — the invariant holds at both ends of the store', () => {
    const repo = mkdtempSync(join(tmpdir(), 'cells-ig-own-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'ignore'), 'dist/\n');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      writeOwnership({ a: ['src/a.ts', 'dist/b.js'], b: ['dist/c.js'] }); // The whole cell is ignored, so the entry drops.
      expect(readFileSync(join(repo, '.cells', 'ownership.toml'), 'utf8')).toContain('src/a.ts');
      expect(readFileSync(join(repo, '.cells', 'ownership.toml'), 'utf8')).not.toContain('dist/');
      expect(loadOwnership()).toEqual({ a: ['src/a.ts'] });
    } finally {
      process.chdir(prev);
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('detectProject', () => {
  it('detects a Python repo (.py + its dirs)', () => {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'src', 'app.py'), 'x = 1');
    writeFileSync(join(dir, 'tests', 'test_app.py'), 'x = 1');
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeExts).toEqual(['.py']);
    expect(codeDirs).toEqual(['src', 'tests']);
  });

  it('detects a Rust repo (.rs)', () => {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'main.rs'), 'fn main() {}');
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeExts).toEqual(['.rs']);
    expect(codeDirs).toEqual(['src']);
  });

  it('detects a TS repo (.ts)', () => {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'test'));
    writeFileSync(join(dir, 'src', 'a.ts'), 'export{}');
    writeFileSync(join(dir, 'test', 'a.test.ts'), 'export{}');
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeExts).toEqual(['.ts']);
    expect(codeDirs).toEqual(['src', 'test']);
  });

  it('skips node_modules / build output / tooling caches', () => {
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(dir, 'dist'));
    mkdirSync(join(dir, 'src'));
    // node_modules has 100 .js files, which must not count.
    for (let i = 0; i < 100; i++) writeFileSync(join(dir, 'node_modules', 'pkg', `m${i}.js`), 'x');
    writeFileSync(join(dir, 'dist', 'out.js'), 'x');
    writeFileSync(join(dir, 'src', 'real.ts'), 'export{}');
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeDirs).toEqual(['src']); // node_modules and dist are excluded.
    expect(codeExts).toEqual(['.ts']); // The .js files in node_modules do not become the dominant extension.
  });

  it('sorts extensions by frequency (polyglot repo)', () => {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'a.py'), 'x');
    writeFileSync(join(dir, 'src', 'b.py'), 'x');
    writeFileSync(join(dir, 'src', 'c.py'), 'x');
    writeFileSync(join(dir, 'src', 'd.ts'), 'export{}');
    const { codeExts } = detectProject(dir);
    expect(codeExts).toEqual(['.py', '.ts']); // .py comes first because there are more .py files.
  });

  it('detects code files at the repo root', () => {
    writeFileSync(join(dir, 'tool.py'), 'x = 1');
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeExts).toEqual(['.py']);
    expect(codeDirs).toEqual(['.']);
  });

  it('collapses subdirs when root code files exist ("." covers them)', () => {
    // This is a regression test: ['.', 'src'] counted every file twice in ownership and plan.
    writeFileSync(join(dir, 'tool.py'), 'x = 1');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'app.py'), 'x = 2');
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeExts).toEqual(['.py']);
    expect(codeDirs).toEqual(['.']);
  });

  it('falls back to TS defaults when no code files found', () => {
    writeFileSync(join(dir, 'README.md'), '# hi');
    writeFileSync(join(dir, 'data.json'), '{}');
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeExts).toEqual(['.ts']);
    expect(codeDirs).toEqual(['src', 'test']);
  });

  it('survives a symlink cycle instead of recursing forever (listFiles precedent)', () => {
    mkdirSync(join(dir, 'src', 'real'), { recursive: true });
    writeFileSync(join(dir, 'src', 'real', 'a.ts'), 'x');
    // The loop is src/loop -> src/real and src/real/back -> src.
    try {
      symlinkSync(join(dir, 'src', 'real'), join(dir, 'src', 'loop'));
      symlinkSync(join(dir, 'src'), join(dir, 'src', 'real', 'back'));
    } catch {
      return; // Skip: some CI systems do not permit symlinks.
    }
    const { codeExts, codeDirs } = detectProject(dir);
    expect(codeExts).toEqual(['.ts']);
    expect(codeDirs).toEqual(['src']);
  });

  it('detects C++ extensions the cpp importer supports (.cxx/.hh/.hxx)', () => {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'main.cxx'), 'int main() {}');
    writeFileSync(join(dir, 'src', 'widget.hh'), 'class W {};');
    const { codeExts } = detectProject(dir);
    expect(codeExts).toEqual(['.cxx', '.hh']);
  });
});

describe('readFiles (the byte seam — trust boundary + never-silent-zero)', () => {
  it('refuses paths that escape the repo root', () => {
    expect(() => readFiles(['../secret.ts'])).toThrow(/escapes the repo root/);
    expect(() => readFiles(['/etc/passwd'])).toThrow(/escapes the repo root/);
  });

  it('still skips missing files (validate flags them as dangling)', () => {
    expect(readFiles(['ghost.ts'], dir)).toEqual({});
  });

  it('throws on an existing-but-unreadable file instead of silently returning empty content', () => {
    if (process.platform === 'win32') return; // chmod 000 doesn't deny reads on Windows (ACL model)
    const f = join(dir, 'x.ts');
    writeFileSync(f, 'export {}');
    chmodSync(f, 0o000);
    try {
      expect(() => readFiles(['x.ts'], dir)).toThrow(/cannot read/);
    } finally {
      chmodSync(f, 0o600);
    }
  });

  it("refuses a symlink that resolves outside the repo (lexical checks can't see links)", () => {
    const outside = join(dir, '..', 'outside-secret.txt');
    writeFileSync(outside, 'top secret');
    const link = join(dir, 'evil-link.ts');
    try {
      symlinkSync(outside, link);
    } catch {
      return; // Skip: some CI systems do not permit symlinks.
    }
    try {
      expect(() => readFiles(['evil-link.ts'], dir)).toThrow(/resolves outside the repo root/);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('allows a symlink that resolves inside the repo (census follows them anyway)', () => {
    writeFileSync(join(dir, 'real.ts'), 'export const a = 1;');
    const link = join(dir, 'alias.ts');
    try {
      symlinkSync(join(dir, 'real.ts'), link);
    } catch {
      return; // Skip: some CI systems do not permit symlinks.
    }
    expect(readFiles(['alias.ts'], dir)).toEqual({ 'alias.ts': 'export const a = 1;' });
  });
});

describe('loadDeclarations (store invariants)', () => {
  let repo: string;
  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  it('dies on a duplicate cell name across declaration files', () => {
    repo = mkdtempSync(join(tmpdir(), 'cells-dup-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'a.cell.toml'), 'name = "same"\npurpose = "p"\nprovides = []\nrequires = []\n');
    writeFileSync(join(repo, '.cells', 'b.cell.toml'), 'name = "same"\npurpose = "p"\nprovides = []\nrequires = []\n');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      expect(() => loadDeclarations()).toThrow(/duplicate cell name "same"/);
    } finally {
      process.chdir(prev);
    }
  });

  it('dies when the file name and declared name disagree', () => {
    repo = mkdtempSync(join(tmpdir(), 'cells-mismatch-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'a.cell.toml'), 'name = "other"\npurpose = "p"\nprovides = []\nrequires = []\n');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      expect(() => loadDeclarations()).toThrow(/declares name "other"/);
    } finally {
      process.chdir(prev);
    }
  });
});

describe('listCodeFiles (SKIP_DIRS applies to the census — code-dirs ["."] must not sweep deps)', () => {
  let repo: string;
  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  it('excludes node_modules/dist/build under a root-wide code-dirs ["."] config', () => {
    repo = mkdtempSync(join(tmpdir(), 'cells-census-skip-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(repo, 'dist'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'config.toml'), 'code-dirs = ["."]\ncode-exts = [".ts"]\n');
    writeFileSync(join(repo, 'src', 'a.ts'), 'x');
    writeFileSync(join(repo, 'node_modules', 'pkg', 'dep.ts'), 'x');
    writeFileSync(join(repo, 'dist', 'bundle.ts'), 'x');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      expect(listCodeFiles()).toEqual(['src/a.ts']);
    } finally {
      process.chdir(prev);
    }
  });

  it('extension matching is case-insensitive on BOTH sides (configured .TS matches a.ts)', () => {
    repo = mkdtempSync(join(tmpdir(), 'cells-census-skip-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'config.toml'), 'code-dirs = ["src"]\ncode-exts = [".TS"]\n');
    writeFileSync(join(repo, 'src', 'a.ts'), 'x');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      expect(listCodeFiles()).toEqual(['src/a.ts']);
    } finally {
      process.chdir(prev);
    }
  });

  it('still walks a dir that LOOKS like build output when it is explicitly configured (code-dirs ["src","dist"])', () => {
    repo = mkdtempSync(join(tmpdir(), 'cells-census-skip-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    mkdirSync(join(repo, 'dist'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'config.toml'), 'code-dirs = ["src", "dist"]\ncode-exts = [".ts"]\n');
    writeFileSync(join(repo, 'dist', 'b.ts'), 'x');
    const prev = process.cwd();
    process.chdir(repo);
    try {
      // dist is a top-level scan root, so the walk never skips it. A hand-configured code
      // directory is explicit intent, and SKIP_DIRS removes only directories below a scan
      // root.
      expect(listCodeFiles()).toEqual(['dist/b.ts']);
    } finally {
      process.chdir(prev);
    }
  });

  it('skips a dangling symlink instead of crashing the census', () => {
    repo = mkdtempSync(join(tmpdir(), 'cells-census-dangle-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'config.toml'), 'code-dirs = ["."]\ncode-exts = [".ts"]\n');
    writeFileSync(join(repo, 'src', 'a.ts'), 'x');
    try {
      symlinkSync('/nonexistent/target', join(repo, 'dangling-link'));
    } catch {
      return; // Skip: some CI systems do not permit symlinks.
    }
    const prev = process.cwd();
    process.chdir(repo);
    try {
      expect(listCodeFiles()).toEqual(['src/a.ts']);
    } finally {
      process.chdir(prev);
    }
  });
});

describe('malformed TOML attribution (CLI integration)', () => {
  let repo: string;
  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  it('names the offending .cell.toml file in the error', () => {
    repo = mkdtempSync(join(tmpdir(), 'cells-toml-attr-'));
    mkdirSync(join(repo, '.cells'), { recursive: true });
    writeFileSync(join(repo, '.cells', 'a.cell.toml'), '[a\nbroken toml\n'); // The TOML is malformed.
    writeFileSync(join(repo, '.cells', 'config.toml'), 'code-dirs = ["src"]\n');
    const bin = join(__dirname, '..', 'dist', 'cli.js');
    try {
      execSync(`node ${bin} list`, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
      expect.unreachable('expected exit 1');
    } catch (err: any) {
      expect(err.status).toBe(1);
      expect(err.stderr).toContain('a.cell.toml');
    }
  });
});

describe('listCodeFiles: symlinks that leave the repo (A7)', () => {
  let base: string;
  afterEach(() => {
    if (base) rmSync(base, { recursive: true, force: true });
  });

  /** A repo next to an `outside` dir, with a dir link, a file link (both outside) and an inside link. */
  function setup(insideAlias = true): string {
    base = mkdtempSync(join(tmpdir(), 'cells-escape-'));
    const repo = join(base, 'repo');
    mkdirSync(join(base, 'outside'), { recursive: true });
    mkdirSync(join(repo, '.cells'), { recursive: true });
    mkdirSync(join(repo, 'src', 'real'), { recursive: true });
    writeFileSync(join(base, 'outside', 'shared.ts'), 'export const s = 1;\n');
    writeFileSync(join(repo, 'src', 'real', 'a.ts'), 'export const a = 1;\n');
    symlinkSync(join(base, 'outside'), join(repo, 'src', 'shared'));
    symlinkSync(join(base, 'outside', 'shared.ts'), join(repo, 'src', 'one.ts'));
    if (insideAlias) symlinkSync(join(repo, 'src', 'real'), join(repo, 'src', 'alias'));
    writeFileSync(join(repo, '.cells', 'config.toml'), 'code-dirs = ["src"]\ncode-exts = [".ts"]\n');
    return repo;
  }

  it('skips a dir link and a file link that leave the repo, and keeps a link inside it', () => {
    const repo = setup();
    const prev = process.cwd();
    process.chdir(repo);
    try {
      const files = listCodeFiles();
      expect(files.filter((f) => f.startsWith('src/shared/') || f === 'src/one.ts')).toEqual([]);
      // The inside link and its target are one directory (the cycle guard keeps one path).
      expect(files.filter((f) => f === 'src/alias/a.ts' || f === 'src/real/a.ts')).toHaveLength(1);
    } finally {
      process.chdir(prev);
    }
  });

  it('health no longer crashes on an unowned outside link, and prints the note once', () => {
    const repo = setup(false);
    writeFileSync(join(repo, '.cells', 'a.cell.toml'), 'name = "a"\npurpose = "p"\nprovides = []\nrequires = []\n');
    writeFileSync(join(repo, '.cells', 'ownership.toml'), '[a]\nfiles = ["src/real/a.ts"]\n');
    const res = spawnSync('node', [join(__dirname, '..', 'dist', 'cli.js'), 'health'], { cwd: repo, encoding: 'utf8' });
    expect(res.stderr).not.toContain('resolves outside the repo root');
    expect(res.stderr.match(/skipped 2 path\(s\) behind symlinks that leave the repo/g)).toHaveLength(1);
    expect(res.status).toBe(0);
  });
});
