import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readParentPlayer, readParentProfile, readParentRoster, readParentTeam } from './parentAccessDb';

const sdk = vi.hoisted(() => ({
  getDoc: vi.fn(), getDocs: vi.fn(), projection: vi.fn()
}));
vi.mock('@legacy/firebase.js', () => ({
  db: {}, functions: {},
  doc: (_db: unknown, ...path: string[]) => path.join('/'),
  collection: (_db: unknown, path: string) => path,
  getDoc: sdk.getDoc, getDocs: sdk.getDocs,
  httpsCallable: () => sdk.projection
}));

describe('parent access reads', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('checks metadata before accepting even a missing document', async () => {
    sdk.getDoc.mockResolvedValueOnce({ exists: () => false, metadata: { fromCache: true } })
      .mockResolvedValueOnce({ exists: () => false });
    await expect(readParentProfile('parent')).rejects.toThrow(/verification/);
    await expect(readParentProfile('parent')).resolves.toBeNull();
    expect(sdk.getDoc).toHaveBeenCalledWith('users/parent');
  });

  it('rejects invalid paths, mismatched documents and incomplete data', async () => {
    await expect(readParentPlayer('t', 'p/other')).rejects.toThrow(/path/);
    expect(sdk.getDoc).not.toHaveBeenCalled();
    sdk.getDoc.mockResolvedValueOnce({ id: 'other' }).mockResolvedValueOnce({ id: 'p', data: () => null });
    await expect(readParentPlayer('t', 'p')).rejects.toThrow(/Unexpected/);
    await expect(readParentPlayer('t', 'p')).rejects.toThrow(/Incomplete/);
    expect(sdk.getDoc).toHaveBeenCalledWith('teams/t/players/p');
  });

  it('uses only the requested public team when direct access is denied', async () => {
    sdk.getDoc.mockRejectedValue({ code: 'permission-denied' });
    sdk.projection.mockResolvedValueOnce({ data: { item: { id: 't' } } })
      .mockResolvedValueOnce({ data: { item: { id: 'other' } } })
      .mockRejectedValueOnce({ code: 'functions/not-found' });
    await expect(readParentTeam('t')).resolves.toEqual({ id: 't' });
    await expect(readParentTeam('t')).rejects.toThrow(/Unexpected/);
    await expect(readParentTeam('t')).resolves.toBeNull();
    expect(sdk.projection).toHaveBeenCalledWith({ teamId: 't' });
  });

  it('rejects pending roster rows and binds fresh data to the document ID', async () => {
    const player = { id: 'p', data: () => ({ id: 'other', name: 'Pat' }) };
    sdk.getDocs.mockResolvedValueOnce({ docs: [{ ...player, metadata: { hasPendingWrites: true } }] })
      .mockResolvedValueOnce({ docs: [player] });
    await expect(readParentRoster('t')).rejects.toThrow(/verification/);
    await expect(readParentRoster('t')).resolves.toEqual([{ id: 'p', name: 'Pat' }]);
  });
});
