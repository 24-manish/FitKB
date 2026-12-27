// Runs every suite at once against a running site: `npm run dev` in one terminal, `npm test` in another.
import { spawn } from 'node:child_process';
const codes = await Promise.all(['compress', 'pages', 'photo', 'sign'].map((name) => new Promise((done) => {
  let out = '';
  const p = spawn(process.execPath, [`tests/${name}.mjs`]);
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('close', (code) => { console.log(`== ${name} (exit ${code})\n${out}`); done(code); });
})));
process.exit(codes.some((c) => c !== 0) ? 1 : 0);
