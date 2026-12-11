// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AvatarImage } from './AvatarImage';

describe('AvatarImage', () => {
  it('renders approved first-party and Google profile avatars with no-referrer', () => {
    const approvedUrls = [
      'https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/user-photos%2Fu1.jpg?alt=media',
      'https://firebasestorage.googleapis.com/v0/b/game-flow-img.firebasestorage.app/o/user-photos%2Fu1.jpg?alt=media',
      'https://lh3.googleusercontent.com/a/ACg8oc-avatar',
      'https://allplays.ai/img/default-avatar.png'
    ];

    for (const url of approvedUrls) {
      const { container, unmount } = render(
        <AvatarImage src={url} alt="Member avatar" fallback={<span data-testid="fallback">FB</span>} />
      );
      const img = container.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toBe(url);
      expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
      unmount();
    }
  });

  it('renders fallback without creating an img element for untrusted tracking or malformed URLs', () => {
    const unsafeUrls = [
      'https://tracker.evil.example/pixel.png',
      'https://firebasestorage.googleapis.com/v0/b/attacker.firebasestorage.app/o/pixel.png?alt=media',
      'http://allplays.ai/img/avatar.png',
      'https://user:pass@allplays.ai/img/avatar.png',
      'https://allplays.ai:8443/img/avatar.png',
      'javascript:alert(1)',
      'not-a-url'
    ];

    for (const url of unsafeUrls) {
      const { container, getByText, unmount } = render(
        <AvatarImage src={url} alt="Member avatar" fallback={<span>FB</span>} />
      );
      expect(container.querySelector('img')).toBeNull();
      expect(getByText('FB')).toBeTruthy();
      unmount();
    }
  });
});
