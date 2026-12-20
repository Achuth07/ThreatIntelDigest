// CWE ids as the API accepts them: CWE-79, cwe-79 or 79, plus NVD's two placeholders. Returns the
// stored form (CWE-79, NVD-CWE-noinfo, NVD-CWE-Other), or null when the text is not an id.
export const CWE_ID_INPUT = /^(?:(?:CWE-)?\d{1,5}|NVD-CWE-(?:noinfo|other))$/i;

export function normalizeCweId(raw: string): string | null {
  const value = raw.trim();
  if (!CWE_ID_INPUT.test(value)) return null;
  const nvd = /^NVD-CWE-(noinfo|other)$/i.exec(value);
  if (nvd) return nvd[1].toLowerCase() === 'noinfo' ? 'NVD-CWE-noinfo' : 'NVD-CWE-Other';
  return `CWE-${value.replace(/^cwe-/i, '').replace(/^0+(?=\d)/, '')}`;
}
