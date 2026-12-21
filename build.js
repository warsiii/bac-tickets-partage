// Fabrique `bac-tickets.html` et le dossier `extension/`.
// `bac-tickets.html` : une seule page, à ouvrir d'un double-clic, sans serveur.
// Elle assemble le style, l'icône et le code de `public/`. Relance `node build.js` après chaque changement.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** Un module sans ses `import` ni ses `export`, enfermé dans sa propre portée. */
function inline(path, exportsOut) {
  const code = read(path)
    .replace(/^import[\s\S]*?from\s+'[^']+';\n/gm, '')
    .replace(/^export (?=(const|function|async function|let|class) )/gm, '');
  const names = [...read(path).matchAll(/^export (?:const|function|async function|let|class) (\w+)/gm)].map((m) => m[1]);
  if (!exportsOut) return `{\n${code}\n}`;
  return `const { ${names.join(', ')} } = (() => {\n${code}\nreturn { ${names.join(', ')} };\n})();`;
}

const icon = `data:image/svg+xml,${encodeURIComponent(read('public/icon.svg').trim())}`;
const script = [inline('public/core/dates.js', true), inline('public/core/work.js', true), inline('public/app.js', false)]
  .join('\n\n')
  .replaceAll("'icon.svg'", JSON.stringify(icon));

const page = read('public/index.html')
  .replace('<link rel="icon" href="icon.svg" type="image/svg+xml" />', `<link rel="icon" href="${icon}" type="image/svg+xml" />`)
  .replace('<link rel="stylesheet" href="style.css" />', `<style>\n${read('public/style.css')}</style>`)
  .replace('<script type="module" src="app.js"></script>', '')
  .replace('</body>', `<script type="module">\n${script}\n</script>\n  </body>`);

writeFileSync(new URL('bac-tickets.html', import.meta.url), page);
console.log('bac-tickets.html prêt');

// L'extension Chrome : les fichiers de `public/` tels quels (une extension refuse le code écrit dans la page),
// plus le manifeste, le service et le panneau flottant de `extension-src/`. Charge le dossier `extension/` dans chrome://extensions.
const out = new URL('extension/', import.meta.url);
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
cpSync(new URL('public/', import.meta.url), out, { recursive: true });
cpSync(new URL('extension-src/', import.meta.url), out, { recursive: true });
console.log('extension/ prête');
