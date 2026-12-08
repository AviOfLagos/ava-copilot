import { describe, expect, it } from 'vitest';
import { permissionsVerdict } from '../../../scripts/signing.mjs';

// What macOS remembers Ava's permissions against: an ad hoc build names its own hash, a certificate build does not
const AD_HOC_N = 'cdhash H"1111111111111111111111111111111111111111"';
const AD_HOC_N1 = 'cdhash H"2222222222222222222222222222222222222222"';
const LOCAL = 'identifier "com.nexprove.ava" and certificate leaf = H"3333333333333333333333333333333333333333"';
const OTHER = 'identifier "com.nexprove.ava" and certificate leaf = H"4444444444444444444444444444444444444444"';

describe('permissionsVerdict', () => {
  it('keeps his permissions from one certificate build to the next', () => {
    expect(permissionsVerdict(LOCAL, LOCAL)).toBe('keep');
  });

  it('asks one last time on the first certificate build, or a new certificate', () => {
    expect(permissionsVerdict(AD_HOC_N, LOCAL)).toBe('once');
    expect(permissionsVerdict(null, LOCAL)).toBe('once');
    expect(permissionsVerdict(OTHER, LOCAL)).toBe('once');
  });

  it('says ad hoc builds lose them every time', () => {
    expect(permissionsVerdict(AD_HOC_N, AD_HOC_N1)).toBe('every');
    expect(permissionsVerdict(null, AD_HOC_N1)).toBe('every');
    expect(permissionsVerdict(AD_HOC_N, null)).toBe('every');
  });

  it('refuses to put an ad hoc build over a signed one', () => {
    expect(permissionsVerdict(LOCAL, AD_HOC_N1)).toBe('downgrade');
  });
});
