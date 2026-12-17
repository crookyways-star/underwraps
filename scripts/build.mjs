import { copyFile, mkdir } from 'node:fs/promises';

const output = new URL('../public/vendor/', import.meta.url);
await mkdir(output, { recursive: true });
const modules = {
  'pdf.js': 'pdfjs-dist/legacy/build/pdf.min.mjs',
  'pdf.worker.js': 'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  'zip.js': 'fflate/esm/browser.js',
  'cfb.js': 'cfb/dist/cfb.min.js',
};
for (const pkg of ['pdfjs-dist', 'fflate', 'cfb']) {
  modules[pkg + '-LICENSE.txt'] = pkg + '/LICENSE';
}
for (const [name, source] of Object.entries(modules)) {
  await copyFile(
    new URL('../node_modules/' + source, import.meta.url),
    new URL(name, output),
  );
}
