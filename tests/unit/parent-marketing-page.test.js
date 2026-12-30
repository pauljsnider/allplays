import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the recipient token out of navigation, tracking and referrers', () => {
    const html = readFileSync('unsubscribe.html', 'utf8');
    expect(html).toContain('name="referrer" content="no-referrer"');
    expect(html).toContain('role="status"');
    expect(html).toContain('new URLSearchParams({ confirm: token })');
    expect(html).toContain('href="mailto:info@allplays.ai"');
    expect(html).not.toMatch(/<script[^>]+src=|innerHTML|localStorage/);
    expect(readFileSync('functions/index.js', 'utf8')).toContain('exports.unsubscribeParentMarketing = functions.https.onRequest');
    expect(html).toContain('cloudfunctions.net/unsubscribeParentMarketing');
});
