import { describe, expect, it } from 'vitest';
import { renameWithRetry } from '../src/fsutil.js';

function failing(code: string, times: number) {
  let calls = 0;
  const fn = async () => {
    if (++calls <= times) throw Object.assign(new Error(code), { code });
  };
  return { fn, calls: () => calls };
}

describe('renameWithRetry', () => {
  it('insiste quando o arquivo está ocupado', async () => {
    const r = failing('EPERM', 2);
    await renameWithRetry('a', 'b', r.fn);
    expect(r.calls()).toBe(3);
  });

  it('não insiste em outros erros', async () => {
    const r = failing('ENOENT', 1);
    await expect(renameWithRetry('a', 'b', r.fn)).rejects.toThrow('ENOENT');
    expect(r.calls()).toBe(1);
  });
});
