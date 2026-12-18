// An in-memory stand-in for server/services/r2.ts. Tests put CVE records in `r2.records`, or set
// `r2.failing` to make reads fail the way fetchCveFromR2 does (it returns null on any error).

export const r2 = {
  records: new Map<string, any>(),
  pageData: new Map<string, any>(),
  failing: false,
  reset() { this.records.clear(); this.pageData.clear(); this.failing = false; },
};

const notInTests = (name: string) => async () => { throw new Error(`R2 ${name} is not available in tests`); };

export const fakeR2Module = {
  fetchCveFromR2: async (cveId: string) => (r2.failing ? null : r2.records.get(cveId) ?? null),
  checkCveInR2: async (cveId: string) => !r2.failing && r2.records.has(cveId),
  cveRecordExists: async (cveId: string) => {
    if (r2.failing) throw new Error('R2 is down');
    return r2.records.has(cveId);
  },
  readStoredCve: async (cveId: string) => {
    if (r2.failing) throw new Error('R2 is down');
    return r2.records.get(cveId) ?? null;
  },
  readPageData: async (key: string) => {
    if (r2.failing) throw new Error('R2 is down');
    return r2.pageData.get(key) ?? null;
  },
  writePageData: async (key: string, data: unknown) => { r2.pageData.set(key, JSON.parse(JSON.stringify(data))); },
  getCveHistory: async () => [],
  uploadCveToR2: notInTests('upload'),
  saveCveHistory: notInTests('saveCveHistory'),
  getNvdSyncState: async () => null,
  saveNvdSyncState: notInTests('saveNvdSyncState'),
  getEpssSyncState: async () => null,
  saveEpssSyncState: notInTests('saveEpssSyncState'),
  getCvelistSyncState: async () => null,
  saveCvelistSyncState: notInTests('saveCvelistSyncState'),
};
