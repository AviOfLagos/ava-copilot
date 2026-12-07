import { describe, expect, it } from 'vitest';
import { allowPermission } from '../permissions';

const page = 'file:///Applications/Ava.app/Contents/Resources/app/dist/renderer/index.html';

describe('what the window may be granted', () => {
  it('grants the microphone to Ava’s own page only', () => {
    expect(allowPermission('media', { requestingUrl: page, mediaTypes: ['audio'] }, page)).toBe(true);
    expect(allowPermission('media', { requestingUrl: `${page}#chat`, mediaTypes: ['audio'] }, page)).toBe(true);
    expect(allowPermission('media', { requestingUrl: 'https://example.com/', mediaTypes: ['audio'] }, page)).toBe(
      false,
    );
    expect(allowPermission('media', { mediaTypes: ['audio'] }, page)).toBe(false);
  });

  it('grants notifications to Ava’s own page only, for what waits on him', () => {
    expect(allowPermission('notifications', { requestingUrl: page }, page)).toBe(true);
    expect(allowPermission('notifications', { requestingUrl: 'https://example.com/' }, page)).toBe(false);
    expect(allowPermission('notifications', {}, page)).toBe(false);
  });

  it('refuses the camera, the screen, and everything else', () => {
    expect(allowPermission('media', { requestingUrl: page, mediaTypes: ['audio', 'video'] }, page)).toBe(false);
    expect(allowPermission('media', { requestingUrl: page, mediaTypes: ['video'] }, page)).toBe(false);
    expect(allowPermission('media', { requestingUrl: page, mediaTypes: [] }, page)).toBe(false);
    for (const permission of ['geolocation', 'display-capture', 'clipboard-read']) {
      expect(allowPermission(permission, { requestingUrl: page }, page)).toBe(false);
    }
  });
});
