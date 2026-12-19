import { readFile, writeFile } from 'node:fs/promises';

// jpeg-js 0.4.4 writes an extra stuffed 0xff byte if an entropy scan is
// already byte-aligned (bytepos === 7). At an inserted restart marker this
// causes a strict JPEG decoder to report an extraneous data byte. JPEG fill
// bits are needed only for a partially written byte. Keep the one-line fix
// reproducible without maintaining a copy of the encoder.
const file = new URL('../node_modules/jpeg-js/lib/encoder.js', import.meta.url);
const original = 'if ( bytepos >= 0 ) {';
const corrected = 'if ( bytepos < 7 ) {';
const code = await readFile(file, 'utf8');
if (code.split(original).length === 2 && !code.includes(corrected)) {
  await writeFile(file, code.replace(original, corrected));
} else if (code.includes(original) || !code.includes(corrected)) {
  throw new Error('jpeg-js encoder changed. Check JPEG restart padding before building.');
}
