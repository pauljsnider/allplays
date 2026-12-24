import { getTeamBannerUrl as normalizeBanner } from '@legacy/team-banner.js';

export const getTeamBannerUrl: (value: unknown) => string | null = normalizeBanner;
