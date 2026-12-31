import { HttpException, HttpStatus, StreamableFile } from '@nestjs/common';
import { DEFAULT_MIME_TYPE, getFileMimeType } from '@repo/shared/common';
import type { Response } from 'express';
import { open, type FileHandle } from 'node:fs/promises';

// Bound each read by the remaining payload, including small ZIP entries.
export function readFileStream(file: FileHandle, size: number, start = 0, signal?: AbortSignal) {
  return file.createReadStream({ start, end: size ? start + size - 1 : undefined, highWaterMark: 256 * 1024, signal });
}

function parseByteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || size <= 0) return;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength < 1) return;
    return { start: Math.max(size - suffixLength, 0), end: size - 1 };
  }

  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start >= size) return;
  if (!match[2]) return { start, end: size - 1 };
  const end = Number(match[2]);
  if (!Number.isSafeInteger(end) || end < start) return;
  return { start, end: Math.min(end, size - 1) };
}

const contentDisposition = (fileName: string, disposition: 'attachment' | 'inline') => {
  const asciiName = fileName.replace(/[^ -~]|["\\]/gu, '_');
  const encodedName = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
};

export async function createStreamableFile(
  path: string,
  response: Response,
  fileName: string,
  disposition: 'attachment' | 'inline' = 'inline'
) {
  // Open before the caller releases FileScope. A deferred open could target a reused /proc/self/fd number.
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const { range, options } = streamOptions(size, response, fileName, disposition);
    return new StreamableFile(readFileStream(file, options.length, range?.start), options);
  } catch (error) {
    await file.close();
    throw error;
  }
}

function streamOptions(size: number, response: Response, fileName: string, disposition: 'attachment' | 'inline') {
  const mimeType = getFileMimeType(fileName);

  // Only serve passive previews inline. The text viewer reads other formats as bytes.
  const inline =
    disposition === 'inline' &&
    (mimeType === 'application/pdf' ||
      mimeType === 'text/plain' ||
      (/^(image|video|audio)\//.test(mimeType) && mimeType !== 'image/svg+xml'));
  if (!inline) response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  if (response.req.query.viewerToken) response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Accept-Ranges', 'bytes');
  response.vary('Authorization');

  const header = response.req.headers.range;
  const range = header ? parseByteRange(header, size) : undefined;
  if (header && !range) {
    response.setHeader('Content-Range', `bytes */${size}`);
    throw new HttpException('api.filesRangeUnsatisfiable', HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
  }

  if (range) {
    response.status(HttpStatus.PARTIAL_CONTENT);
    response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
  }

  return {
    range,
    options: {
      type: inline ? mimeType : DEFAULT_MIME_TYPE,
      disposition: contentDisposition(fileName, inline ? 'inline' : 'attachment'),
      length: range ? range.end - range.start + 1 : size,
    },
  };
}
