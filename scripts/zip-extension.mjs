import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

const sourceDir = path.resolve('dist-extension');
const outputZip = path.resolve('public/downloads/minitimer-extension.zip');

function addDirToZip(zip, dir, prefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      addDirToZip(zip, fullPath, relPath);
    } else if (entry.isFile()) {
      zip.file(relPath, fs.readFileSync(fullPath));
    }
  }
}

async function run() {
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Extension directory not found: ${sourceDir}. Run build:extension first.`);
  }

  const zip = new JSZip();
  addDirToZip(zip, sourceDir);

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });

  fs.mkdirSync(path.dirname(outputZip), { recursive: true });
  fs.writeFileSync(outputZip, buffer);
  console.log(`Packed ${outputZip} (${buffer.length} bytes)`);
}

run().catch((err) => {
  console.error('Extension zip failed:', err);
  process.exit(1);
});
