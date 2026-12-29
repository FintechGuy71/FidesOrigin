import { expect, it } from 'vitest';
import { hasReadOnlyObservationHeaders } from '../src';

it('requires a read-only response and an independent no-store cache directive', () => {
  const headers = new Headers({ 'X-FidesOrigin-Read-Only': 'true' });
  expect(hasReadOnlyObservationHeaders(headers)).toBe(false);
  for (const text of ['private', 'no-cache', 'x-no-store', 'no-store=false', 'private="a,no-store,b"', 'private="a,no-store']) {
    headers.set('Cache-Control', text);
    expect(hasReadOnlyObservationHeaders(headers)).toBe(false);
  }
  headers.set('Cache-Control', 'private, NO-STORE, max-age=0');
  expect(hasReadOnlyObservationHeaders(headers)).toBe(true);
  headers.delete('X-FidesOrigin-Read-Only');
  expect(hasReadOnlyObservationHeaders(headers)).toBe(false);
});
