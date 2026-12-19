import { readFile } from 'node:fs/promises';

const entry = 'deploy/production-worker.js';
const sourceFiles = [
  entry,
  'src/shopee.js',
  'src/request-validation.js',
  'src/automation.js',
  'src/report.js',
  'public/analysis.js'
];
const routes = [
  ['/', 'index.html', 'text/html'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/analysis.js', 'analysis.js', 'text/javascript'],
  ['/style.css', 'style.css', 'text/css']
];

const fromProject = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

export async function workerModules() {
  const [modules, assets] = await Promise.all([
    Promise.all(sourceFiles.map(async path => [path, await fromProject(path)])),
    Promise.all(routes.map(async ([url, file, type]) => [
      url, { body: await fromProject(`public/${file}`), type: `${type}; charset=utf-8` }
    ]))
  ]);
  const files = Object.fromEntries(modules);
  files[entry] += '\nexport default productionWorker(' + JSON.stringify(Object.fromEntries(assets)) + ');\n';
  return files;
}

export function workerMetadata(bindings, create = false) {
  return {
    main_module: entry,
    compatibility_date: '2026-12-17',
    compatibility_flags: ['nodejs_compat'],
    observability: { enabled: false },
    bindings,
    ...(create ? { migrations: { new_tag: 'v1', steps: [{ new_sqlite_classes: ['ShopeeConnection'] }] } } : {})
  };
}

export function workerUpload(metadata, files) {
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  for (const [path, source] of Object.entries(files)) {
    form.append(path, new Blob([source], { type: 'application/javascript+module' }), path);
  }
  return form;
}
