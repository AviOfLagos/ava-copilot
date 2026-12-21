// A Vite plugin that writes what each build emits, from the bundle in memory, so nothing has to read dist/ afterwards.
// On only with BUNDLE_REPORT=1 (`BUNDLE_REPORT=1 pnpm build`); a normal build is unchanged. WXT runs one Vite build per
// group of entrypoints, so there is one report per build in `.output/bundle-report/` (git-ignored), named after its
// entries. Each report has every file's size, the JavaScript each entry loads before it runs (the entry and its static
// imports, which the page preloads), and, per entry, what that JavaScript is made of by npm package or `src/` folder.
// Module sizes are rendered lengths before minification: use them as proportions, the file sizes as the real numbers.
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

interface ChunkLike {
  type: 'chunk';
  fileName: string;
  name: string;
  isEntry: boolean;
  code: string;
  imports: string[];
  dynamicImports: string[];
  modules: Record<string, { renderedLength: number }>;
}
interface AssetLike {
  type: 'asset';
  fileName: string;
  source: string | Uint8Array;
}

const kb = (bytes: number) => Math.round(bytes / 1024);

/** "npm:react-dom" for a package, "src/side-panel/kb" for our own code, else the path. */
export function moduleGroup(id: string, root: string): string {
  const pkg = id.match(/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/);
  if (pkg) return `npm:${pkg[1]}`;
  const rel = path.relative(root, id.split('?')[0]);
  const own = rel.match(/^src\/[^/]+\/[^/]+/);
  return own ? own[0] : rel;
}

export function bundleReport(root: string, outDir = path.join(root, '.output/bundle-report')): Plugin {
  return {
    name: 'ava:bundle-report',
    apply: 'build',
    // After Vite's own plugins, so the HTML pages and extracted CSS they emit in generateBundle are counted too
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files = Object.values(bundle) as unknown as (ChunkLike | AssetLike)[];
      const chunks = new Map(files.filter((f): f is ChunkLike => f.type === 'chunk').map(c => [c.fileName, c]));
      const sizeOf = (f: ChunkLike | AssetLike) =>
        f.type === 'chunk'
          ? Buffer.byteLength(f.code)
          : typeof f.source === 'string'
            ? Buffer.byteLength(f.source)
            : f.source.length;

      const entries = [...chunks.values()].filter(c => c.isEntry);
      const entryReport = entries.map(entry => {
        const eager = new Set<string>();
        const visit = (name: string) => {
          if (eager.has(name)) return;
          eager.add(name);
          chunks.get(name)?.imports.forEach(visit);
        };
        visit(entry.fileName);
        const groups = new Map<string, number>();
        for (const name of eager) {
          for (const [id, info] of Object.entries(chunks.get(name)?.modules ?? {})) {
            const group = moduleGroup(id, root);
            groups.set(group, (groups.get(group) ?? 0) + info.renderedLength);
          }
        }
        return {
          entry: entry.name,
          file: entry.fileName,
          eagerJsKB: kb([...eager].reduce((sum, name) => sum + sizeOf(chunks.get(name)!), 0)),
          eagerFiles: [...eager],
          lazyFiles: [...new Set([...eager].flatMap(name => chunks.get(name)?.dynamicImports ?? []))].filter(
            name => !eager.has(name),
          ),
          topModulesKB: [...groups.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 25)
            .map(([group, bytes]) => ({ group, kb: kb(bytes) })),
        };
      });

      const report = {
        when: new Date().toISOString(),
        files: files.map(f => ({ file: f.fileName, kb: kb(sizeOf(f)) })).sort((a, b) => b.kb - a.kb),
        totalKB: kb(files.reduce((sum, f) => sum + sizeOf(f), 0)),
        entries: entryReport,
      };
      const name =
        entries
          .map(e => e.name)
          .sort()
          .join('+') || 'assets';
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(report, null, 2));
      for (const e of entryReport) this.info?.(`${e.entry}: ${e.eagerJsKB} KB loaded up front`);
    },
  };
}
