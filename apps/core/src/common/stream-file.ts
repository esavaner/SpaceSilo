import { HttpException, HttpStatus, StreamableFile } from '@nestjs/common';
import { DEFAULT_MIME_TYPE, getFileMimeType } from '@repo/shared/common';
import type { Response } from 'express';
import { open } from 'node:fs/promises';

type ByteRange = {
  start: number;
  end: number;
};

const parseNumber = (value: string) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

const parseByteRange = (header: string, size: number): ByteRange => {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2]) || size <= 0) {
    throw new RangeError('Invalid byte range');
  }

  if (!match[1]) {
    const suffixLength = parseNumber(match[2]);
    if (!suffixLength || suffixLength < 1) throw new RangeError('Invalid byte range');
    return { start: Math.max(size - suffixLength, 0), end: size - 1 };
  }

  const start = parseNumber(match[1]);
  const requestedEnd = match[2] ? parseNumber(match[2]) : size - 1;
  if (start === null || requestedEnd === null || start >= size || requestedEnd < start) {
    throw new RangeError('Invalid byte range');
  }

  return { start, end: Math.min(requestedEnd, size - 1) };
};

const contentDisposition = (fileName: string, disposition: 'attachment' | 'inline') => {
  const asciiName = [...fileName]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code <= 126 && character !== '"' && character !== '\\' ? character : '_';
    })
    .join('');
  const encodedName = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
};

export async function createStreamableFile(
  path: string,
  response: Response,
  rangeHeader: string | undefined,
  fileName: string,
  disposition: 'attachment' | 'inline' = 'inline'
) {
  // Open before the caller releases FileScope. A deferred open could target a reused /proc/self/fd number.
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const { range, options } = streamOptions(size, response, rangeHeader, fileName, disposition);
    return new StreamableFile(file.createReadStream(range), options);
  } catch (error) {
    await file.close();
    throw error;
  }
}

function streamOptions(
  size: number,
  response: Response,
  rangeHeader: string | undefined,
  fileName: string,
  disposition: 'attachment' | 'inline'
) {
  const mimeType = getFileMimeType(fileName);
  let range: ByteRange | undefined;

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

  if (rangeHeader) {
    try {
      range = parseByteRange(rangeHeader, size);
    } catch {
      response.setHeader('Content-Range', `bytes */${size}`);
      throw new HttpException('api.filesRangeUnsatisfiable', HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
    }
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
