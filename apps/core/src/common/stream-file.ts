import { HttpException, HttpStatus, StreamableFile } from '@nestjs/common';
import { getFileMimeType } from '@repo/shared/common';
import type { Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';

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

const contentDisposition = (fileName: string) => {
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
  return `inline; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
};

export const createStreamableFile = (
  filePath: string,
  response: Response,
  rangeHeader?: string,
  fileName = path.basename(filePath)
) => {
  const stats = fs.statSync(filePath);
  const mimeType = getFileMimeType(fileName);
  let range: ByteRange | undefined;

  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Vary', 'Authorization');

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

  return new StreamableFile(fs.createReadStream(filePath, range ? { start, end } : undefined), {
    type: mimeType,
    disposition: contentDisposition(fileName),
    length,
  });
};
