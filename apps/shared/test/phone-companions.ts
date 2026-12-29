import { hash } from 'node:crypto';

// Expected files are independent of the media scanner and phone grouping code.
// Positions are one-based in the raw provider listing.
export const phoneCompanions = [
  { position: 100, filename: 'PXL.194.jpg', role: 'main', bytes: 'fixture 194 original' },
  { position: 1, filename: 'PXL.194.DNG', role: 'sidecar:dng', bytes: 'fixture 194 RAW' },
  { position: 101, filename: 'PXL.194.jpg.xmp', role: 'sidecar:xmp', bytes: '<xmp>194</xmp>' },
  { position: 205, filename: 'PXL.194.MOV', role: 'paired-video', bytes: 'fixture 194 motion' },
];

export const phoneManifest = phoneCompanions.map(({ filename, role, bytes }) => ({
  role,
  filename,
  size: Buffer.byteLength(bytes),
  sha256: hash('sha256', bytes),
}));
