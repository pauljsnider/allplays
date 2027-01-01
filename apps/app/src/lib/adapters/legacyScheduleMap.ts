import {
  isScheduleMapLocation as legacyIsScheduleMapLocation,
  mapLink as legacyMapLink,
  supportsScheduleForecast as legacySupportsScheduleForecast
} from '@legacy/schedule-map.js';

export const isScheduleMapLocation = legacyIsScheduleMapLocation as (location: unknown) => boolean;
export const mapLink = legacyMapLink as (location: unknown) => string | null;
export const supportsScheduleForecast = legacySupportsScheduleForecast as (location: unknown) => boolean;
