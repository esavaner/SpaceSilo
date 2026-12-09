import { describe, expect, it } from 'vitest';
import { getUploadSummary } from '../src/utils/upload-summary';

describe('upload summary', () => {
  it('combines Files and phone-photo queue progress', () => {
    expect(
      getUploadSummary([
        { status: 'uploaded', progress: 100 },
        { status: 'uploading', progress: 50 },
        { status: 'skipped', progress: 120 },
        { status: 'failed', progress: -20 },
      ])
    ).toEqual({ completed: 2, progress: 63, total: 4 });
  });

  it('reports an empty queue without dividing by zero', () => {
    expect(getUploadSummary([])).toEqual({ completed: 0, progress: 0, total: 0 });
  });
});
