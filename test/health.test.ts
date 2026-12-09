import { execSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { groupUnresolved, healthVerdict } from '../src/gate.js';
import type { HealthValues } from '../src/view.js';

const cellsBin = join(__dirname, '..', 'dist', 'cli.js');

/**
 * The base for the healthVerdict tests: every gate input is green. The size and structure
 * values do not affect the rule, because they are warnings.
 */
const green: HealthValues = {
  cellCount: 1,
  fileCount: 1,
  unassignedCount: 0,
  unassignedLines: [],
  crossingCount: 0,
  violationCount: 0,
  violationDetails: [],
  undeclaredCount: 0,
  undeclaredEdges: [],
  staleCount: 0,
  staleEdges: [],
  staleProvidesCount: 0,
  staleProvidesDetails: [],
  unreadProvidesCount: 0,
  unreadProvidesDetails: [],
  unreadProvidesEvaluated: 0,
  offMembraneCount: 0,
  offMembraneDetails: [],
  cycleCount: 0,
  dirViolationCount: 0,
  maxPercent: 0.5,
  uncoveredExts: [],
  unresolvedCount: 0,
  unresolvedDetails: [],
  grammarResults: [{ lang: 'python', ok: true }],
};

describe('healthVerdict — the strict-gate rule (exit-1 set)', () => {
  it('all green passes', () => {
    expect(healthVerdict(green)).toBe(true);
  });
  it('integrity violations fail the gate', () => {
    expect(healthVerdict({ ...green, violationCount: 1, violationDetails: ['outside-census — src/x.rs'] })).toBe(false);
  });
  it('undeclared leakage fails the gate', () => {
    expect(healthVerdict({ ...green, undeclaredCount: 1 })).toBe(false);
  });
  it('a broken grammar bundle fails the gate (named inline, still strict)', () => {
    expect(
      healthVerdict({
        ...green,
        grammarResults: [
          { lang: 'python', ok: true },
          { lang: 'rust', ok: false, error: 'wasm missing' },
        ],
      }),
    ).toBe(false);
  });
  it('empty grammar results fail (never silently green)', () => {
    expect(healthVerdict({ ...green, grammarResults: [] })).toBe(false);
  });
  it('size over ceiling stays a WARNING — never fails the gate', () => {
    expect(healthVerdict({ ...green, maxPercent: 1.5 })).toBe(true);
  });
  it('cycles + direction violations stay WARNINGS — never fail the gate', () => {
    expect(healthVerdict({ ...green, cycleCount: 3, dirViolationCount: 2 })).toBe(true);
  });
});

describe('cells health', () => {
  describe('on a healthy repo', () => {
    it('exits 0 and shows all checks passed', () => {
      const out = execSync(`node ${cellsBin} health`, { encoding: 'utf8' });
      expect(out).toContain('✓ validate');
      expect(out).toContain('✓ crossings');
      expect(out).toContain('✓ structure');
      // The size can be ⚠ (a warning and not a gate). The size of this repository changes as the commands grow.
      expect(out).toMatch(/(✓|⚠) size/);
      expect(out).toMatch(/All checks passed|Gate passed/);
    });
  });

  describe('on a repo with an undeclared crossing', () => {
    let repo: string;

    afterEach(() => {
      if (repo) rmSync(repo, { recursive: true, force: true });
    });

    function setupBrokenRepo(): string {
      const dir = mkdtempSync(join(tmpdir(), 'cells-health-'));
      mkdirSync(join(dir, 'src'), { recursive: true });
      mkdirSync(join(dir, '.cells'), { recursive: true });

      writeFileSync(join(dir, 'src', 'a.ts'), `export const x = 1;\n`);
      writeFileSync(join(dir, 'src', 'b.ts'), `import { x } from './a.js';\n`);

      writeFileSync(join(dir, '.cells', 'config.toml'), `code-dirs = ["src"]\n`);
      writeFileSync(join(dir, '.cells', 'a.cell.toml'), `name = "a"\npurpose = "p"\nprovides = ["x"]\nrequires = []\nlayer = 0\n`);
      // The cell b imports a, but it does not require a. The crossing is undeclared.
      writeFileSync(join(dir, '.cells', 'b.cell.toml'), `name = "b"\npurpose = "p"\nprovides = []\nrequires = []\nlayer = 0\n`);
      writeFileSync(join(dir, '.cells', 'ownership.toml'), `[a]\nfiles = ["src/a.ts"]\n[b]\nfiles = ["src/b.ts"]\n`);

      return dir;
    }

    it('exits 1 and flags the failing check', () => {
      repo = setupBrokenRepo();
      try {
        execSync(`node ${cellsBin} health`, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
        expect.unreachable('expected exit 1');
      } catch (err: any) {
        expect(err.status).toBe(1);
        expect(err.stdout).toContain('✗ crossings');
        expect(err.stdout).not.toContain('All checks passed');
      }
    });
  });

  describe('on a repo with a size warning (gate stays green)', () => {
    let repo: string;

    afterEach(() => {
      if (repo) rmSync(repo, { recursive: true, force: true });
    });

    it('exits 0, marks size ⚠, and says gate passed with warning', () => {
      repo = mkdtempSync(join(tmpdir(), 'cells-health-warn-'));
      mkdirSync(join(repo, 'src'), { recursive: true });
      mkdirSync(join(repo, '.cells'), { recursive: true });

      // One large file in one cell. There are no crossings and the partition is valid, but the payload is over the ceiling.
      writeFileSync(join(repo, 'src', 'big.ts'), `export const pad = '${'x'.repeat(600)}';\n`);
      writeFileSync(join(repo, '.cells', 'config.toml'), `code-dirs = ["src"]\nmax-payload-tokens = 100\n`);
      writeFileSync(join(repo, '.cells', 'a.cell.toml'), `name = "a"\npurpose = "p"\nprovides = []\nrequires = []\nlayer = 0\n`);
      writeFileSync(join(repo, '.cells', 'ownership.toml'), `[a]\nfiles = ["src/big.ts"]\n`);

      const out = execSync(`node ${cellsBin} health`, { cwd: repo, encoding: 'utf8' });
      expect(out).toContain('⚠ size');
      expect(out).toContain('Gate passed with 1 warning(s)');
      expect(out).not.toContain('All checks passed');
      expect(out).not.toContain('Gate failed');
    });
  });

  describe('on a repo with only a stale require', () => {
    let repo: string;

    afterEach(() => {
      if (repo) rmSync(repo, { recursive: true, force: true });
    });

    it('cells crossings exits 0 and prints stale as info (not gate failure)', () => {
      repo = mkdtempSync(join(tmpdir(), 'cells-crossings-stale-'));
      mkdirSync(join(repo, 'src'), { recursive: true });
      mkdirSync(join(repo, '.cells'), { recursive: true });

      writeFileSync(join(repo, 'src', 'a.ts'), `export const x = 1;\n`);
      writeFileSync(join(repo, '.cells', 'config.toml'), `code-dirs = ["src"]\n`);
      // The cell a requires b, but nothing imports b. The requirement is stale only and must NOT fail the gate.
      writeFileSync(join(repo, '.cells', 'a.cell.toml'), `name = "a"\npurpose = "p"\nprovides = ["x"]\nrequires = ["b"]\n`);
      writeFileSync(join(repo, '.cells', 'b.cell.toml'), `name = "b"\npurpose = "p"\nprovides = []\nrequires = []\n`);
      writeFileSync(join(repo, '.cells', 'ownership.toml'), `[a]\nfiles = ["src/a.ts"]\n`);

      const res = spawnSync(`node`, [cellsBin, 'crossings'], { cwd: repo, encoding: 'utf8' });
      expect(res.status).toBe(0);
      expect(res.stderr).toContain('(info) 1 stale require');
      expect(res.stderr).not.toContain('Undeclared');
    });
  });
});

describe('health --summary grouping', () => {
  it('collapses per-entry unresolved into per-file groups, sorted desc, with a representative specifier', () => {
    const lines = groupUnresolved([
      { fromFile: 'a/opencl.cpp', import: 'ggml-kernels.cl.h' },
      { fromFile: 'a/opencl.cpp', import: 'ggml-shaders.cl.h' },
      { fromFile: 'a/opencl.cpp', import: 'ggml-wgsl.cl.h' },
      { fromFile: 'b/kai.cpp', import: 'kai_matmul_x.h' },
      { fromFile: 'b/kai.cpp', import: 'kai_matmul_y.h' },
      { fromFile: 'c/solo.cpp', import: 'stdint.h' },
    ]);
    expect(lines).toEqual(['a/opencl.cpp: 3 unresolved (e.g. "ggml-kernels.cl.h")', 'b/kai.cpp: 2 unresolved (e.g. "kai_matmul_x.h")', 'c/solo.cpp: 1 unresolved (e.g. "stdint.h")']);
  });
});

describe('cells health — unassigned code files fail the gate', () => {
  let repo: string;
  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  function setup(): string {
    const dir = mkdtempSync(join(tmpdir(), 'cells-unassigned-'));
    mkdirSync(join(dir, 'src', 'core'), { recursive: true });
    mkdirSync(join(dir, 'src', 'fixtures', 'deep'), { recursive: true });
    mkdirSync(join(dir, '.cells'), { recursive: true });
    writeFileSync(join(dir, 'src', 'core', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'src', 'core', 'b.ts'), 'export const b = 1;\n');
    writeFileSync(join(dir, 'src', 'fixtures', 'deep', 'f.ts'), 'export const f = 1;\n');
    writeFileSync(join(dir, '.cells', 'config.toml'), 'code-dirs = ["src"]\n');
    writeFileSync(join(dir, '.cells', 'core.cell.toml'), 'name = "core"\npurpose = "p"\nprovides = []\nrequires = []\n');
    writeFileSync(join(dir, '.cells', 'ownership.toml'), '[core]\nfiles = ["src/core/a.ts"]\n');
    return dir;
  }

  it('exits 1 and prints one runnable assign line per suggested cell, plus a create-a-cell line for a new folder', () => {
    repo = setup();
    const res = spawnSync('node', [cellsBin, 'health'], { cwd: repo, encoding: 'utf8' });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('✗ validate       (2 violations: 2 unassigned file(s))');
    expect(res.stdout).toContain('  cells assign core src/core/b.ts');
    // src/fixtures sits inside owned code (src/), so it reads as a new module, never "ignore it".
    expect(res.stdout).toContain('1 file(s) under src/fixtures/deep/ are in no cell — create one: `cells assign deep src/fixtures/deep/f.ts`');
    expect(res.stdout).not.toContain('.cells/ignore`');
    expect(res.stdout).not.toContain('cells validate');
  });

  it('running the printed advice turns the gate green', () => {
    repo = setup();
    execSync(`node ${cellsBin} assign core src/core/b.ts`, { cwd: repo, encoding: 'utf8' });
    writeFileSync(join(repo, '.cells', 'ignore'), '/src/fixtures/\n');
    expect(spawnSync('node', [cellsBin, 'health'], { cwd: repo, encoding: 'utf8' }).status).toBe(0);
  });

  it('plan --apply prints the advice for the files no unit claims', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cells-plan-hints-'));
    repo = dir;
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'tool.ts'), 'export const t = 1;\n');
    execSync(`node ${cellsBin} init`, { cwd: dir, encoding: 'utf8' });
    const out = execSync(`node ${cellsBin} plan --apply`, { cwd: dir, encoding: 'utf8' });
    expect(out).toContain('Unassigned files — run these, or add the paths to .cells/ignore:');
    expect(out).toContain('tool.ts — no clear owner');
  });

  it('--summary collapses the unassigned files per directory', () => {
    repo = setup();
    const out = spawnSync('node', [cellsBin, 'health', '--summary'], { cwd: repo, encoding: 'utf8' }).stdout;
    expect(out).toContain('  src/core/: 1 unassigned');
    expect(out).toContain('  src/fixtures/deep/: 1 unassigned');
  });
});
