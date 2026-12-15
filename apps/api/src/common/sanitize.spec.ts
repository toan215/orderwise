import { sanitizeDeep, sanitizeText } from './sanitize';

describe('sanitizeText', () => {
  it('removes script and event-handler payloads', () => {
    const out = sanitizeText(`<script>alert('xss')</script><img src=x onerror=alert(1)>hello`);
    expect(out).toBe('hello');
    expect(out).not.toMatch(/script|onerror|<img/i);
  });

  it('strips tags but keeps their text', () => {
    expect(sanitizeText('<b>Áo</b> <a href="javascript:alert(1)">size M</a>')).toBe('Áo size M');
  });

  it('keeps ordinary text with angle brackets readable', () => {
    expect(sanitizeText('giảm 3 < 5 & I <3 shop')).toBe('giảm 3 < 5 & I <3 shop');
  });

  it('never re-creates a tag from entity-encoded markup', () => {
    const out = sanitizeText('<i>x</i> &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('</script');
  });

  it('leaves strings without angle brackets untouched (emoji, Vietnamese)', () => {
    expect(sanitizeText('Cảm ơn shop 😊')).toBe('Cảm ơn shop 😊');
  });
});

describe('sanitizeDeep', () => {
  it('sanitises nested objects and arrays, leaving non-strings alone', () => {
    const date = new Date('2026-01-01T00:00:00Z');
    const input = {
      id: 'c1',
      count: 3,
      createdAt: date,
      messages: [{ content: '<script>x</script>hi' }, { content: 'ok' }],
      customer: { name: '<img src=x onerror=1>An' },
    };
    const out = sanitizeDeep(input);
    expect(out.messages[0].content).toBe('hi');
    expect(out.customer.name).toBe('An');
    expect(out.createdAt).toBe(date);
    expect(out.count).toBe(3);
  });
});
