import { DatabaseSync } from 'node:sqlite';

import { describe, expect, test } from 'vitest';

describe('toolchain', () => {
  test('runs on a Node version that ships node:sqlite', () => {
    const database = new DatabaseSync(':memory:');
    const row = database.prepare('SELECT 42 AS answer').get();
    database.close();

    expect(row).toEqual({ answer: 42 });
  });
});
