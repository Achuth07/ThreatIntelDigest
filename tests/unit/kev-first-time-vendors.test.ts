import { describe, expect, it } from 'vitest';
import { firstTimeVendors, vendorKeys } from '../../client/src/lib/kev-report';

const MONTH = '2026-12';
const row = (vendor: string, firstAdded: string) => ({ vendor, firstAdded });

describe('first-time KEV vendors', () => {
  it('lists only vendors whose first entry is in the month', () => {
    expect(firstTimeVendors([row('Vercel', '2026-12-16'), row('Cisco', '2021-11-03'), row('Later', '2027-01-02')], MONTH)).toEqual(['Vercel']);
  });

  it('leaves out a vendor listed earlier under another form of its name', () => {
    expect(firstTimeVendors([row('Grafana', '2026-12-16'), row('Grafana Labs', '2022-08-25')], MONTH)).toEqual([]);
    expect(firstTimeVendors([row('GLPI Project / Teclib', '2026-12-29'), row('Teclib', '2023-03-07')], MONTH)).toEqual([]);
    expect(firstTimeVendors([row('TRENDnet', '2026-12-29'), row('D-Link and TRENDnet', '2022-03-25')], MONTH)).toEqual([]);
  });

  it('names a vendor once when both forms arrive in the same month', () => {
    expect(firstTimeVendors([row('Acme Inc.', '2026-12-09'), row('Acme', '2026-12-02')], MONTH)).toEqual(['Acme']);
  });

  it('keeps different vendors with similar names apart', () => {
    const rows = [row('pluginsGLPI', '2026-12-29'), row('Teclib', '2023-03-07'), row('Rocket Software', '2026-12-28'), row('RocketMQ', '2023-09-06')];
    expect(firstTimeVendors(rows, MONTH)).toEqual(['pluginsGLPI', 'Rocket Software']);
    expect(vendorKeys('Hewlett Packard (HP)')).not.toEqual(vendorKeys('Hewlett Packard Enterprise (HPE)'));
  });

  it('never reduces a name to nothing', () => {
    expect(vendorKeys('Systems')).toEqual(['systems']);
    expect(vendorKeys('7-Zip')).toEqual(['7zip']);
  });
});
