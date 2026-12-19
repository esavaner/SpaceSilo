import { HttpException, HttpStatus, StreamableFile } from '@nestjs/common';
import { getFileMimeType } from '@repo/shared/common';
import type { Response } from 'express';
import * as fs from 'node:fs';
import { basename } from 'node:path';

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

export const createStreamableFile = (
  source: string | fs.promises.FileHandle,
  response: Response,
  rangeHeader: string | undefined,
  fileName = typeof source === 'string' ? basename(source) : '',
  disposition: 'attachment' | 'inline' = 'inline'
) => {
  const stats = typeof source === 'string' ? fs.statSync(source) : fs.fstatSync(source.fd);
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
      range = parseByteRange(rangeHeader, stats.size);
    } catch {
      response.setHeader('Content-Range', `bytes */${stats.size}`);
      throw new HttpException('api.filesRangeUnsatisfiable', HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
    }
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(stats.size - 1, 0);
  const length = stats.size === 0 ? 0 : end - start + 1;

  if (range) {
    response.status(HttpStatus.PARTIAL_CONTENT);
    response.setHeader('Content-Range', `bytes ${start}-${end}/${stats.size}`);
  }

  const options = range ? { start, end } : undefined;
  return new StreamableFile(
    typeof source === 'string' ? fs.createReadStream(source, options) : source.createReadStream(options),
    {
      type: inline ? mimeType : 'application/octet-stream',
      disposition: contentDisposition(fileName, inline ? 'inline' : 'attachment'),
      length,
    }
  );
};
