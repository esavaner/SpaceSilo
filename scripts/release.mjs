import { execFileSync } from 'node:child_process';

export function releaseImage(owner, tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(tag);
  const invalidNumber = (part) => /^0\d+$/.test(part);
  const invalidPart = (part) => !part || invalidNumber(part);
  if (
    !match ||
    tag.length > 128 ||
    match.slice(1, 4).some(invalidNumber) ||
    match[4]?.split('.').some(invalidPart) ||
    match[5]?.split('.').includes('')
  ) {
    throw new Error('Expected vMAJOR.MINOR.PATCH with optional SemVer pre-release and build metadata');
  }
  // Docker tags cannot contain "+". SemVer identifiers cannot contain "_".
  const image = 'ghcr.io/' + owner.toLowerCase() + '/stowfinch:' + tag.replace('+', '_');
  return { image, prerelease: Boolean(match[4]) };
}

// Keep production mounts, restrictions and literal environment placeholders in sync with compose.yml.
export function releaseCompose(image) {
  return execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      '.env.example',
      '-f',
      'compose.yml',
      '-f',
      '-',
      'config',
      '--no-interpolate',
      '--no-path-resolution',
      '--no-normalize',
    ],
    {
      input: `services:\n  app:\n    build: !reset null\n    image: ${image}\n`,
      encoding: 'utf8',
    }
  );
}
