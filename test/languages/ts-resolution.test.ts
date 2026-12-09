import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResolveCtx } from '../../src/languages/tree-sitter.js';
import { factsOf, resolveOne } from '../../src/languages/ts-resolution.js';

/**
 * Direct tests for the resolution core of TypeScript. There is no parser and no WASM. Each
 * test gives a specifier, a fixture repository on disk, and a `ResolveCtx` over the census of
 * the fixture. These are the resolution semantics that the external import-graph oracles
 * judge, and the tests exercise them at the decision point.
 */

let tmp: string | null = null;
afterEach(() => {
  if (tmp) {
    rmSync(tmp, { recursive: true, force: true });
    tmp = null;
  }
});

/** Write a fixture repository and return a `ResolveCtx` over the given census files. */
function fixture(files: string[], extra?: Record<string, string>): { ctx: ResolveCtx; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ts-res-'));
  tmp = dir;
  const write = (rel: string, content: string): void => {
    const p = join(dir, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, content);
  };
  for (const f of files) write(f, '');
  for (const [f, c] of Object.entries(extra ?? {})) write(f, c);
  const ctx: ResolveCtx = {
    files: new Set(files),
    moduleToFile: new Map(files.map((f) => [f, f])),
    moduleCandidates: new Map(files.map((f) => [f, [f]])),
    crateNames: new Set(),
    reexports: new Map(),
    externalReexports: new Map(),
    baseDir: dir,
    codeDirs: ['.'],
    memo: new Map(),
  };
  return { ctx, dir };
}

const resolve = (spec: string, from: string, ctx: ResolveCtx) => resolveOne(spec, from, ctx, factsOf(ctx));

describe('relative specifiers', () => {
  it('extension probing: ./b lands on b.ts', () => {
    const { ctx } = fixture(['src/a.ts', 'src/b.ts']);
    expect(resolve('./b', 'src/a.ts', ctx)).toEqual({ toFile: 'src/b.ts', local: true });
  });

  it('NodeNext remap: ./b.js lands on the b.ts source', () => {
    const { ctx } = fixture(['src/a.ts', 'src/b.ts']);
    expect(resolve('./b.js', 'src/a.ts', ctx)).toEqual({ toFile: 'src/b.ts', local: true });
  });

  it('directory index: ./util lands on util/index.ts', () => {
    const { ctx } = fixture(['src/a.ts', 'src/util/index.ts']);
    expect(resolve('./util', 'src/a.ts', ctx)).toEqual({ toFile: 'src/util/index.ts', local: true });
  });

  it('dist→src remap: a dist-relative import lands on the source tree', () => {
    const { ctx } = fixture(['dist/a.ts', 'src/x.ts']);
    expect(resolve('./x', 'dist/a.ts', ctx)).toEqual({ toFile: 'src/x.ts', local: true });
  });

  it('a missing relative is a broken local (flagged), not silent', () => {
    const { ctx } = fixture(['src/a.ts']);
    expect(resolve('./gone', 'src/a.ts', ctx)).toEqual({ toFile: null, local: true });
  });

  it('vite query suffix strips for resolution: ./worker?worker lands on worker.ts', () => {
    const { ctx } = fixture(['src/a.ts', 'src/worker.ts']);
    expect(resolve('./worker?worker&url', 'src/a.ts', ctx)).toEqual({ toFile: 'src/worker.ts', local: true });
  });

  it('existing non-code target (json) resolves — the importer gates it on the census', () => {
    const { ctx } = fixture(['src/a.ts', 'src/data.json']);
    expect(resolve('./data.json', 'src/a.ts', ctx)).toEqual({ toFile: 'src/data.json', local: true });
  });
});

describe('tsconfig paths aliases', () => {
  it('wildcard alias: @/util via paths {"@/*": ["src/*"]}', () => {
    const { ctx } = fixture(['src/app.ts', 'src/util.ts'], { 'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}' });
    expect(resolve('@/util', 'src/app.ts', ctx)).toEqual({ toFile: 'src/util.ts', local: true });
  });

  it('exact alias: @lib maps to one file', () => {
    const { ctx } = fixture(['src/app.ts', 'src/lib.ts'], { 'tsconfig.json': '{"compilerOptions":{"paths":{"@lib":["src/lib.ts"]}}}' });
    expect(resolve('@lib', 'src/app.ts', ctx)).toEqual({ toFile: 'src/lib.ts', local: true });
  });

  it('mapped-but-missing target is a broken local (flagged)', () => {
    const { ctx } = fixture(['src/app.ts'], { 'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}' });
    expect(resolve('@/gone', 'src/app.ts', ctx)).toEqual({ toFile: null, local: true });
  });

  it('catch-all alias that misses falls through to external (never flags a package)', () => {
    const { ctx } = fixture(['src/app.ts'], { 'tsconfig.json': '{"compilerOptions":{"paths":{"@*":["src/*"]}}}' });
    expect(resolve('@icons-pack/x', 'src/app.ts', ctx)).toEqual({ toFile: null, local: false });
  });

  it('same-dir extends (./tsconfig.base.json) resolves instead of recursing forever', () => {
    const { ctx } = fixture(['src/app.ts', 'src/util.ts'], {
      'tsconfig.json': '{"extends":"./tsconfig.base.json","compilerOptions":{"paths":{"@/*":["src/*"]}}}',
      'tsconfig.base.json': '{"compilerOptions":{"baseUrl":"."}}',
    });
    expect(resolve('@/util', 'src/app.ts', ctx)).toEqual({ toFile: 'src/util.ts', local: true });
  });

  it('parent-dir extends (../../tsconfig.json) carries the root aliases into a package', () => {
    const files = ['packages/a/src/app.ts', 'src/util.ts'];
    const { ctx } = fixture(files, {
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
      'packages/a/tsconfig.json': '{"extends":"../../tsconfig.json"}',
    });
    // An inherited target stays relative to the config that DECLARED it, which is the root. This is the tsc rule: `@/*` maps to `src/*` at the repository root.
    expect(resolve('@/util', 'packages/a/src/app.ts', ctx)).toEqual({ toFile: 'src/util.ts', local: true });
  });

  it('nearest config wins: a nested project shadows the root alias', () => {
    const files = ['packages/a/src/app.ts', 'packages/a/src/util.ts', 'src/root-util.ts'];
    const { ctx } = fixture(files, {
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
      'packages/a/tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
    });
    // The root alias would land on `src/util.ts`, because that path is relative to the root. The target of the nested config is relative to ITS directory, so it gives `packages/a/src/util.ts`.
    expect(resolve('@/util', 'packages/a/src/app.ts', ctx)).toEqual({ toFile: 'packages/a/src/util.ts', local: true });
  });

  it('a nested tsconfig WITHOUT paths terminates the walk — root aliases must NOT apply', () => {
    // Before the fix, the root `@/*` applied and created a FABRICATED edge to `src/util.ts` (cross-project contamination). After the fix, the nested config owns the file and has no alias map, so `@/util` is an honestly flagged broken local import (the L507 convention), and never a false edge.
    const files = ['packages/a/src/app.ts', 'src/util.ts'];
    const { ctx } = fixture(files, {
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
      'packages/a/tsconfig.json': '{"compilerOptions":{}}',
    });
    const r = resolve('@/util', 'packages/a/src/app.ts', ctx);
    expect(r.toFile).toBe(null); // NOT `src/util.ts`, because the root alias must not reach in
    expect(r.local).toBe(true); // an unmapped `@/` stays a flagged broken local import
  });

  it('jsonc tolerance: comments + trailing commas parse', () => {
    const { ctx } = fixture(['src/app.ts', 'src/util.ts'], { 'tsconfig.json': '{\n  // path aliases\n  "compilerOptions": {\n    "paths": {"@/*": ["src/*"],},},\n}' });
    expect(resolve('@/util', 'src/app.ts', ctx)).toEqual({ toFile: 'src/util.ts', local: true });
  });
});

describe('workspace package map', () => {
  const pkgJson = '{"name":"a","exports":{"./sub":"./src/sub.ts","./features/*":"./src/features/*.ts"}}';

  it('exports exact subpath: a/sub → packages/a/src/sub.ts', () => {
    const { ctx } = fixture(['packages/a/src/sub.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/*","apps/*"]}',
      'packages/a/package.json': pkgJson,
    });
    expect(resolve('a/sub', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/a/src/sub.ts', local: true });
  });

  it('exports wildcard: a/features/x → packages/a/src/features/x.ts', () => {
    const { ctx } = fixture(['packages/a/src/features/x.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/*","apps/*"]}',
      'packages/a/package.json': pkgJson,
    });
    expect(resolve('a/features/x', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/a/src/features/x.ts', local: true });
  });

  it('no exports: a/rest resolves <pkgdir>/rest (Node semantics)', () => {
    const { ctx } = fixture(['packages/a/rest.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/*","apps/*"]}',
      'packages/a/package.json': '{"name":"a"}',
    });
    expect(resolve('a/rest', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/a/rest.ts', local: true });
  });

  it('`**` glob matches any depth — a nested member package enters the map', () => {
    // A `packages/**` glob with a member at `packages/a/b` (depth 2). The chained split and join translation turned `.*` into `.[^/]*`, which matches one level only, so the package silently stayed external.
    const { ctx } = fixture(['packages/a/b/x.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/**"]}',
      'packages/a/b/package.json': '{"name":"b"}',
    });
    expect(resolve('b/x', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/a/b/x.ts', local: true });
  });

  it('`*` stays single-level: a package two dirs deep is NOT a member of packages/*', () => {
    const { ctx } = fixture(['packages/a/b/x.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/*"]}',
      'packages/a/b/package.json': '{"name":"b"}',
    });
    expect(resolve('b/x', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: null, local: false });
  });

  it('glob metacharacters in a workspace path are escaped — a literal dot must not act as a wildcard', () => {
    // The glob `packages/v1.2/*` must match ONLY `packages/v1.2/...`. If the `.` were translated as a regex wildcard, the decoy `packages/v1x2/...` would enter the map too, or hijack the name.
    const { ctx } = fixture(['packages/v1.2/app/x.ts', 'packages/v1x2/other/y.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/v1.2/*"]}',
      'packages/v1.2/app/package.json': '{"name":"app"}',
      'packages/v1x2/other/package.json': '{"name":"other"}',
    });
    expect(resolve('app/x', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/v1.2/app/x.ts', local: true });
    expect(resolve('other/y', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: null, local: false }); // The decoy is not a member.
  });

  it('dist entry remaps to source: a resolves via dist/index.js → src/index.ts', () => {
    const { ctx } = fixture(['packages/a/src/index.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/*","apps/*"]}',
      'packages/a/package.json': '{"name":"a","main":"dist/index.js"}',
    });
    expect(resolve('a', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/a/src/index.ts', local: true });
  });

  it('known package, broken subpath → flagged local; unknown package → silent external', () => {
    const { ctx } = fixture(['packages/a/src/index.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["packages/*","apps/*"]}',
      'packages/a/package.json': '{"name":"a"}',
    });
    expect(resolve('a/missing', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: null, local: true });
    expect(resolve('react', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: null, local: false });
    expect(resolve('node:fs', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: null, local: false });
  });

  it('non-workspace nested package.json is NOT a local package (no node_modules link)', () => {
    const { ctx } = fixture(['examples/standalone/src/index.ts', 'apps/web/src/index.ts'], {
      'package.json': '{"workspaces":["apps/*"]}',
      'examples/standalone/package.json': '{"name":"standalone"}',
    });
    expect(resolve('standalone', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: null, local: false });
  });

  it('no workspace config at all — nested package.json still NOT local', () => {
    const { ctx } = fixture(['legacy/src/index.ts', 'src/app.ts'], {
      'package.json': '{"name":"root"}', // There is no `workspaces` field.
      'legacy/package.json': '{"name":"legacy"}',
    });
    expect(resolve('legacy', 'src/app.ts', ctx)).toEqual({ toFile: null, local: false });
  });

  it('pnpm-workspace.yaml globs work as the workspace root', () => {
    const { ctx } = fixture(['packages/a/src/index.ts', 'apps/web/src/index.ts'], {
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n  - apps/*\n',
      'packages/a/package.json': '{"name":"a"}',
    });
    expect(resolve('a', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/a/src/index.ts', local: true });
  });

  it('QUOTED yaml globs (the pnpm convention) match too — a quoted glob matched nothing and silently emptied the whole package map', () => {
    const { ctx } = fixture(['packages/a/src/index.ts', 'apps/web/src/index.ts'], {
      'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - 'apps/*'\n",
      'packages/a/package.json': '{"name":"a"}',
    });
    expect(resolve('a', 'apps/web/src/index.ts', ctx)).toEqual({ toFile: 'packages/a/src/index.ts', local: true });
  });
});

describe('external classification', () => {
  it('unmapped alias-style prefixes look local (broken config evidence)', () => {
    const { ctx } = fixture(['src/app.ts']);
    expect(resolve('@/x', 'src/app.ts', ctx)).toEqual({ toFile: null, local: true });
    expect(resolve('~/x', 'src/app.ts', ctx)).toEqual({ toFile: null, local: true });
    expect(resolve('#/x', 'src/app.ts', ctx)).toEqual({ toFile: null, local: true });
  });

  it('scoped external package with a slash stays silent', () => {
    const { ctx } = fixture(['src/app.ts']);
    expect(resolve('@scope/pkg/sub', 'src/app.ts', ctx)).toEqual({ toFile: null, local: false });
  });
});

describe('exports conditions and patterns', () => {
  const ws = (exportsField: unknown) => ({
    'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
    'packages/ui/package.json': JSON.stringify({ name: '@acme/ui', exports: exportsField }),
  });

  it('a types-first export with no build resolves to the source (dist/index.d.ts → src/index.ts)', () => {
    const { ctx } = fixture(['src/main.ts', 'packages/ui/src/index.ts'], ws({ '.': { types: './dist/index.d.ts', import: './dist/index.js' } }));
    expect(resolve('@acme/ui', 'src/main.ts', ctx)).toEqual({ toFile: 'packages/ui/src/index.ts', local: true });
  });

  it('a fallback array is walked in order', () => {
    const { ctx } = fixture(['src/main.ts', 'packages/ui/src/b.ts'], ws({ '.': ['./src/missing.ts', './src/b.ts'] }));
    expect(resolve('@acme/ui', 'src/main.ts', ctx)).toEqual({ toFile: 'packages/ui/src/b.ts', local: true });
  });

  it('the most specific pattern wins, and text after the * must match', () => {
    const { ctx } = fixture(['src/main.ts', 'packages/ui/src/all/internal/x.ts', 'packages/ui/src/int/x.ts'], ws({ './*': './src/all/*.ts', './internal/*.js': './src/int/*.ts' }));
    expect(resolve('@acme/ui/internal/x.js', 'src/main.ts', ctx)).toEqual({ toFile: 'packages/ui/src/int/x.ts', local: true });
    expect(resolve('@acme/ui/internal/x', 'src/main.ts', ctx)).toEqual({ toFile: 'packages/ui/src/all/internal/x.ts', local: true });
  });
});

describe('subpath imports (#)', () => {
  it('resolves from the nearest package.json imports field', () => {
    const { ctx } = fixture(['src/a.ts', 'src/lib/util.ts'], { 'package.json': JSON.stringify({ imports: { '#lib/*': './src/lib/*.ts' } }) });
    expect(resolve('#lib/util', 'src/a.ts', ctx)).toEqual({ toFile: 'src/lib/util.ts', local: true });
  });

  it('an imports field with no matching key is a broken local import', () => {
    const { ctx } = fixture(['src/a.ts'], { 'package.json': JSON.stringify({ imports: { '#lib/*': './src/lib/*.ts' } }) });
    expect(resolve('#nope', 'src/a.ts', ctx)).toEqual({ toFile: null, local: true });
  });

  it('a bare target is an external package', () => {
    const { ctx } = fixture(['src/a.ts'], { 'package.json': JSON.stringify({ imports: { '#dep': 'lodash' } }) });
    expect(resolve('#dep', 'src/a.ts', ctx)).toEqual({ toFile: null, local: false });
  });

  it('only the NEAREST package.json counts: a member without imports does not use the root field', () => {
    const { ctx } = fixture(['pkg/src/a.ts', 'src/lib/util.ts'], { 'package.json': JSON.stringify({ imports: { '#lib/*': './src/lib/*.ts' } }), 'pkg/package.json': '{}' });
    expect(resolve('#lib/util', 'pkg/src/a.ts', ctx).toFile).toBe(null);
  });

  it('tsconfig paths come before the imports field (the tsc order)', () => {
    const { ctx } = fixture(['src/a.ts', 'src/lib/util.ts'], {
      'package.json': JSON.stringify({ imports: { '#lib/*': './src/lib/*.ts' } }),
      'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: 'src', paths: { '#/*': ['./*'] } } }),
    });
    expect(resolve('#/lib/util', 'src/a.ts', ctx)).toEqual({ toFile: 'src/lib/util.ts', local: true });
  });

  it('a custom condition pointing at the source is probed too', () => {
    const { ctx } = fixture(['src/a.ts', 'src/real.ts'], { 'package.json': JSON.stringify({ imports: { '#x': { types: './dist/x.d.ts', source: './src/real.ts' } } }) });
    expect(resolve('#x', 'src/a.ts', ctx)).toEqual({ toFile: 'src/real.ts', local: true });
  });

  it('no imports field: Nuxt-style virtual modules (#app) stay silent', () => {
    const { ctx } = fixture(['src/a.ts'], { 'package.json': '{}' });
    expect(resolve('#app', 'src/a.ts', ctx)).toEqual({ toFile: null, local: false });
  });
});

describe('tsconfig baseUrl and extends', () => {
  it('baseUrl without paths resolves bare specifiers, and an unknown one stays external', () => {
    const { ctx } = fixture(['src/a.ts', 'src/components/Button.ts'], { 'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: 'src' } }) });
    expect(resolve('components/Button', 'src/a.ts', ctx)).toEqual({ toFile: 'src/components/Button.ts', local: true });
    expect(resolve('react', 'src/a.ts', ctx)).toEqual({ toFile: null, local: false });
  });

  it("a child's own baseUrl replaces the parent's implicit one", () => {
    const { ctx } = fixture(['app/x.ts', 'src/x.ts', 'web/a.ts'], {
      'tsconfig.base.json': JSON.stringify({ compilerOptions: { baseUrl: 'src' } }),
      'tsconfig.json': JSON.stringify({ extends: './tsconfig.base', compilerOptions: { baseUrl: 'app' } }),
    });
    expect(resolve('x', 'web/a.ts', ctx)).toEqual({ toFile: 'app/x.ts', local: true });
  });

  it('extends without .json, and an extends array merged left to right', () => {
    const { ctx } = fixture(['src/a.ts', 'src/one.ts', 'src/two.ts'], {
      'one.json': JSON.stringify({ compilerOptions: { paths: { '@x': ['./src/one.ts'] } } }),
      'two.json': JSON.stringify({ compilerOptions: { paths: { '@x': ['./src/two.ts'] } } }),
      'tsconfig.json': JSON.stringify({ extends: ['./one', './two'] }),
    });
    expect(resolve('@x', 'src/a.ts', ctx)).toEqual({ toFile: 'src/two.ts', local: true });
  });

  it('an alias into node_modules is external, not a broken local import', () => {
    const { ctx } = fixture(['src/a.ts'], { 'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { typebox: ['./node_modules/typebox'] } } }) });
    expect(resolve('typebox', 'src/a.ts', ctx)).toEqual({ toFile: null, local: false });
  });
});
