// PDF.js needs these files at runtime for PDFs that don't embed their own fonts.
import { cpSync } from 'node:fs';
for (const dir of ['cmaps', 'standard_fonts']) {
  cpSync(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
}
