import { JPEG_BYTES, PNG_BYTES } from '../../test/support/storage-fakes.js';
import {
  contentDisposition,
  matchesSignature,
  sanitizeFileName,
} from './file-policy.js';

describe('matchesSignature', () => {
  it('recognises JPEG and PNG content', () => {
    expect(matchesSignature('image/jpeg', JPEG_BYTES)).toBe(true);
    expect(matchesSignature('image/png', PNG_BYTES)).toBe(true);
  });

  it('rejects content of another type, or too short', () => {
    expect(matchesSignature('image/jpeg', PNG_BYTES)).toBe(false);
    expect(matchesSignature('image/png', JPEG_BYTES)).toBe(false);
    const pdf = new TextEncoder().encode('%PDF-1.7');
    expect(matchesSignature('image/jpeg', pdf)).toBe(false);
    expect(matchesSignature('image/png', PNG_BYTES.slice(0, 4))).toBe(false);
  });

  it('recognises PDF content and rejects files merely named PDF', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    expect(matchesSignature('application/pdf', pdf)).toBe(true);
    expect(matchesSignature('application/pdf', JPEG_BYTES)).toBe(false);
    expect(
      matchesSignature('application/pdf', new TextEncoder().encode('%PD')),
    ).toBe(false);
  });
});

describe('sanitizeFileName', () => {
  it.each([
    ['C:\\Users\\me\\photo.jpg', 'photo.jpg'],
    ['../../etc/passwd', 'passwd'],
    ['my  "best"\nphoto<1>.png', 'my bestphoto1.png'],
    ['   ', 'file'],
    ['ශ්‍රී.jpg', 'ශ්‍රී.jpg'],
  ])('sanitises %j', (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });

  it('caps the length', () => {
    expect(sanitizeFileName(`${'a'.repeat(300)}.jpg`)).toHaveLength(200);
  });
});

describe('contentDisposition', () => {
  it('gives an ASCII fallback and a UTF-8 name', () => {
    expect(contentDisposition('inline', 'ශ.jpg')).toBe(
      `inline; filename="_.jpg"; filename*=UTF-8''${encodeURIComponent('ශ.jpg')}`,
    );
    expect(contentDisposition('attachment', 'a;b.png')).toBe(
      `attachment; filename="a_b.png"; filename*=UTF-8''a%3Bb.png`,
    );
    expect(contentDisposition('inline', "it's (1)*.png")).toBe(
      `inline; filename="it's (1)*.png"; filename*=UTF-8''it%27s%20%281%29%2A.png`,
    );
    expect(contentDisposition('inline', 'a\\b.png')).toContain(
      'filename="a_b.png"',
    );
  });
});
