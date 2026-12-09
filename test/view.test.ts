import { describe, expect, it } from 'vitest';
import type { CellMetrics, Crossing } from '../src/crossings.js';
import type { Cell } from '../src/declaration.js';
import type { CellSize } from '../src/payload.js';
import { type CellShowContext, formatCellList, formatCellShow, formatHealthReport, formatSizeReport, formatUnassignedHints } from '../src/view.js';

const decls: Record<string, Cell> = {
  declaration: {
    name: 'declaration',
    purpose: 'parse',
    provides: ['parseCell'],
    requires: [],
  },
  cli: {
    name: 'cli',
    purpose: 'wire',
    provides: ['main'],
    requires: ['declaration'],
  },
};
const sizes: Record<string, CellSize> = {
  declaration: { files: 1, chars: 400, tokens: 100 },
  cli: { files: 2, chars: 800, tokens: 200 },
};
const listMetrics: Record<string, CellMetrics> = {
  declaration: { fanIn: 1, fanOut: 0, instability: 0 }, // The cli cell depends on declaration.
  cli: { fanIn: 0, fanOut: 1, instability: 1 }, // The cell depends on declaration.
};

describe('formatCellList', () => {
  it('lists each cell with file count, size, its requires, and fan-in/fan-out', () => {
    const out = formatCellList(decls, sizes, listMetrics, []);
    expect(out).toContain('declaration');
    expect(out).toContain('cli');
    expect(out).toMatch(/cli\s+2 files/); // The cli cell owns 2 files. The check pins the row shape and not a pattern across strings.
    expect(out).toMatch(/cli[\s\S]*→ declaration/); // The arrow pins the requires column and cannot reach into the next row.
    expect(out).toContain('1/0'); // declaration has fan-in 1 and fan-out 0.
    expect(out).toContain('0/1'); // cli has fan-in 0 and fan-out 1.
  });

  it('reports the orphan count and lists unowned files', () => {
    const out = formatCellList(decls, sizes, listMetrics, ['src/orphan.ts', 'examples/demo.ts']);
    expect(out).toContain('2 unassigned');
    expect(out).toContain('src/orphan.ts');
    expect(out).toContain('examples/demo.ts');
  });

  it('flags orphan import magnets (imported-by count on the adoption queue)', () => {
    const out = formatCellList(decls, sizes, listMetrics, ['src/orphan.ts', 'src/quiet.ts'], undefined, new Map([['src/orphan.ts', 7]]));
    expect(out).toContain('src/orphan.ts — imported by 7 files');
    expect(out).toContain('src/quiet.ts'); // There is no count, so the line is plain.
    expect(out).not.toContain('src/quiet.ts —');
  });

  it('caps the unowned dump at 20 files with a count hint (orphan flood)', () => {
    const many = Array.from({ length: 30 }, (_, i) => `src/loose_${i}.ts`);
    const out = formatCellList(decls, sizes, listMetrics, many);
    expect(out).toContain('30 unassigned');
    expect(out).toContain('src/loose_0.ts');
    expect(out).not.toContain('src/loose_29.ts'); // The cut at 20 is lexicographic.
    expect(out).toContain('and 10 more');
  });

  it('shapes the truncated orphan tail by top dirs', () => {
    const many = Array.from({ length: 30 }, (_, i) => `web/src/${i}.ts`);
    const out = formatCellList(decls, sizes, listMetrics, many);
    expect(out).toContain('and 10 more (web/src: 10)');
    // The directories are mixed and sorted by count, from high to low.
    const mixed = [...Array.from({ length: 10 }, (_, i) => `web/src/${i}.ts`), ...Array.from({ length: 25 }, (_, i) => `scripts/${i}.py`), ...Array.from({ length: 3 }, (_, i) => `top_${i}.ts`)];
    const out2 = formatCellList(decls, sizes, listMetrics, mixed);
    expect(out2).toContain('and 18 more (web/src: 10, scripts: 5, (root): 3)');
  });

  it('renders a per-cell health smell line under the row (list --verbose)', () => {
    const smells = {
      cli: { pct: 1.1, staleProvides: 2, unreadProvides: 1, unresolved: 3 },
      declaration: { pct: 0.2, staleProvides: 0, unreadProvides: 0, unresolved: 0 },
    };
    const out = formatCellList(decls, sizes, listMetrics, [], smells);
    expect(out).toContain('⚠ 110% size · 2 stale provides · 1 unread provide · 3 unresolved imports');
    // The smell line is directly below the row of its cell.
    const lines = out.split('\n');
    const cliIdx = lines.findIndex((l) => l.startsWith('  cli '));
    const declIdx = lines.findIndex((l) => l.startsWith('  declaration '));
    expect(lines[cliIdx + 1]).toContain('⚠');
    // A cell with no signal still shows its size line, because verbose gives the full detail.
    // It shows nothing else.
    expect(lines[declIdx + 1]).toContain('20% size');
    expect(lines[declIdx + 1]).not.toContain('stale provides');
    // Without a smells map, there are no smell lines.
    expect(formatCellList(decls, sizes, listMetrics, [])).not.toContain('⚠');
  });

  it('reports zero orphans cleanly', () => {
    expect(formatCellList(decls, sizes, listMetrics, [])).toContain('0 unassigned');
  });
});

describe('formatCellShow', () => {
  const cell: Cell = {
    name: 'validate',
    purpose: 'check partition integrity',
    provides: ['validatePartition'],
    requires: ['ownership', 'declaration'],
  };
  const owned = ['src/validate.ts', 'test/validate.test.ts'];
  const ownedWithTokens = owned.map((file) => ({ file, tokens: 42 }));
  const out: Crossing[] = [
    {
      fromCell: 'validate',
      toCell: 'ownership',
      fromFile: 'src/validate.ts',
      toFile: 'src/ownership.ts',
      import: './ownership',
    },
    {
      fromCell: 'validate',
      toCell: 'declaration',
      fromFile: 'src/validate.ts',
      toFile: 'src/declaration.ts',
      import: './declaration',
    },
  ];
  const inc: Crossing[] = [
    {
      fromCell: 'cli',
      toCell: 'validate',
      fromFile: 'src/cli.ts',
      toFile: 'src/validate.ts',
      import: './validate',
    },
  ];
  const size: CellSize = { files: 2, chars: 640, tokens: 160 };
  // Out: validate -> ownership and declaration, so fanOut is 2. In: cli -> validate, so fanIn
  // is 1. Therefore I is 2/3, about 0.67.
  const metrics: CellMetrics = { fanIn: 1, fanOut: 2, instability: 2 / 3 };
  const ctx: CellShowContext = { cell, owned: ownedWithTokens, out, inc, size, metrics, dead: [], coChange: [], staleProvides: [], unreadProvides: [], unresolved: [] };
  const out2 = formatCellShow(ctx);

  it('lists dead-at-boundary files and change-coupled partners when present', () => {
    const dead = ['src/validate.ts'];
    const coChange = [{ cell: 'ownership', count: 12, window: 200, jaccard: 0.31, explained: false }];
    const rendered = formatCellShow({ ...ctx, dead, coChange });
    expect(rendered).toContain('no other cell imports (static view — check for entry points before deleting):');
    expect(rendered).toContain('  src/validate.ts');
    expect(rendered).toContain("change-coupled cells in git history (200 analyzed commits — logical coupling imports can't see):");
    expect(rendered).toContain('  ⚠ ownership — unexplained, no import edge (12/200, 31%)');
  });

  it('marks an explained change partner (has import edge) without the warning mark', () => {
    const coChange = [{ cell: 'ownership', count: 30, window: 200, jaccard: 0.15, explained: true }];
    const rendered = formatCellShow({ ...ctx, coChange });
    expect(rendered).toContain('  ownership — explained, has import edge (30/200, 15%)');
    expect(rendered).not.toContain('⚠ ownership');
  });

  it("lists the cell's unresolved imports when present (structure fact, not a nudge)", () => {
    const rendered = formatCellShow({ ...ctx, unresolved: ['parseX', 'parseY'] });
    expect(rendered).toContain(
      'unresolved imports that look local (2) — no matching owned file; a broken specifier, a module-root mismatch, an external package sharing a local dir name, or a code dir excluded by the census skip-list (build/dist/…):',
    );
    expect(rendered).toContain('  parseX');
    expect(rendered).toContain('  parseY');
    // The section is absent when there is nothing to report.
    const clean = formatCellShow(ctx);
    expect(clean).not.toContain('unresolved imports that look local');
  });

  it('omits the dead/co-change sections when empty', () => {
    const rendered = formatCellShow(ctx);
    expect(rendered).not.toContain('no other cell imports');
    expect(rendered).not.toContain('co-changes');
  });

  it('shows the declaration (purpose, provides, requires)', () => {
    expect(out2).toContain('cell: validate');
    expect(out2).toContain('check partition integrity');
    expect(out2).toContain('validatePartition');
    expect(out2).toContain('ownership');
    expect(out2).toContain('declaration');
  });

  it('lists owned files with per-file token counts', () => {
    expect(out2).toContain('src/validate.ts');
    expect(out2).toContain('test/validate.test.ts');
    expect(out2).toMatch(/src\/validate\.ts\s+\(~42 tok\)/);
    expect(out2).toMatch(/test\/validate\.test\.ts\s+\(~42 tok\)/);
  });

  it('lists imports (out) and imported-by (in) crossings', () => {
    // Out: validate -> ownership, with the file edge.
    expect(out2).toMatch(/→ ownership[\s\S]*src\/validate\.ts → src\/ownership\.ts/);
    // In: cli -> validate.
    expect(out2).toMatch(/← cli[\s\S]*src\/cli\.ts → src\/validate\.ts/);
  });

  it('shows dependency metrics (fan-in/fan-out/instability)', () => {
    expect(out2).toContain('fan-in 1');
    expect(out2).toContain('fan-out 2');
    expect(out2).toContain('instability 0.67');
  });

  it('shows the layer when set; omits the line when layerless', () => {
    const layered = formatCellShow({ ...ctx, cell: { ...cell, layer: 1 } });
    expect(layered).toContain('layer: 1');
    expect(out2).not.toMatch(/^layer:/m); // The cell fixture (validate) has no layer.
  });

  it('shows signatures when present, one per line below provides', () => {
    const signed: Cell = {
      ...cell,
      signatures: ['parseCell(raw: string): Cell', 'serializeCell(cell: Cell): string'],
    };
    const out3 = formatCellShow({ ...ctx, cell: signed });
    expect(out3).toContain('\u2022 parseCell(raw: string): Cell');
    expect(out3).toContain('\u2022 serializeCell(cell: Cell): string');
    // The signatures line comes after provides and before requires.
    expect(out3).toMatch(/validatePartition[\s\S]*\u2022 parseCell[\s\S]*requires:/);
  });

  it('shows test files when the cell declares them', () => {
    const withTests: Cell = { ...cell, tests: ['test/validate.test.ts'] };
    const out4 = formatCellShow({ ...ctx, cell: withTests });
    expect(out4).toContain('tests (1 file):');
    expect(out4).toContain('test/validate.test.ts');
  });

  it('aggregates imported-by edges by cell when count exceeds the threshold', () => {
    // There are 10 inbound edges: 6 from placement and 4 from infra. They collapse to
    // placement×6 and infra×4.
    const manyIn: Crossing[] = [];
    for (let i = 0; i < 6; i++) manyIn.push({ fromCell: 'placement', toCell: 'validate', fromFile: `src/p${i}.ts`, toFile: 'src/validate.ts', import: './v' });
    for (let i = 0; i < 4; i++) manyIn.push({ fromCell: 'infra', toCell: 'validate', fromFile: `src/i${i}.ts`, toFile: 'src/validate.ts', import: './v' });
    const out5 = formatCellShow({ ...ctx, inc: manyIn, metrics: { ...metrics, fanIn: 10 } });
    expect(out5).toContain('imported by (10):');
    expect(out5).toContain('placement×6, infra×4');
    expect(out5).toContain('--verbose for per-file detail');
    expect(out5).not.toContain('src/p0.ts'); // The raw detail is hidden.
  });

  it('--verbose shows raw per-file edges even past the threshold', () => {
    const manyIn: Crossing[] = [];
    for (let i = 0; i < 9; i++) manyIn.push({ fromCell: 'placement', toCell: 'validate', fromFile: `src/p${i}.ts`, toFile: 'src/validate.ts', import: './v' });
    const out5 = formatCellShow({ ...ctx, inc: manyIn, metrics: { ...metrics, fanIn: 9 } }, true);
    expect(out5).toContain('← placement   (src/p0.ts → src/validate.ts)');
    expect(out5).not.toContain('placement×9');
  });
});

describe('formatSizeReport', () => {
  const sz = (tokens: number) => ({ files: 1, chars: tokens * 4, tokens });

  it('ranks cells by payload (biggest first), shows a bar, flags over-ceiling', () => {
    const entries = [
      { name: 'small', size: { files: 1, chars: 400, tokens: 100 } },
      { name: 'big', size: { files: 5, chars: 96000, tokens: 24000 } },
    ];
    const out = formatSizeReport(entries, 16000);
    expect(out).toMatch(/big[\s\S]*small/); // The ranking puts the biggest cell first.
    expect(out).toContain('16000'); // The output shows the ceiling.
    expect(out).toMatch(/big[^\n]*⚠/); // The over-ceiling mark is on the row of big and only on that row.
    expect(out).not.toMatch(/small[^\n]*⚠/);
  });

  it('caps a huge over-ceiling list (transformers: 502/1103) with a count', () => {
    const entries = [];
    for (let i = 0; i < 25; i++) entries.push({ name: `c${i}`, size: sz(20000 + i) });
    const out = formatSizeReport(entries, 16000);
    expect(out).toContain('and 5 more');
    expect(out).toContain('still over ceiling');
    expect(out).toContain('25 cell(s) over ceiling');
    const rows = out.split('\n').filter((l) => /\[█/.test(l));
    expect(rows.length).toBe(20); // Only the capped rows appear.
  });

  it('reports all-clear when nothing exceeds the ceiling', () => {
    const entries = [{ name: 'a', size: { files: 1, chars: 400, tokens: 100 } }];
    const out = formatSizeReport(entries, 16000);
    expect(out).toContain('within ceiling');
    expect(out).not.toContain('⚠');
  });

  it('per-cell ceiling overrides the global for that cell only (flagged if over; value shown)', () => {
    const entries = [
      { name: 'big-by-design', size: sz(30000), ceiling: 40000 }, // over global, under own
      { name: 'drifted', size: sz(45000), ceiling: 40000 }, // over own too
    ];
    const out = formatSizeReport(entries, 16000);
    expect(out).toContain('some cells override');
    expect(out).toContain('(ceiling 40000)');
    // big-by-design is under its own ceiling, so it has no mark. drifted is over its ceiling,
    // so it has the mark.
    const lines = out.split('\n');
    expect(lines.find((l) => l.includes('big-by-design'))).not.toContain('⚠');
    expect(lines.find((l) => l.includes('drifted'))).toContain('⚠');
    expect(out).toContain('1 cell(s) over ceiling');
  });

  it('flags a cell that exceeds its own declared ceiling (ceiling is a budget, not a mute)', () => {
    const entries = [{ name: 'x', size: sz(9000), ceiling: 5000 }];
    const out = formatSizeReport(entries, 16000);
    expect(out).toContain('x');
    expect(out).toContain('(ceiling 5000) ⚠ over ceiling');
    expect(out).toContain('1 cell(s) over ceiling');
  });

  it('lists peel candidates (size↓ + fan-in↑) under an over-ceiling cell', () => {
    const entries = [
      {
        name: 'fat',
        size: { files: 2, chars: 96000, tokens: 24000 },
        peel: [
          { file: 'src/leaf.ts', tokens: 508, fanIn: 0 },
          { file: 'src/hub.ts', tokens: 308, fanIn: 1 },
        ],
      },
    ];
    const out = formatSizeReport(entries, 16000);
    expect(out).toContain('peel candidates');
    expect(out).toContain('src/leaf.ts (508 tok, 0 importers)');
    expect(out).toContain('src/hub.ts (308 tok, 1 importer)'); // The singular form "importer" applies to fanIn 1.
  });

  it('omits peel candidates when not provided (within-ceiling cells)', () => {
    const entries = [{ name: 'a', size: { files: 1, chars: 400, tokens: 100 } }];
    expect(formatSizeReport(entries, 16000)).not.toContain('peel candidates');
  });
});

describe('formatHealthReport', () => {
  const clear = {
    cellCount: 3,
    fileCount: 10,
    unassignedCount: 0,
    unassignedLines: [],
    crossingCount: 5,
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
    maxPercent: 0.4,
    uncoveredExts: [],
    unresolvedCount: 0,
    unresolvedDetails: [],
    grammarResults: [{ lang: 'python', ok: true }],
  };

  it('all-clear: all ✓, "All checks passed"', () => {
    const report = formatHealthReport(clear, false, true);
    expect(report).toContain('✓ validate');
    expect(report).toContain('✓ crossings');
    expect(report).toContain('✓ grammars');
    expect(report).toContain('✓ structure');
    expect(report).toContain('✓ size');
    expect(report).toContain('All checks passed');
  });

  it('renders the elapsed time on the gate line when provided', () => {
    const report = formatHealthReport({ ...clear, elapsedSec: 1.234 }, false, true);
    expect(report).toContain('All checks passed.  (1.2s)');
    expect(report).toContain('health: 1.2s'); // The tail is machine-parseable.
    const plain = formatHealthReport(clear, false, true);
    expect(plain).not.toMatch(/\(\d+\.\ds\)/);
    expect(plain).not.toContain('health: ');
  });

  it('failed verdict renders ✗ crossings, "Gate failed", drill hint', () => {
    const report = formatHealthReport({ ...clear, undeclaredCount: 2 }, false, false);
    expect(report).toContain('✗ crossings');
    expect(report).toContain('Gate failed');
    expect(report).toContain('`cells crossings`'); // The hint for the next command.
  });

  it('--verbose names undeclared edges inline and drops the crossings drill hint', () => {
    const report = formatHealthReport({ ...clear, undeclaredCount: 1, undeclaredEdges: ["b imports a (src/b.ts → src/a.ts) but doesn't require it"] }, true, false);
    expect(report).toContain('b imports a (src/b.ts → src/a.ts)');
    expect(report).not.toContain('`cells crossings`');
    // The terse default names nothing.
    const terse = formatHealthReport({ ...clear, undeclaredCount: 1, undeclaredEdges: ['b imports a'] }, false, false);
    expect(terse).not.toContain('b imports a');
  });

  it('size warning renders ⚠ + "Gate passed with warning" under a passing verdict', () => {
    const report = formatHealthReport({ ...clear, maxPercent: 1.17 }, false, true);
    expect(report).toContain('⚠ size');
    expect(report).toContain('over ceiling');
    expect(report).toContain('Gate passed with 1 warning(s)');
    expect(report).not.toContain('All checks passed');
  });

  it('renders stale requires as an info section (not a gate failure)', () => {
    const report = formatHealthReport({ ...clear, staleCount: 1, staleEdges: ['a → b'] }, false, true);
    expect(report).toContain('(info) 1 stale require(s)');
    expect(report).toContain('a → b');
  });
});

describe('formatUnassignedHints', () => {
  it('one runnable line per hint, paths with spaces quoted, ignore lines anchored', () => {
    const lines = formatUnassignedHints([
      { kind: 'assign', cell: 'core', files: ['src/core/a.ts', 'src/core/my file.ts'] },
      { kind: 'ignore', dir: 'test/fixtures', files: ['test/fixtures/x.ts', 'test/fixtures/y.ts'] },
      { kind: 'new', dir: 'src/billing', name: null, files: ['src/billing/a.ts'] },
      { kind: 'none', files: ['setup.ts'] },
    ]);
    expect(lines).toEqual([
      "cells assign core src/core/a.ts 'src/core/my file.ts'",
      '2 file(s) under test/fixtures/ have no owner nearby — assign them, or add `/test/fixtures/` to .cells/ignore',
      '1 file(s) under src/billing/ are in no cell — create one: `cells assign <name> src/billing/a.ts`',
      'setup.ts — no clear owner: `cells assign <cell> setup.ts`, or add it to .cells/ignore',
    ]);
  });

  it('caps the lines and points at health --verbose', () => {
    const lines = formatUnassignedHints([{ kind: 'none', files: ['a.ts', 'b.ts', 'c.ts'] }], 2);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('…and 1 more line(s) — `cells health --verbose` lists all');
  });
});
