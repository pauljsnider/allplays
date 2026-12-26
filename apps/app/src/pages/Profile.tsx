import { resolveTrustedAvatarUrl } from '../lib/adapters/legacyAvatarUrl';
import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Clipboard,
  Copy,
  ImagePlus,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  Save,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  UserCircle,
  XCircle
} from 'lucide-react';
import { AvatarImage } from '../components/AvatarImage';
import { Modal } from '../components/Modal';
import { describeAuthError, reloadCurrentUser, resendVerificationEmail, sendResetEmail, setCurrentUserPassword } from '../lib/authService';
import {
  createProfileAccessCode,
  loadParentTeams,
  loadNotificationPreferences,
  loadNotificationTeams,
  loadProfileAccessCodesPage,
  loadProfileDocument,
  normalizeNotificationPreferences,
  requestAccountMerge,
  saveNotificationPreferences,
  saveProfileDocument
} from '../lib/profileService';
import { buildAppAcceptInviteUrl } from '../lib/inviteUrls';
import { createLogger } from '../lib/logger';
import { sharePublicUrl } from '../lib/publicActions';
import { InviteResultCard } from './parent-tools/shared';
import { startAppInitialLoadTimer } from '../lib/telemetry';
import { useShellLayout } from '../lib/useShellLayout';
import { useViewLoadTimer } from '../lib/viewLoadTiming';
import { NOTIFICATION_PREFERENCE_GROUPS } from '../lib/adapters/legacyProfile';
import { requestAccountDeletion } from '../lib/accountDeletionService';
import { getFriendInviteTargetError } from '../lib/friendInviteCapabilities';
import type { AccessCodeRecord, NotificationCategory, NotificationPreferences, NotificationTeam, ProfileDocument } from '../lib/profileService';
import type { ProfilePhotoSource } from '../lib/profilePhotoService';
import type { PushNotificationPrimerContext, PushNotificationPermissionStatus } from '../lib/pushService';
import type { AuthState } from '../lib/types';

type Tone = 'neutral' | 'success' | 'error';

type Status = {
  message: string;
  tone: Tone;
};

type ProfileSectionId = 'account' | 'alerts' | 'invites' | 'security';

const emptyPreferences = normalizeNotificationPreferences(null);
const gameDayDefaultPreferences: Partial<NotificationPreferences> = {
  liveScore: true,
  schedule: true,
  rsvp: true
};
const notificationPreferenceGroups = NOTIFICATION_PREFERENCE_GROUPS as readonly {
  id: string;
  label: string;
  categories: readonly { id: NotificationCategory; label: string }[];
}[];
const collapsedInviteCount = 3;
const logger = createLogger('profile');
const profileSections: Array<{ id: ProfileSectionId; label: string }> = [
  { id: 'account', label: 'Profile' },
  { id: 'alerts', label: 'Notifications' },
  { id: 'invites', label: 'Invites' },
  { id: 'security', label: 'Sign-in & security' }
];
type PushServiceModule = typeof import('../lib/pushService');
let pushServiceRequest: Promise<PushServiceModule> | null = null;

function loadPushService() {
  if (!pushServiceRequest) {
    pushServiceRequest = import('../lib/pushService').catch((error) => {
      pushServiceRequest = null;
      throw error;
    });
  }
  return pushServiceRequest;
}

function getProfileSectionRoute(section: ProfileSectionId) {
  return section === 'account' ? '/profile/settings' : `/profile/settings?section=${section}`;
}

function getLoadErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function Profile({ auth }: { auth: AuthState }) {
  const notificationPreferenceLoadRequestsRef = useRef<Record<string, Promise<NotificationPreferences>>>({});
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isDesktopWeb, isNative } = useShellLayout();
  const user = auth.user;
  const useAuthProfile = auth.profileHydration === 'success' && auth.profile != null;
  const searchSection = (() => {
    const section = searchParams.get('section');
    return (section === 'account' || section === 'alerts' || section === 'invites' || section === 'security') ? section as ProfileSectionId : 'account';
  })();
  const initialUrlTeamId = searchParams.get('teamId') || '';
  const [profile, setProfile] = useState<ProfileDocument>({});
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [photoPreview, setPhotoPreview] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoChanged, setPhotoChanged] = useState(false);
  const [profileSaveNeedsRefresh, setProfileSaveNeedsRefresh] = useState(false);
  const [profileHydrated, setProfileHydrated] = useState(useAuthProfile);
  const [profileLoadRetryNonce, setProfileLoadRetryNonce] = useState(0);
  const [photoChooserOpen, setPhotoChooserOpen] = useState(false);
  const [profilePhotoOwnershipLoaded, setProfilePhotoOwnershipLoaded] = useState(useAuthProfile);
  const [notificationTeams, setNotificationTeams] = useState<NotificationTeam[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences>(emptyPreferences);
  const [notificationPreferencesByTeamId, setNotificationPreferencesByTeamId] = useState<Record<string, NotificationPreferences>>({});
  const [notificationPreferenceDraftsByTeamId, setNotificationPreferenceDraftsByTeamId] = useState<Record<string, NotificationPreferences>>({});
  const [notificationPreferencesErrorTeamId, setNotificationPreferencesErrorTeamId] = useState<string | null>(null);
  const [notificationPreferencesReloadNonce, setNotificationPreferencesReloadNonce] = useState(0);
  const [accessCodes, setAccessCodes] = useState<AccessCodeRecord[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePhone, setInvitePhone] = useState('');
  const [generatedCode, setGeneratedCode] = useState('');
  const [parentLinkedTeams, setParentLinkedTeams] = useState<NotificationTeam[]>([]);
  const [accountMergeExpanded, setAccountMergeExpanded] = useState(false);
  const [accountMergeEmail, setAccountMergeEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(!useAuthProfile);
  const [busy, setBusy] = useState('');
  const [profileStatus, setProfileStatus] = useState<Status | null>(null);
  const [verificationStatus, setVerificationStatus] = useState<Status | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [notificationStatus, setNotificationStatus] = useState<Status | null>(null);
  const [notificationTeamsError, setNotificationTeamsError] = useState('');
  const [notificationPreferenceErrorsByTeamId, setNotificationPreferenceErrorsByTeamId] = useState<Record<string, string>>({});
  const [pushPermissionStatus, setPushPermissionStatus] = useState<PushNotificationPermissionStatus | null>(null);
  const [pushPermissionLoading, setPushPermissionLoading] = useState(false);
  const [passwordStatus, setPasswordStatus] = useState<Status | null>(null);
  const [inviteStatus, setInviteStatus] = useState<Status | null>(null);
  const [accountMergeStatus, setAccountMergeStatus] = useState<Status | null>(null);
  const [accountDeletionOpen, setAccountDeletionOpen] = useState(false);
  const [accountDeletionConfirmation, setAccountDeletionConfirmation] = useState('');
  const [accountDeletionPassword, setAccountDeletionPassword] = useState('');
  const [accountDeletionError, setAccountDeletionError] = useState('');
  const [inviteActionStatus, setInviteActionStatus] = useState('');
  const [inviteHistoryExpanded, setInviteHistoryExpanded] = useState(false);
  const [activeProfileSection, setActiveProfileSection] = useState<ProfileSectionId>(searchSection);
  const [notificationTeamsLoaded, setNotificationTeamsLoaded] = useState(false);
  const [accessCodesLoaded, setAccessCodesLoaded] = useState(false);
  const [accessCodesLoadingMore, setAccessCodesLoadingMore] = useState(false);
  const [accessCodesPageCursor, setAccessCodesPageCursor] = useState<unknown | null>(null);
  const [accessCodesHasMore, setAccessCodesHasMore] = useState(false);
  const [parentLinkedTeamsLoaded, setParentLinkedTeamsLoaded] = useState(false);
  const [loadedNotificationTeamId, setLoadedNotificationTeamId] = useState('');
  const [generatedInviteMetadata, setGeneratedInviteMetadata] = useState<{ email: string; phone: string; type: string }>({ email: '', phone: '', type: 'friend_invite' });
  const ownedPhotoPreviewUrlRef = useRef<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const photoSelectionIdRef = useRef(0);
  const photoFileRef = useRef<File | null>(null);
  const photoUrlRef = useRef('');
  const photoPathRef = useRef('');
  const photoChangedRef = useRef(false);
  const profilePhotoOwnershipLoadedRef = useRef(useAuthProfile);
  const profileHydratedRef = useRef(useAuthProfile);
  const selectedTeamIdRef = useRef('');
  const notificationPreferenceDraftsByTeamIdRef = useRef<Record<string, NotificationPreferences>>({});

  const revokeOwnedPhotoPreviewUrl = () => {
    const activePreviewUrl = ownedPhotoPreviewUrlRef.current;
    if (activePreviewUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(activePreviewUrl);
    }
    ownedPhotoPreviewUrlRef.current = null;
  };

  const displayName = fullName || user?.displayName || profile.displayName || user?.email || 'ALL PLAYS User';
  const showPasswordSection = profile.signInMethod === 'emailLink' && !profile.hasPassword;
  const updatedAt = useMemo(() => formatTimestamp(profile.updatedAt), [profile.updatedAt]);
  const signupLink = generatedCode ? buildSignupLink(generatedCode, 'friend_invite') : '';
  const visibleAccessCodes = inviteHistoryExpanded ? accessCodes : accessCodes.slice(0, collapsedInviteCount);
  const hiddenAccessCodeCount = Math.max(0, accessCodes.length - visibleAccessCodes.length);
  const canRequestAccountMerge = auth.isParent && parentLinkedTeamsLoaded && parentLinkedTeams.length > 0;
  const selectedNotificationTeam = notificationTeams.find((team) => team.id === selectedTeamId) || null;
  const alertsLoading = activeProfileSection === 'alerts' && !notificationTeamsLoaded;
  const alertsUnavailable = activeProfileSection === 'alerts' && notificationTeamsLoaded && Boolean(notificationTeamsError);
  const alertsEmpty = activeProfileSection === 'alerts' && notificationTeamsLoaded && !notificationTeamsError && notificationTeams.length === 0;
  const alertsReady = activeProfileSection === 'alerts' && notificationTeamsLoaded && !notificationTeamsError && Boolean(selectedNotificationTeam);
  const selectedTeamPreferencesHydrated = Boolean(selectedTeamId) && Object.prototype.hasOwnProperty.call(notificationPreferencesByTeamId, selectedTeamId);
  const selectedTeamPreferencesDirty = Boolean(selectedTeamId) && Object.prototype.hasOwnProperty.call(notificationPreferenceDraftsByTeamId, selectedTeamId);
  const selectedTeamPreferencesError = selectedTeamId ? notificationPreferenceErrorsByTeamId[selectedTeamId] || '' : '';
  const selectedTeamPreferencesLoading = alertsReady && Boolean(selectedTeamId) && !selectedTeamPreferencesHydrated && !selectedTeamPreferencesError;
  const pushEnabled = pushPermissionStatus?.state === 'enabled';
  const pushBlocked = pushPermissionStatus?.state === 'blocked';
  const pushUnsupported = pushPermissionStatus?.state === 'unsupported';
  const pushBlockedInBrowser = pushBlocked && !pushPermissionStatus?.canOpenSettings;
  const profileSectionRoute = getProfileSectionRoute(activeProfileSection);
  const profileSectionReady = !loading && (
    activeProfileSection === 'alerts'
      ? notificationTeamsLoaded && !pushPermissionLoading && !selectedTeamPreferencesLoading
      : activeProfileSection === 'invites'
        ? accessCodesLoaded
        : true
  );
  const profileSectionError = activeProfileSection === 'alerts'
    ? notificationTeamsError || selectedTeamPreferencesError
    : '';

  useViewLoadTimer({
    viewName: `profile ${activeProfileSection}`,
    route: profileSectionRoute,
    ready: profileSectionReady,
    resetKey: `${user?.uid || 'anonymous'}:${activeProfileSection}:${activeProfileSection === 'alerts' ? selectedTeamId : ''}`,
    disabled: !user,
    getBaseMeta: () => ({
      page: 'profile',
      section: activeProfileSection,
      selectedTeamId: activeProfileSection === 'alerts' ? selectedTeamId : ''
    }),
    getCompleteMeta: () => ({
      section: activeProfileSection,
      hasDisplayName: Boolean(fullName || profile.displayName || user?.displayName),
      hasPhone: Boolean(phone),
      hasPhoto: Boolean(photoUrl || photoPreview),
      emailVerified: Boolean(user?.emailVerified),
      signInMethod: profile.signInMethod || '',
      hasPassword: Boolean(profile.hasPassword),
      notificationTeamCount: notificationTeams.length,
      selectedTeamId: activeProfileSection === 'alerts' ? selectedTeamId : '',
      preferencesLoaded: activeProfileSection === 'alerts' ? Boolean(selectedTeamId && selectedTeamPreferencesHydrated) : false,
      accessCodeCount: accessCodes.length,
      error: profileSectionError || undefined
    })
  });

  const loadNotificationPreferencesOnce = useCallback((userId: string, teamId: string) => {
    const activeRequest = notificationPreferenceLoadRequestsRef.current[teamId];
    if (activeRequest) {
      return activeRequest;
    }

    const request = loadNotificationPreferences(userId, teamId).finally(() => {
      if (notificationPreferenceLoadRequestsRef.current[teamId] === request) {
        delete notificationPreferenceLoadRequestsRef.current[teamId];
      }
    });

    notificationPreferenceLoadRequestsRef.current[teamId] = request;
    return request;
  }, []);

  const refreshPushPermissionStatus = useCallback(async (options: { silent?: boolean } = {}) => {
    if (activeProfileSection !== 'alerts') {
      setPushPermissionStatus(null);
      setPushPermissionLoading(false);
      return null;
    }

    if (!options.silent) {
      setPushPermissionLoading(true);
    }

    try {
      const pushService = await loadPushService();
      const nextStatus = await pushService.getPushNotificationPermissionStatus();
      setPushPermissionStatus(nextStatus);
      return nextStatus;
    } catch (error) {
      logger.warn('Unable to load push permission state.', { error });
      setPushPermissionStatus({
        state: 'unsupported',
        isNative,
        platform: isNative ? 'native' : 'web',
        canPrompt: false,
        canOpenSettings: false
      });
      return null;
    } finally {
      setPushPermissionLoading(false);
    }
  }, [activeProfileSection, isNative]);

  const focusProfileSection = (sectionId: ProfileSectionId) => {
    setActiveProfileSection(sectionId);
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  };

  useEffect(() => {
    return () => {
      revokeOwnedPhotoPreviewUrl();
    };
  }, []);

  useEffect(() => {
    selectedTeamIdRef.current = selectedTeamId;
  }, [selectedTeamId]);

  useEffect(() => {
    setActiveProfileSection((current) => current === searchSection ? current : searchSection);

    if (searchSection !== 'alerts') {
      setSelectedTeamId((current) => current ? '' : current);
      return;
    }

    if (searchParams.has('teamId')) {
      setSelectedTeamId((current) => current === initialUrlTeamId ? current : initialUrlTeamId);
    }
  }, [initialUrlTeamId, searchParams, searchSection]);

  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      if (!user) {
        return;
      }

      photoSelectionIdRef.current += 1;
      profilePhotoOwnershipLoadedRef.current = false;
      profileHydratedRef.current = false;
      setProfileHydrated(false);
      setProfilePhotoOwnershipLoaded(false);
      setPhotoChooserOpen(false);
      setLoading(!useAuthProfile);
      setProfileStatus(null);
      setNotificationStatus(null);
      setInviteStatus(null);
      setAccountMergeStatus(null);
      setNotificationTeams([]);
      setNotificationTeamsLoaded(false);
      setPushPermissionStatus(null);
      setPushPermissionLoading(false);
      setNotificationPreferences(emptyPreferences);
      setNotificationPreferencesByTeamId({});
      setLoadedNotificationTeamId('');
      setSelectedTeamId('');
      setAccessCodes([]);
      setInviteActionStatus('');
      setAccessCodesLoaded(false);
      setAccessCodesLoadingMore(false);
      setAccessCodesPageCursor(null);
      setAccessCodesHasMore(false);
      setParentLinkedTeams([]);
      setParentLinkedTeamsLoaded(false);
      setAccountMergeExpanded(false);
      setAccountMergeEmail('');

      try {
        // Seed form fields whenever authentication loaded the profile document.
        // Optional field presence cannot distinguish a valid profile from fallback data.
        const seededProfile = auth.profile;
        const profileLoadSource = useAuthProfile ? 'auth-profile' : 'profile-document';
        const initialLoadTimer = startAppInitialLoadTimer('profile', {
          route: 'profile',
          source: profileLoadSource
        });
        let initialLoadTelemetryRecorded = false;
        let loadedProfile: ProfileDocument;
        let loadedPhotoOwnership = false;
        if (useAuthProfile) {
          loadedProfile = seededProfile as ProfileDocument;
          loadedPhotoOwnership = true;
        } else {
          try {
            loadedProfile = await loadProfileDocument(user.uid);
            loadedPhotoOwnership = true;
          } catch (error) {
            logger.warn('Unable to load profile.', { error });
            if (!cancelled) {
              setProfileStatus({ message: 'Profile details could not be loaded yet. Load your profile details before saving.', tone: 'error' });
              initialLoadTimer.end({
                error
              });
              initialLoadTelemetryRecorded = true;
            }
            loadedProfile = {} as ProfileDocument;
          }
        }

        if (cancelled) {
          return;
        }

        if (!initialLoadTelemetryRecorded) {
          initialLoadTimer.end({
            hasDisplayName: Boolean(loadedProfile.fullName || loadedProfile.displayName || user.displayName),
            hasPhone: Boolean(loadedProfile.phone),
            hasPhoto: Boolean(loadedProfile.photoUrl)
          });
        }

        revokeOwnedPhotoPreviewUrl();
        setProfile(loadedProfile);
        setFullName(loadedProfile.fullName || user.displayName || '');
        setPhone(loadedProfile.phone || '');
        photoUrlRef.current = loadedProfile.photoUrl || '';
        photoPathRef.current = loadedProfile.photoPath || '';
        photoFileRef.current = null;
        photoChangedRef.current = false;
        profilePhotoOwnershipLoadedRef.current = loadedPhotoOwnership;
        setProfilePhotoOwnershipLoaded(loadedPhotoOwnership);
        profileHydratedRef.current = loadedPhotoOwnership;
        setProfileHydrated(loadedPhotoOwnership);
        setPhotoUrl(resolveTrustedAvatarUrl(loadedProfile.photoUrl) || '');
        setPhotoPreview(resolveTrustedAvatarUrl(loadedProfile.photoUrl) || '');
        setPhotoFile(null);
        setPhotoChanged(false);
        setProfileSaveNeedsRefresh(false);
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadProfile();
    return () => {
      cancelled = true;
    };
  }, [auth.profile, profileLoadRetryNonce, useAuthProfile, user]);

  useEffect(() => {
    void refreshPushPermissionStatus();
  }, [refreshPushPermissionStatus]);

  useEffect(() => {
    if (activeProfileSection !== 'alerts') {
      return;
    }

    const refreshOnReturn = () => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      void refreshPushPermissionStatus({ silent: true });
    };

    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);

    return () => {
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [activeProfileSection, refreshPushPermissionStatus]);

  useEffect(() => {
    let cancelled = false;

    async function loadAlertsData() {
      if (!user || activeProfileSection !== 'alerts' || notificationTeamsLoaded) {
        return;
      }

      try {
        const teams = await loadNotificationTeams(user.uid, user.email);

        if (cancelled) {
          return;
        }

        setNotificationTeamsError('');
        const fallbackTeamId = teams[0]?.id || '';
        const preferredTeamId = initialUrlTeamId && teams.some((team) => team.id === initialUrlTeamId)
          ? initialUrlTeamId
          : fallbackTeamId;
        const initialTeamId = preferredTeamId;

        setNotificationTeams(teams);
        setSelectedTeamId((current) => {
          if (current && teams.some((team) => team.id === current)) {
            return current;
          }
          return initialTeamId;
        });
        setNotificationTeamsLoaded(true);

        if (!initialTeamId) {
          return;
        }

        try {
          const firstPrefs = await loadNotificationPreferencesOnce(user.uid, initialTeamId);
          if (!cancelled) {
            if (selectedTeamIdRef.current === initialTeamId) {
              setNotificationPreferences(firstPrefs);
              setLoadedNotificationTeamId(initialTeamId);
            }
            setNotificationPreferencesByTeamId((current) => ({ ...current, [initialTeamId]: firstPrefs }));
            setNotificationPreferenceErrorsByTeamId((current) => {
              const { [initialTeamId]: _ignored, ...rest } = current;
              return rest;
            });
          }
        } catch (error) {
          // Don't set loadedNotificationTeamId on error so loadPreferences effect can retry
          if (!cancelled) {
            const message = getLoadErrorMessage(error, 'Unable to load notification preferences.');
            setNotificationPreferenceErrorsByTeamId((current) => ({ ...current, [initialTeamId]: message }));
            setNotificationStatus({ message: 'Unable to load notification preferences.', tone: 'error' });
          }
        }
      } catch (error) {
        logger.warn('Unable to load notification teams.', { error });
        if (!cancelled) {
          setNotificationTeams([]);
          setSelectedTeamId('');
          setNotificationPreferences(emptyPreferences);
          setNotificationPreferencesByTeamId({});
          setNotificationPreferenceErrorsByTeamId({});
          setLoadedNotificationTeamId('');
          setNotificationTeamsError(getLoadErrorMessage(error, 'Unable to load teams for notifications.'));
          setNotificationTeamsLoaded(true);
          setNotificationStatus(null);
        }
      }
    }

    loadAlertsData();
    return () => {
      cancelled = true;
    };
  }, [activeProfileSection, initialUrlTeamId, loadNotificationPreferencesOnce, notificationTeamsLoaded, user]);

  useEffect(() => {
    let cancelled = false;

    async function loadPreferences() {
      if (!user || activeProfileSection !== 'alerts' || !notificationTeamsLoaded) {
        return;
      }
      if (!selectedTeamId) {
        setNotificationPreferences(emptyPreferences);
        setLoadedNotificationTeamId('');
        return;
      }
      const cachedPreferences = notificationPreferencesByTeamId[selectedTeamId];
      if (cachedPreferences) {
        setNotificationPreferences(notificationPreferenceDraftsByTeamId[selectedTeamId] || cachedPreferences);
        setLoadedNotificationTeamId(selectedTeamId);
        return;
      }

      try {
        const preferences = await loadNotificationPreferencesOnce(user.uid, selectedTeamId);
        if (!cancelled) {
          setNotificationPreferences(preferences);
          setNotificationPreferencesByTeamId((current) => ({ ...current, [selectedTeamId]: preferences }));
          setNotificationPreferenceErrorsByTeamId((current) => {
            const { [selectedTeamId]: _ignored, ...rest } = current;
            return rest;
          });
          setLoadedNotificationTeamId(selectedTeamId);
          setNotificationPreferencesErrorTeamId((current) => (current === selectedTeamId ? null : current));
        }
      } catch (error) {
        logger.warn('Unable to load notification preferences.', { error });
        if (!cancelled) {
          setNotificationPreferences(emptyPreferences);
          setNotificationPreferenceErrorsByTeamId((current) => ({
            ...current,
            [selectedTeamId]: getLoadErrorMessage(error, 'Unable to load notification preferences.')
          }));
          setLoadedNotificationTeamId((current) => current === selectedTeamId ? '' : current);
          setNotificationPreferencesErrorTeamId(selectedTeamId);
          setNotificationStatus({ message: 'Alerts unavailable — couldn’t load this team’s preferences.', tone: 'error' });
        }
      }
    }

    loadPreferences();
    return () => {
      cancelled = true;
    };
  }, [activeProfileSection, loadNotificationPreferencesOnce, notificationPreferenceDraftsByTeamId, notificationPreferencesByTeamId, notificationTeamsLoaded, selectedTeamId, user, notificationPreferencesReloadNonce]);

  useEffect(() => {
    let cancelled = false;

    async function loadInvitesData() {
      if (!user || activeProfileSection !== 'invites' || accessCodesLoaded) {
        return;
      }

      try {
        const page = await loadProfileAccessCodesPage(user.uid, { pageSize: collapsedInviteCount }).catch((error) => {
          logger.warn('Unable to load access codes.', { error });
          setInviteStatus({ message: 'Unable to load invite history.', tone: 'error' });
          return { codes: [], nextCursor: null };
        });

        if (!cancelled) {
          setAccessCodes(page.codes);
          setAccessCodesPageCursor(page.nextCursor);
          setAccessCodesHasMore(Boolean(page.nextCursor));
          setAccessCodesLoaded(true);
        }
      } catch {
        // no-op: handled inline above
      }
    }

    loadInvitesData();
    return () => {
      cancelled = true;
    };
  }, [accessCodesLoaded, activeProfileSection, user]);

  const loadMoreInviteHistory = useCallback(async () => {
    if (!user || accessCodesLoadingMore) {
      return;
    }
    if (inviteHistoryExpanded && !accessCodesHasMore) {
      setInviteHistoryExpanded(false);
      return;
    }

    setInviteHistoryExpanded(true);
    if (!accessCodesHasMore) {
      return;
    }

    setAccessCodesLoadingMore(true);
    setInviteStatus(null);
    try {
      const page = await loadProfileAccessCodesPage(user.uid, {
        cursor: accessCodesPageCursor,
        pageSize: collapsedInviteCount
      });
      setAccessCodes((current) => {
        const nextById = new Map(current.map((code) => [code.id || code.code, code]));
        page.codes.forEach((code) => nextById.set(code.id || code.code, code));
        return Array.from(nextById.values());
      });
      setAccessCodesPageCursor(page.nextCursor);
      setAccessCodesHasMore(Boolean(page.nextCursor));
      setAccessCodesLoaded(true);
    } catch (error) {
      logger.warn('Unable to load more access codes.', { error });
      setInviteStatus({ message: 'Unable to load more invite history.', tone: 'error' });
    } finally {
      setAccessCodesLoadingMore(false);
    }
  }, [accessCodesHasMore, accessCodesLoadingMore, accessCodesPageCursor, inviteHistoryExpanded, user]);

  useEffect(() => {
    let cancelled = false;

    async function loadParentLinkedTeams() {
      if (!user || !auth.isParent || activeProfileSection !== 'account' || parentLinkedTeamsLoaded) {
        return;
      }

      try {
        const teams = await loadParentTeams(user.uid);

        if (!cancelled) {
          setParentLinkedTeams(teams);
          setParentLinkedTeamsLoaded(true);
        }
      } catch (error) {
        logger.warn('Unable to load parent-linked teams.', { error });
        if (!cancelled) {
          setParentLinkedTeams([]);
          setParentLinkedTeamsLoaded(true);
          setAccountMergeStatus({ message: 'Unable to load account merge options right now.', tone: 'error' });
        }
      }
    }

    loadParentLinkedTeams();
    return () => {
      cancelled = true;
    };
  }, [activeProfileSection, auth.isParent, parentLinkedTeamsLoaded, user]);

  const applySelectedPhoto = (file: File) => {
    if (!profilePhotoOwnershipLoadedRef.current) {
      setProfileStatus({ message: 'Profile photo details could not be loaded. Refresh before changing the photo.', tone: 'error' });
      return;
    }
    if (!file) {
      return;
    }

    if (!file.type.startsWith('image/')) {
      setProfileStatus({ message: 'Choose an image file.', tone: 'error' });
      return;
    }

    const nextPhotoPreviewUrl = URL.createObjectURL(file);
    revokeOwnedPhotoPreviewUrl();
    ownedPhotoPreviewUrlRef.current = nextPhotoPreviewUrl;
    photoFileRef.current = file;
    photoChangedRef.current = true;
    setPhotoFile(file);
    setPhotoPreview(nextPhotoPreviewUrl);
    setPhotoChanged(true);
    setProfileStatus(null);
  };

  const prepareSelectedPhoto = async (file: File, options: { normalize?: boolean } = {}) => {
    if (!profilePhotoOwnershipLoadedRef.current) {
      setProfileStatus({ message: 'Profile photo details could not be loaded. Refresh before changing the photo.', tone: 'error' });
      return;
    }
    if (!file) {
      return;
    }

    if (!file.type.startsWith('image/')) {
      setProfileStatus({ message: 'Choose an image file.', tone: 'error' });
      return;
    }

    const selectionId = photoSelectionIdRef.current + 1;
    photoSelectionIdRef.current = selectionId;

    try {
      const nextFile = options.normalize === false ? file : await import('../lib/profilePhotoService').then((m) => m.normalizeProfilePhoto(file));
      if (photoSelectionIdRef.current !== selectionId) {
        return;
      }
      applySelectedPhoto(nextFile);
    } catch (error: any) {
      if (photoSelectionIdRef.current !== selectionId) {
        return;
      }
      setProfileStatus({ message: error?.message || 'Profile photo could not be prepared right now.', tone: 'error' });
    }
  };

  const handlePhotoChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      await prepareSelectedPhoto(file);
    }
    event.target.value = '';
  };

  const handleNativePhotoChoice = async (source: ProfilePhotoSource) => {
    if (!profilePhotoOwnershipLoadedRef.current) {
      setProfileStatus({ message: 'Profile photo details could not be loaded. Refresh before changing the photo.', tone: 'error' });
      setPhotoChooserOpen(false);
      return;
    }
    setBusy('photo-acquire');
    setProfileStatus(null);

    try {
      const { acquireProfilePhoto } = await import('../lib/profilePhotoService');
      const file = await acquireProfilePhoto(source);
      await prepareSelectedPhoto(file, { normalize: false });
      setPhotoChooserOpen(false);
    } catch (error: any) {
      if (error?.code === 'cancelled') {
        setPhotoChooserOpen(false);
        return;
      }
      if (error?.code === 'unavailable' && source === 'photos') {
        photoInputRef.current?.click();
        setPhotoChooserOpen(false);
        return;
      }
      const message = error?.code === 'permission-denied'
        ? source === 'camera'
          ? 'Camera permission was denied. Allow camera access to take a new profile photo.'
          : 'Photo permission was denied. Allow photo library access to choose a profile photo.'
        : error?.message || 'Profile photo could not be updated right now.';
      setProfileStatus({ message, tone: 'error' });
      setPhotoChooserOpen(false);
    } finally {
      setBusy('');
    }
  };

  const removePhoto = () => {
    if (!profilePhotoOwnershipLoadedRef.current) {
      setProfileStatus({ message: 'Profile photo details could not be loaded. Refresh before changing the photo.', tone: 'error' });
      return;
    }
    photoSelectionIdRef.current += 1;
    revokeOwnedPhotoPreviewUrl();
    photoFileRef.current = null;
    photoUrlRef.current = '';
    photoChangedRef.current = true;
    setPhotoFile(null);
    setPhotoUrl('');
    setPhotoPreview('');
    setPhotoChanged(true);
    setProfileStatus(null);
  };

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (!user) {
      return;
    }
    if (!profileHydratedRef.current) {
      setProfileStatus({ message: 'Profile details could not be loaded yet. Load your profile details before saving.', tone: 'error' });
      return;
    }
    if (profileSaveNeedsRefresh) {
      setProfileStatus({
        message: 'Refresh the profile before retrying this save so the preserved photo can be reconciled safely.',
        tone: 'error'
      });
      return;
    }

    setBusy('profile');
    setProfileStatus(null);

    let saveStage: 'upload' | 'document' = 'document';
    try {
      const trimmedFullName = fullName.trim();
      const trimmedPhone = phone.trim();
      const selectedPhotoFile = photoFileRef.current;
      const selectedPhotoChanged = photoChangedRef.current;
      const photoOwnershipLoaded = profilePhotoOwnershipLoadedRef.current;
      if (selectedPhotoChanged && !photoOwnershipLoaded) {
        throw new Error('Profile photo details could not be loaded. Refresh before changing the photo.');
      }
      let nextPhotoUrl = photoUrlRef.current || '';
      const previousPhotoPath = photoPathRef.current || '';
      let nextPhotoPath = previousPhotoPath;
      let newlyUploadedPhotoPath = '';
      if (selectedPhotoChanged && selectedPhotoFile) {
        saveStage = 'upload';
        setProfileStatus({ message: 'Uploading photo...', tone: 'neutral' });
        const { uploadProfilePhoto } = await import('../lib/profilePhotoService');
        const upload = await uploadProfilePhoto(selectedPhotoFile, user.uid);
        nextPhotoUrl = upload.url;
        nextPhotoPath = upload.path;
        newlyUploadedPhotoPath = nextPhotoPath;
        // Keep the completed upload available if the profile document save fails.
        // A retry should attach this object instead of uploading a duplicate.
        photoUrlRef.current = nextPhotoUrl;
        photoPathRef.current = nextPhotoPath;
        photoFileRef.current = null;
        setPhotoFile(null);
      }

      if (selectedPhotoChanged && !selectedPhotoFile) {
        nextPhotoPath = '';
      }

      saveStage = 'document';
      const nextProfileWrite = {
        fullName: trimmedFullName,
        phone: trimmedPhone,
        ...(selectedPhotoChanged && photoOwnershipLoaded ? {
          photoUrl: nextPhotoUrl || null,
          ...((selectedPhotoChanged || nextPhotoPath) ? { photoPath: nextPhotoPath || null } : {})
        } : {})
      };
      try {
        await saveProfileDocument(user.uid, nextProfileWrite);
      } catch (documentError) {
        const authoritativeProfile = await loadProfileDocument(user.uid).catch(() => null);
        if (!authoritativeProfile) {
          setProfileSaveNeedsRefresh(true);
          setProfileStatus({
            message: 'The profile save status is unknown. The new photo was preserved; refresh before retrying.',
            tone: 'error'
          });
          return;
        }
        const committed = String(authoritativeProfile.photoUrl || '') === nextPhotoUrl
          && String(authoritativeProfile.photoPath || '') === nextPhotoPath;
        if (!committed) {
          if (newlyUploadedPhotoPath) {
            const { deleteProfilePhoto } = await import('../lib/profilePhotoService');
            await deleteProfilePhoto(newlyUploadedPhotoPath).catch(() => undefined);
          }
          photoUrlRef.current = authoritativeProfile.photoUrl || '';
          photoPathRef.current = authoritativeProfile.photoPath || '';
          photoFileRef.current = selectedPhotoFile;
          throw documentError;
        }
      }

      if (previousPhotoPath && previousPhotoPath !== nextPhotoPath) {
        const { deleteProfilePhoto } = await import('../lib/profilePhotoService');
        await deleteProfilePhoto(previousPhotoPath).catch(() => undefined);
      }

      const nextProfile: ProfileDocument = {
        ...profile,
        email: user.email || profile.email,
        fullName: trimmedFullName,
        displayName: trimmedFullName,
        phone: trimmedPhone,
        ...(photoOwnershipLoaded ? {
          photoUrl: nextPhotoUrl || '',
          photoPath: nextPhotoPath || null
        } : {}),
        updatedAt: new Date()
      };
      revokeOwnedPhotoPreviewUrl();
      setProfile(nextProfile);
      if (photoOwnershipLoaded) {
        photoUrlRef.current = nextProfile.photoUrl || nextPhotoUrl || '';
        photoPathRef.current = nextProfile.photoPath || nextPhotoPath || '';
      }
      photoFileRef.current = null;
      photoChangedRef.current = false;
      if (photoOwnershipLoaded) {
        setPhotoUrl(resolveTrustedAvatarUrl(nextProfile.photoUrl) || '');
        setPhotoPreview(resolveTrustedAvatarUrl(nextProfile.photoUrl) || '');
      }
      setPhotoFile(null);
      setPhotoChanged(false);
      setProfileStatus({ message: 'Profile saved.', tone: 'success' });
      void auth.refresh().catch((error) => {
        logger.warn('Unable to refresh auth after profile save.', { error });
      });
    } catch (error: any) {
      setProfileStatus({ message: formatProfileSaveError(error, saveStage), tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const resendVerification = async () => {
    if (resendCooldown > 0) return;
    setBusy('verification');
    setVerificationStatus(null);

    try {
      await resendVerificationEmail();
      setVerificationStatus({
        message: `Verification email queued for ${user?.email || 'your inbox'}. It can take a couple of minutes — check spam too.`,
        tone: 'success'
      });
      setResendCooldown(60);
    } catch (error) {
      setVerificationStatus({ message: describeAuthError(error), tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const refreshVerification = async () => {
    setBusy('refresh-verification');
    setVerificationStatus(null);

    try {
      await reloadCurrentUser();
      await auth.refresh();
      setVerificationStatus({ message: 'Verification status refreshed.', tone: 'success' });
    } catch (error) {
      setVerificationStatus({ message: describeAuthError(error), tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const retryNotificationPreferences = () => {
    if (!selectedTeamId) return;
    setNotificationStatus(null);
    setNotificationPreferencesErrorTeamId(null);
    setNotificationPreferencesByTeamId((current) => {
      if (!Object.prototype.hasOwnProperty.call(current, selectedTeamId)) return current;
      const next = { ...current };
      delete next[selectedTeamId];
      return next;
    });
    setNotificationPreferencesReloadNonce((nonce) => nonce + 1);
  };

  const saveNotifications = async () => {
    if (!user || !selectedTeamId) {
      setNotificationStatus({ message: 'Select a team first.', tone: 'error' });
      return;
    }
    if (!selectedTeamPreferencesHydrated) {
      setNotificationStatus({ message: 'Wait for this team’s alert preferences to finish loading.', tone: 'error' });
      return;
    }

    const teamId = selectedTeamId;
    const submittedDraft = notificationPreferenceDraftsByTeamId[teamId] || notificationPreferences;

    setBusy('notifications');
    setNotificationStatus(null);

    try {
      const saved = await saveNotificationPreferences(user.uid, teamId, submittedDraft);
      const latestDraft = notificationPreferenceDraftsByTeamIdRef.current[teamId];
      const submittedDraftIsCurrent = !latestDraft || latestDraft === submittedDraft;
      if (selectedTeamIdRef.current === teamId && submittedDraftIsCurrent) {
        setNotificationPreferences(saved);
      }
      setNotificationPreferencesByTeamId((current) => ({ ...current, [teamId]: saved }));
      if (latestDraft === submittedDraft) {
        const { [teamId]: _ignoredDraft, ...remainingDrafts } = notificationPreferenceDraftsByTeamIdRef.current;
        notificationPreferenceDraftsByTeamIdRef.current = remainingDrafts;
        setNotificationPreferenceDraftsByTeamId(remainingDrafts);
      }
      setNotificationPreferenceErrorsByTeamId((current) => {
        const { [teamId]: _ignored, ...rest } = current;
        return rest;
      });
      setLoadedNotificationTeamId(teamId);
      setNotificationStatus({ message: 'Notification preferences saved.', tone: 'success' });
    } catch (error: any) {
      setNotificationStatus({ message: error?.message || 'Failed to save notification preferences.', tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const retryNotificationTeams = () => {
    setNotificationStatus(null);
    setNotificationTeamsError('');
    setNotificationPreferenceErrorsByTeamId({});
    setNotificationPreferencesByTeamId({});
    notificationPreferenceDraftsByTeamIdRef.current = {};
    setNotificationPreferenceDraftsByTeamId({});
    setNotificationPreferences(emptyPreferences);
    setLoadedNotificationTeamId('');
    setSelectedTeamId('');
    setNotificationTeams([]);
    setNotificationTeamsLoaded(false);
  };

  const retrySelectedTeamPreferences = () => {
    const teamId = selectedTeamId;
    if (!teamId) {
      return;
    }

    setNotificationStatus(null);
    setNotificationPreferenceErrorsByTeamId((current) => {
      const { [teamId]: _ignored, ...rest } = current;
      return rest;
    });
    setNotificationPreferencesByTeamId((current) => {
      const { [teamId]: _ignored, ...rest } = current;
      return rest;
    });
    setNotificationPreferences(emptyPreferences);
    setLoadedNotificationTeamId((current) => current === teamId ? '' : current);
  };

  const enablePushOnDevice = async () => {
    if (!user) {
      setNotificationStatus({ message: 'Sign in before enabling push notifications.', tone: 'error' });
      return;
    }

    setBusy('push-device');
    setNotificationStatus(null);

    try {
      const pushService = await loadPushService();
      const currentPermissionStatus = pushPermissionStatus || await pushService.getPushNotificationPermissionStatus();

      setPushPermissionStatus(currentPermissionStatus);

      if (currentPermissionStatus.state === 'blocked') {
        if (currentPermissionStatus.canOpenSettings) {
          await openDeviceSettingsForPush();
        } else {
          setNotificationStatus({ message: 'Notifications are blocked in this browser. Allow notifications in site settings, then check again.', tone: 'error' });
        }
        return;
      }

      if (currentPermissionStatus.state === 'unsupported') {
        setNotificationStatus({ message: 'Push notifications are not supported in this browser or device.', tone: 'error' });
        return;
      }

      if (!(await confirmPushPrimer('profile_device_push', currentPermissionStatus))) {
        return;
      }

      await pushService.enablePushNotificationsForUser(user.uid);
      await refreshPushPermissionStatus({ silent: true });
      setNotificationStatus({ message: 'Push is enabled on this device.', tone: 'success' });
    } catch (error: any) {
      await refreshPushPermissionStatus({ silent: true });
      setNotificationStatus({ message: error?.message || 'Failed to enable push on this device.', tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const openDeviceSettingsForPush = async (statusMessage = 'Open device settings, allow notifications, then return here. We will refresh this screen when you come back.') => {
    setNotificationStatus({ message: statusMessage, tone: 'neutral' });
    const pushService = await loadPushService();
    await pushService.openPushNotificationSettings();
  };

  const confirmPushPrimer = async (context: PushNotificationPrimerContext, permissionStatus: PushNotificationPermissionStatus | null) => {
    if (permissionStatus && permissionStatus.state !== 'prompt') {
      return true;
    }

    const pushService = await loadPushService();
    const accepted = await pushService.runPushNotificationPrimer(context);
    if (!accepted) {
      setNotificationStatus({ message: 'Push setup was skipped. You can turn notifications on later from Alerts.', tone: 'neutral' });
    }
    return accepted;
  };

  const turnOnGameDayAlerts = async () => {
    if (!user || !selectedTeamId) {
      setNotificationStatus({ message: 'Select a team first.', tone: 'error' });
      return;
    }
    if (!selectedTeamPreferencesHydrated) {
      setNotificationStatus({ message: 'Wait for this team’s alert preferences to finish loading.', tone: 'error' });
      return;
    }

    const teamId = selectedTeamId;

    setBusy('game-day-alerts');
    setNotificationStatus(null);

    try {
      const pushService = await loadPushService();
      const currentPermissionStatus = pushPermissionStatus || await pushService.getPushNotificationPermissionStatus();

      setPushPermissionStatus(currentPermissionStatus);

      if (currentPermissionStatus?.state === 'blocked') {
        if (currentPermissionStatus.canOpenSettings) {
          await openDeviceSettingsForPush('Notifications are turned off in device settings. Open device settings to finish turning on game-day alerts.');
        } else {
          setNotificationStatus({ message: 'Notifications are blocked in this browser. Allow notifications in site settings, then check again.', tone: 'error' });
        }
        return;
      }

      if (currentPermissionStatus?.state === 'unsupported') {
        setNotificationStatus({ message: 'Push notifications are not supported in this browser or device.', tone: 'error' });
        return;
      }

      if (!(await confirmPushPrimer('game_day_alerts', currentPermissionStatus))) {
        return;
      }

      const sourceDraft = notificationPreferenceDraftsByTeamIdRef.current[teamId];
      const currentPreferences = sourceDraft || notificationPreferencesByTeamId[teamId]
        || (loadedNotificationTeamId === teamId
          ? notificationPreferences
          : await loadNotificationPreferencesOnce(user.uid, teamId));
      const nextPreferences = normalizeNotificationPreferences({
        ...currentPreferences,
        ...gameDayDefaultPreferences
      });

      await pushService.enablePushNotificationsForUser(user.uid);
      await refreshPushPermissionStatus({ silent: true });
      const saved = await saveNotificationPreferences(user.uid, teamId, nextPreferences);
      const latestDraft = notificationPreferenceDraftsByTeamIdRef.current[teamId];
      const sourceDraftIsCurrent = latestDraft === sourceDraft;
      if (selectedTeamIdRef.current === teamId && sourceDraftIsCurrent) {
        setNotificationPreferences(saved);
      }
      setNotificationPreferencesByTeamId((current) => ({ ...current, [teamId]: saved }));
      if (sourceDraft && sourceDraftIsCurrent) {
        const { [teamId]: _ignoredDraft, ...remainingDrafts } = notificationPreferenceDraftsByTeamIdRef.current;
        notificationPreferenceDraftsByTeamIdRef.current = remainingDrafts;
        setNotificationPreferenceDraftsByTeamId(remainingDrafts);
      }
      setNotificationPreferenceErrorsByTeamId((current) => {
        const { [teamId]: _ignored, ...rest } = current;
        return rest;
      });
      setLoadedNotificationTeamId(teamId);
      setNotificationStatus({ message: 'Game-day alerts are on for this team.', tone: 'success' });
    } catch (error: any) {
      await refreshPushPermissionStatus({ silent: true });
      setNotificationStatus({ message: error?.message || 'Failed to turn on game-day alerts.', tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const sendPasswordReset = async () => {
    if (!user?.email) {
      setPasswordStatus({ message: 'No account email is loaded.', tone: 'error' });
      return;
    }

    setBusy('password-reset');
    setPasswordStatus(null);

    try {
      await sendResetEmail(user.email);
      setPasswordStatus({ message: 'Password reset email queued.', tone: 'success' });
    } catch (error) {
      setPasswordStatus({ message: describeAuthError(error), tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const setPassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordStatus(null);

    if (newPassword.length < 6) {
      setPasswordStatus({ message: 'Password must be at least 6 characters.', tone: 'error' });
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordStatus({ message: 'Passwords do not match.', tone: 'error' });
      return;
    }

    setBusy('password');

    try {
      await setCurrentUserPassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setProfile((current) => ({ ...current, hasPassword: true }));
      setPasswordStatus({ message: 'Password set successfully.', tone: 'success' });
      await auth.refresh();
    } catch (error) {
      setPasswordStatus({ message: describeAuthError(error), tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const createInviteCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!user) {
      return;
    }

    setBusy('invite');
    setInviteStatus(null);
    setInviteActionStatus('');

    try {
      const nextInviteEmail = inviteEmail.trim();
      const nextInvitePhone = invitePhone.trim();
      const targetError = getFriendInviteTargetError(nextInviteEmail, nextInvitePhone);
      if (targetError) {
        setInviteStatus({ message: targetError, tone: 'error' });
        return;
      }

      const code = await createProfileAccessCode(user.uid, nextInviteEmail, nextInvitePhone);
      setGeneratedCode(code);
      setGeneratedInviteMetadata({ email: nextInviteEmail, phone: nextInvitePhone, type: 'friend_invite' });
      setInviteEmail('');
      setInvitePhone('');
      setAccessCodes((current) => [{
        id: code,
        code,
        email: nextInviteEmail || null,
        phone: nextInvitePhone || null,
        type: 'friend_invite',
        used: false,
        createdAt: new Date()
      }, ...current.filter((entry) => entry.code !== code)]);
      setAccessCodesLoaded(true);
      setInviteHistoryExpanded(true);
      setInviteStatus({ message: 'Invite code generated.', tone: 'success' });
    } catch (error: any) {
      setInviteStatus({ message: error?.message || 'Failed to generate invite code.', tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const submitAccountMerge = async (event: FormEvent) => {
    event.preventDefault();
    if (!user?.uid) {
      return;
    }

    const secondaryEmail = normalizeEmail(accountMergeEmail);
    const primaryEmail = normalizeEmail(user.email);

    if (!secondaryEmail) {
      setAccountMergeStatus({ message: 'Enter the email address for the other account.', tone: 'error' });
      return;
    }
    if (!isValidEmail(secondaryEmail)) {
      setAccountMergeStatus({ message: 'Enter a valid email address.', tone: 'error' });
      return;
    }
    if (secondaryEmail === primaryEmail) {
      setAccountMergeStatus({ message: 'Enter a different email than the account you are signed in with.', tone: 'error' });
      return;
    }

    setBusy('account-merge');
    setAccountMergeStatus({ message: 'Preparing merge request...', tone: 'neutral' });

    try {
      await requestAccountMerge(user.uid, primaryEmail, secondaryEmail);
      setAccountMergeEmail('');
      setAccountMergeStatus({ message: 'Merge request pending verification. We will verify the other email before moving any account data.', tone: 'success' });
    } catch (error) {
      logger.error('Unable to request account merge.', { error });
      setAccountMergeStatus({ message: 'Unable to request merge right now. Please try again.', tone: 'error' });
    } finally {
      setBusy('');
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setInviteActionStatus(label);
      window.setTimeout(() => setInviteActionStatus(''), 1800);
    } catch {
      setInviteActionStatus('Copy failed');
      window.setTimeout(() => setInviteActionStatus(''), 1800);
    }
  };

  const shareInviteLink = async (code: string, metadata?: { email?: string | null; phone?: string | null; type?: string | null }) => {
    const result = await sharePublicUrl(buildInviteShareInput(code, metadata));
    if (result === 'shared') {
      setInviteActionStatus('Share sheet opened.');
      return;
    }
    if (result === 'copied') {
      setInviteActionStatus('Link copied.');
      return;
    }
    if (result === 'cancelled') {
      setInviteActionStatus('Share cancelled.');
      return;
    }
    setInviteActionStatus('Unable to share invite link.');
  };

  const handleSignOut = async () => {
    setBusy('logout');
    try {
      await auth.signOut();
      navigate('/auth', { replace: true });
    } finally {
      setBusy('');
    }
  };

  const submitAccountDeletion = async (event: FormEvent) => {
    event.preventDefault();
    if (accountDeletionConfirmation.trim().toUpperCase() !== 'DELETE') {
      setPasswordStatus({ message: 'Type DELETE to confirm permanent account deletion.', tone: 'error' });
      return;
    }

    setBusy('account-deletion');
    setPasswordStatus(null);
    setAccountDeletionError('');
    try {
      const result = await requestAccountDeletion(isNative ? 'native-app' : 'web-app', accountDeletionPassword);
      await auth.signOut();
      navigate(`/auth?deleted=requested&days=${result.completionTargetDays}`, { replace: true });
    } catch (error: any) {
      const ownedTeams = error?.details?.ownedTeams;
      const suffix = Array.isArray(ownedTeams) && ownedTeams.length
        ? ` Owned teams: ${ownedTeams.map((team: any) => team.name || team.id).join(', ')}.`
        : '';
      setPasswordStatus({
        message: `${error?.message || 'Unable to request account deletion.'}${suffix}`,
        tone: 'error'
      });
      setAccountDeletionError(`${error?.message || 'Unable to request account deletion.'}${suffix}`);
    } finally {
      setBusy('');
    }
  };

  if (!user) {
    return null;
  }

  return (
    <div className={isDesktopWeb ? 'profile-page profile-page-web' : 'space-y-4'}>
      <section className="app-card profile-summary-card p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-16 w-16 flex-none items-center justify-center overflow-hidden rounded-2xl bg-primary-50 text-primary-700">
            {photoPreview ? <AvatarImage account={photoPreview !== ownedPhotoPreviewUrlRef.current} src={photoPreview} alt="" className="h-full w-full object-cover" fallback={<UserCircle className="h-9 w-9" aria-hidden="true" />} /> : <UserCircle className="h-9 w-9" aria-hidden="true" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="app-label">Profile</div>
            <h1 className="truncate text-2xl font-black text-gray-950">{displayName}</h1>
            <p className="truncate text-sm font-semibold text-gray-600">{user.email || 'No email loaded'}</p>
            <p className="mt-1 text-xs font-bold text-gray-400">Last updated: {updatedAt}</p>
          </div>
        </div>
        <Link to="/profile" className="secondary-button mt-3 !min-h-11 text-xs">
          <UserCircle className="h-4 w-4" aria-hidden="true" />
          View public profile
        </Link>
      </section>

      <div className="profile-section-nav sticky top-24 z-30 bg-gray-50/95 py-2 backdrop-blur">
        <div className="grid grid-cols-2 gap-1 rounded-2xl border border-gray-200 bg-white p-1 shadow-sm sm:grid-cols-4">
          {profileSections.map((section) => {
            const active = activeProfileSection === section.id;
            return (
              <Link
                key={section.id}
                to={getProfileSectionRoute(section.id)}
                className={`min-h-11 rounded-xl px-3 text-sm font-black transition ${active ? 'bg-primary-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-950'}`}
                onClick={() => focusProfileSection(section.id)}
                aria-current={active ? 'page' : undefined}
              >
                {section.label}
              </Link>
            );
          })}
        </div>
      </div>

      {!isDesktopWeb ? (
        <Link
          to="/parent-tools"
          className="app-card flex items-center gap-3 p-4 transition hover:border-primary-200 hover:shadow-app-lg"
          aria-label="Open Family workflows"
        >
          <span className="flex h-11 w-11 flex-none items-center justify-center rounded-xl bg-violet-50 text-violet-700">
            <UserCircle className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-black text-gray-950">Family workflows</span>
            <span className="mt-0.5 block text-xs font-semibold leading-5 text-gray-600">Player access, household, fees, calendars, sharing, registration, and awards.</span>
          </span>
          <span className="text-sm font-black text-primary-700" aria-hidden="true">Open</span>
        </Link>
      ) : null}

      {activeProfileSection === 'account' ? (
      <section className="app-card p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="app-label">Account profile</div>
            <h2 className="mt-1 app-section-title">Your Account</h2>
          </div>
          {loading ? <Loader2 className="h-5 w-5 animate-spin text-primary-600" aria-hidden="true" /> : null}
        </div>

        {!loading && !profileHydrated ? (
          <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4" role="alert" aria-live="polite">
            <p className="text-sm font-semibold leading-6 text-rose-800">{profileStatus?.message || 'Profile details could not be loaded yet. Load your profile details before saving.'}</p>
            <button type="button" className="primary-button mt-3 !min-h-9 text-xs" onClick={() => setProfileLoadRetryNonce((current) => current + 1)}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Retry profile load
            </button>
          </div>
        ) : null}

        <form className="mt-4 space-y-4" onSubmit={saveProfile}>
          <fieldset disabled={loading || !profileHydrated}>
          <div className="flex flex-wrap items-center gap-3">
            {isNative ? (
              <>
                <button type="button" className="secondary-button" onClick={() => setPhotoChooserOpen(true)} disabled={busy === 'photo-acquire' || !profilePhotoOwnershipLoaded}>
                  {busy === 'photo-acquire' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="h-4 w-4" aria-hidden="true" />}
                  Choose photo
                </button>
                <input ref={photoInputRef} type="file" accept="image/*" className="sr-only" onChange={handlePhotoChange} tabIndex={-1} aria-hidden="true" disabled={!profilePhotoOwnershipLoaded} />
              </>
            ) : (
              <label className={`secondary-button ${profilePhotoOwnershipLoaded ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`} aria-disabled={!profilePhotoOwnershipLoaded}>
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                Choose photo
                <input ref={photoInputRef} type="file" accept="image/*" className="sr-only" onChange={handlePhotoChange} disabled={!profilePhotoOwnershipLoaded} />
              </label>
            )}
            {photoPreview ? (
              <button type="button" className="ghost-button" onClick={removePhoto} disabled={!profilePhotoOwnershipLoaded}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Remove
              </button>
            ) : null}
          </div>

          <label className="block">
            <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-[0.04em] text-gray-500">Email</span>
            <input className="auth-input bg-gray-100 text-gray-600" value={user.email || ''} disabled />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-[0.04em] text-gray-500">Full name</span>
              <input className="auth-input" value={fullName} onChange={(event) => setFullName(event.target.value)} placeholder="Your name" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-[0.04em] text-gray-500">Phone</span>
              <input className="auth-input" type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="123-456-7890" />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="primary-button" disabled={busy === 'profile' || profileSaveNeedsRefresh || loading || !profileHydrated}>
              {busy === 'profile' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              Save profile
            </button>
            <StatusMessage status={profileHydrated ? profileStatus : null} />
          </div>
          </fieldset>
        </form>

        {auth.isParent ? (
          <div className="mt-6 border-t border-gray-200 pt-6">
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
              <div>
                <h3 className="text-base font-black text-gray-900">Merge another account</h3>
                <p className="mt-1 text-sm font-semibold leading-6 text-gray-600">Request a merge for another ALL PLAYS account you own. We will verify that email before any account data moves.</p>
              </div>
              {!parentLinkedTeamsLoaded ? (
                <button type="button" className="secondary-button shrink-0" disabled>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Checking availability
                </button>
              ) : canRequestAccountMerge && !accountMergeExpanded ? (
                <button
                  type="button"
                  className="secondary-button shrink-0"
                  onClick={() => {
                    setAccountMergeExpanded(true);
                    setAccountMergeStatus(null);
                  }}
                >
                  Merge another account
                </button>
              ) : null}
            </div>

            {parentLinkedTeamsLoaded && parentLinkedTeams.length === 0 ? (
              <StatusMessage status={accountMergeStatus || { message: 'No parent-linked teams are available for account merge.', tone: 'neutral' }} className="mt-4 block" />
            ) : accountMergeExpanded ? (
              <form className="mt-4 space-y-3 rounded-2xl border border-gray-200 bg-gray-50 p-4" onSubmit={submitAccountMerge} noValidate>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-[0.04em] text-gray-500">Secondary account email</span>
                  <input
                    className="auth-input"
                    type="email"
                    aria-label="Secondary account email"
                    value={accountMergeEmail}
                    onChange={(event) => setAccountMergeEmail(event.target.value)}
                    placeholder="other-email@example.com"
                    autoComplete="email"
                  />
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="submit" className="primary-button" disabled={busy === 'account-merge'}>
                    {busy === 'account-merge' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
                    Request merge
                  </button>
                  <StatusMessage status={accountMergeStatus} />
                </div>
              </form>
            ) : null}
          </div>
        ) : null}
      </section>
      ) : null}

      {activeProfileSection === 'alerts' ? (
      <section className={`app-card p-4 ${selectedTeamPreferencesDirty && !isDesktopWeb ? 'mobile-profile-notification-save-offset' : ''}`}>
        <div className="flex items-center gap-2 text-sm font-black text-primary-800">
          <Bell className="h-4 w-4" aria-hidden="true" />
          Notification preferences
        </div>
        <p className="mt-2 text-sm font-semibold leading-6 text-gray-600">Per-team alerts for live chat, score updates, and schedule changes.</p>

        {alertsLoading ? (
          <div className="mt-4 rounded-2xl border border-gray-200 bg-gray-50 p-4" role="status" aria-live="polite">
            <div className="flex items-center gap-2 text-sm font-black text-gray-900">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Loading your alert teams…
            </div>
            <p className="mt-2 text-sm font-semibold leading-6 text-gray-600">We are checking which teams can receive alerts on this device.</p>
          </div>
        ) : null}

        {alertsUnavailable ? (
          <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4" role="alert" aria-live="polite">
            <div className="text-sm font-black text-rose-900">Alerts unavailable</div>
            <p className="mt-2 text-sm font-semibold leading-6 text-rose-800">{notificationTeamsError || 'Unable to load teams for notifications.'}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" className="primary-button !min-h-9 text-xs" onClick={retryNotificationTeams}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Retry alerts
              </button>
              <span className="text-xs font-bold text-rose-700">Still failing? Check your connection and try again.</span>
            </div>
          </div>
        ) : null}

        {alertsEmpty ? (
          <div className="mt-4 rounded-2xl border border-dashed border-gray-300 bg-gray-50 p-4">
            <div className="text-sm font-black text-gray-900">No team alerts available yet</div>
            <p className="mt-2 text-sm font-semibold leading-6 text-gray-600">Join or create a team first, then come back here to turn on game-day and team update alerts.</p>
            <Link to="/teams" className="secondary-button mt-3 inline-flex">
              Go to My Teams
            </Link>
          </div>
        ) : null}

        {alertsReady ? (
          <>
            <div className="mt-4 grid gap-3">
              <label className="block">
                <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-[0.04em] text-gray-500">Team</span>
                <select className="auth-input" value={selectedTeamId} onChange={(event) => {
                  const nextTeamId = event.target.value;
                  setSelectedTeamId(nextTeamId);
                  setSearchParams((current) => {
                    const next = new URLSearchParams(current);
                    next.set('section', 'alerts');
                    if (nextTeamId) {
                      next.set('teamId', nextTeamId);
                    } else {
                      next.delete('teamId');
                    }
                    return next;
                  }, { replace: true });
                }}>
                  <option value="">Select a team</option>
                  {notificationTeams.map((team) => (
                    <option key={team.id} value={team.id}>{team.name || team.id}</option>
                  ))}
                </select>
              </label>
              <PushPermissionCard
                permissionStatus={pushPermissionStatus}
                loading={pushPermissionLoading}
                onOpenSettings={openDeviceSettingsForPush}
                onRefresh={() => void refreshPushPermissionStatus()}
              />
              <div className="rounded-2xl border border-gray-200 bg-white p-3">
                <div className="text-sm font-black text-gray-900">Device push</div>
                <p className="mt-1 text-sm font-semibold leading-6 text-gray-600">
                  {pushEnabled
                    ? 'Notifications are already allowed on this device. Refresh registration if this device recently changed accounts.'
                    : pushBlockedInBrowser
                      ? 'Notifications are blocked in this browser. Allow notifications in site settings, then check again.'
                      : pushBlocked
                        ? 'Notifications are turned off in device settings. Open settings to re-enable them for ALL PLAYS.'
                        : pushUnsupported
                          ? 'This browser or device does not support push notifications.'
                        : 'Register this device for push notifications without changing team alert preferences.'}
                </p>
                {pushUnsupported ? null : pushBlockedInBrowser ? (
                  <button type="button" className="secondary-button mt-3" onClick={() => void refreshPushPermissionStatus()}>
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Check browser settings again
                  </button>
                ) : pushBlocked ? (
                  <button type="button" className="secondary-button mt-3" onClick={() => void openDeviceSettingsForPush()}>
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    Open device settings
                  </button>
                ) : (
                  <button type="button" className="secondary-button mt-3" onClick={enablePushOnDevice} disabled={busy === 'push-device' || !user}>
                    {busy === 'push-device' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
                    {pushEnabled ? 'Refresh push registration' : 'Enable push on this device'}
                  </button>
                )}
              </div>
              <div className="rounded-2xl border border-primary-100 bg-primary-50 p-3">
                <div className="text-sm font-black text-primary-900">Game-day alerts</div>
                <p className="mt-1 text-sm font-semibold leading-6 text-primary-800">
                  {pushBlockedInBrowser
                    ? 'Notifications are blocked in this browser. Allow notifications in site settings, then check again before turning on game-day alerts.'
                    : pushBlocked
                      ? 'Notifications are blocked in device settings. Open settings, allow notifications, then return here to finish game-day alerts.'
                    : 'One tap enables push on this device and turns on schedule changes and live score updates for the selected team.'}
                </p>
                <button
                  type="button"
                  className="primary-button mt-3"
                  onClick={pushBlockedInBrowser
                    ? () => void refreshPushPermissionStatus()
                    : pushBlocked
                      ? () => void openDeviceSettingsForPush('Notifications are turned off in device settings. Open device settings to finish turning on game-day alerts.')
                      : turnOnGameDayAlerts}
                  disabled={busy === 'game-day-alerts' || !selectedTeamId || !selectedTeamPreferencesHydrated}
                >
                  {busy === 'game-day-alerts' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
                  {pushBlockedInBrowser ? 'Check browser settings again' : pushBlocked ? 'Open device settings to finish alerts' : 'Turn on game-day alerts'}
                </button>
              </div>
            </div>

            <details className="mt-3 rounded-2xl border border-gray-200 bg-white p-3" open>
              <summary className="cursor-pointer text-sm font-black text-gray-700">Customize alerts</summary>
              {selectedTeamPreferencesError ? (
                <div className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-3" role="alert" aria-live="polite">
                  <div className="text-sm font-black text-rose-900">Alerts unavailable</div>
                  <p className="mt-2 text-sm font-semibold leading-6 text-rose-800">{selectedTeamPreferencesError}</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button type="button" className="primary-button !min-h-9 text-xs" onClick={retrySelectedTeamPreferences} disabled={selectedTeamPreferencesLoading}>
                      <RefreshCw className={`h-4 w-4 ${selectedTeamPreferencesLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                      Retry alerts
                    </button>
                    <span className="text-xs font-bold text-rose-700">Team-specific alerts stay locked until saved preferences load successfully.</span>
                  </div>
                </div>
              ) : selectedTeamPreferencesLoading ? (
                <div className="mt-3 rounded-2xl border border-gray-200 bg-gray-50 p-3" role="status" aria-live="polite">
                  <div className="flex items-center gap-2 text-sm font-black text-gray-900">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Loading alerts for {selectedNotificationTeam?.name || 'this team'}…
                  </div>
                  <p className="mt-2 text-sm font-semibold leading-6 text-gray-600">Team-specific alert toggles will unlock as soon as the selected team’s saved preferences finish loading.</p>
                </div>
              ) : (
                <div className="mt-3 space-y-4">
                  {notificationPreferenceGroups.map((group) => (
                    <div key={group.id} className="rounded-2xl border border-gray-200 bg-gray-50 p-3">
                      <div className="text-xs font-black uppercase tracking-wide text-gray-500">{group.label}</div>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {group.categories.map((category) => (
                          <PreferenceToggle
                            key={category.id}
                            label={category.label}
                            checked={notificationPreferences[category.id]}
                            onChange={(checked) => {
                              if (!selectedTeamId) return;
                              const nextDraft = {
                                ...notificationPreferences,
                                [category.id]: checked
                              };
                              setNotificationPreferences(nextDraft);
                              setNotificationPreferenceDraftsByTeamId((current) => {
                                const nextDrafts = { ...current, [selectedTeamId]: nextDraft };
                                notificationPreferenceDraftsByTeamIdRef.current = nextDrafts;
                                return nextDrafts;
                              });
                              setNotificationStatus(null);
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {isDesktopWeb || !selectedTeamPreferencesDirty ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button type="button" className="primary-button" onClick={saveNotifications} disabled={busy === 'notifications' || !selectedTeamId || !selectedTeamPreferencesHydrated}>
                    {busy === 'notifications' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                    Save preferences
                  </button>
                  {selectedTeamPreferencesDirty ? (
                    <span className="text-sm font-bold text-amber-700" role="status" aria-live="polite">Unsaved changes</span>
                  ) : null}
                </div>
              ) : null}
            </details>
          </>
        ) : null}

        <StatusMessage status={notificationStatus} className="mt-3 block" />
        {!isDesktopWeb && selectedTeamPreferencesDirty && selectedNotificationTeam ? (
          <div
            className="mobile-profile-notification-save-tray"
            role="region"
            aria-label={`${selectedNotificationTeam.name || selectedNotificationTeam.id} notification preferences with unsaved changes`}
          >
            <div className="mobile-profile-notification-save-tray__surface rounded-2xl border border-amber-200 bg-white p-3 shadow-app-lg">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-black text-gray-950">{selectedNotificationTeam.name || selectedNotificationTeam.id}</div>
                  <div className="text-xs font-bold text-amber-700" role="status" aria-live="polite">Unsaved changes</div>
                </div>
                <button type="button" className="primary-button shrink-0" onClick={saveNotifications} disabled={busy === 'notifications'}>
                  {busy === 'notifications' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                  Save preferences
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>
      ) : null}

      {activeProfileSection === 'security' ? (
      <section className="app-card p-4">
        <div className="flex items-center gap-2 text-sm font-black text-primary-800">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          Account settings
        </div>
        <div className={`mt-3 rounded-xl border p-3 ${user.emailVerified ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
          <div className="flex items-center gap-2 text-sm font-black">
            {user.emailVerified ? <CheckCircle2 className="h-5 w-5 text-emerald-700" aria-hidden="true" /> : <XCircle className="h-5 w-5 text-amber-700" aria-hidden="true" />}
            <span className={user.emailVerified ? 'text-emerald-800' : 'text-amber-800'}>{user.emailVerified ? 'Email verified' : 'Email not verified'}</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {!user.emailVerified ? (
              <button type="button" className="secondary-button" onClick={resendVerification} disabled={busy === 'verification' || resendCooldown > 0}>
                {busy === 'verification' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend email'}
              </button>
            ) : null}
            <button type="button" className="ghost-button" onClick={refreshVerification} disabled={busy === 'refresh-verification'}>
              {busy === 'refresh-verification' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
              Refresh
            </button>
          </div>
          <StatusMessage status={verificationStatus} className="mt-3" />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {auth.roles.map((role) => (
            <span key={role} className="inline-flex min-h-9 items-center gap-2 rounded-full border border-primary-200 bg-primary-50 px-3 text-sm font-black text-primary-700">
              {role}
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            </span>
          ))}
        </div>

        {showPasswordSection ? (
          <form className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3" onSubmit={setPassword}>
            <div className="flex items-center gap-2 text-sm font-black text-amber-900">
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              Set a password
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <input className="auth-input" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={6} placeholder="New password" />
              <input className="auth-input" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={6} placeholder="Confirm password" />
            </div>
            <button type="submit" className="secondary-button mt-3" disabled={busy === 'password'}>
              {busy === 'password' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <KeyRound className="h-4 w-4" aria-hidden="true" />}
              Set password
            </button>
          </form>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="secondary-button" onClick={sendPasswordReset} disabled={busy === 'password-reset'}>
            <Mail className="h-4 w-4" aria-hidden="true" />
            Send password reset
          </button>
          <button type="button" className="secondary-button" onClick={auth.refresh}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh account
          </button>
          <Link to="/verify-pending" className="ghost-button">
            <Mail className="h-4 w-4" aria-hidden="true" />
            Verification page
          </Link>
          <button type="button" className="ghost-button" onClick={handleSignOut} disabled={busy === 'logout'}>
            {busy === 'logout' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <LogOut className="h-4 w-4" aria-hidden="true" />}
            Sign out
          </button>
        </div>
        <StatusMessage status={passwordStatus} className="mt-3" />

        <div className="mt-6 border-t border-rose-200 pt-5">
          <div className="text-sm font-black text-rose-900">Delete account</div>
          <p className="mt-1 text-sm font-semibold leading-6 text-gray-600">
            Permanently delete your ALL PLAYS login and personal account data. Team and player records controlled by a team remain with that team. Transfer or deactivate teams you own first.
          </p>
          <button type="button" className="mt-3 min-h-11 rounded-xl border border-rose-300 bg-white px-4 text-sm font-black text-rose-700" onClick={() => setAccountDeletionOpen(true)}>
            <Trash2 className="mr-2 inline h-4 w-4" aria-hidden="true" />
            Delete my account
          </button>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs font-black">
            <a href="https://allplays.ai/privacy.html" target="_blank" rel="noreferrer" className="text-primary-700">Privacy Policy</a>
            <a href="https://allplays.ai/terms.html" target="_blank" rel="noreferrer" className="text-primary-700">Terms</a>
            <a href="https://allplays.ai/support.html" target="_blank" rel="noreferrer" className="text-primary-700">Support</a>
          </div>
        </div>
      </section>
      ) : null}

      {activeProfileSection === 'invites' ? (
      <section className="app-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-black text-primary-800">
              <Clipboard className="h-4 w-4" aria-hidden="true" />
              Create invite
            </div>
            <p className="mt-2 text-sm font-semibold leading-6 text-gray-600">Create an invite, then share it by link or fallback code.</p>
          </div>
          {accessCodes.length ? (
            <span className="rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs font-black text-gray-600">{accessCodes.length} total</span>
          ) : null}
        </div>

        <form className="mt-4 space-y-3" onSubmit={createInviteCode}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              <span className="app-label">Recipient email</span>
              <input className="auth-input mt-1" type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="coach@example.com" aria-label="Recipient email" />
            </label>
            <label>
              <span className="app-label">Recipient phone</span>
              <input className="auth-input mt-1" type="tel" value={invitePhone} onChange={(event) => setInvitePhone(event.target.value)} placeholder="(555) 123-4567" aria-label="Recipient phone" />
            </label>
          </div>
          <p className="text-xs font-semibold leading-5 text-gray-500">Phone-only invites aren't available. Enter the recipient's email to target the invite.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="primary-button" disabled={busy === 'invite'}>
              {busy === 'invite' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
              {busy === 'invite' ? 'Creating invite...' : 'Create invite'}
            </button>
            <StatusMessage status={inviteStatus} />
          </div>
        </form>

        {generatedCode ? (
          <InviteResultCard
            code={generatedCode}
            inviteUrl={signupLink}
            recipientLabel={generatedInviteMetadata.email || generatedInviteMetadata.phone}
            emailSent={false}
            title="Invite code"
            shareTitle={`ALL PLAYS invite${generatedInviteMetadata.email ? ` for ${generatedInviteMetadata.email}` : generatedInviteMetadata.phone ? ` for ${generatedInviteMetadata.phone}` : ''}`}
            shareText={generatedInviteMetadata.email ? `Use this ALL PLAYS invite link for ${generatedInviteMetadata.email}.` : generatedInviteMetadata.phone ? `Use this ALL PLAYS invite link for ${generatedInviteMetadata.phone}.` : `Use this ALL PLAYS invite link.`}
            onStatus={setInviteActionStatus}
          />
        ) : null}

        <div className="mt-4 space-y-2">
          {accessCodes.length ? visibleAccessCodes.map((code) => (
            <AccessCodeCard key={code.id} code={code} onCopy={copyText} onShare={shareInviteLink} />
          )) : (
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm font-semibold text-gray-500">No invites created yet.</div>
          )}
        </div>

        {inviteActionStatus ? <div className="mt-3 text-sm font-black text-emerald-700">{inviteActionStatus}</div> : null}

        {accessCodesHasMore || accessCodes.length > collapsedInviteCount ? (
          <button type="button" className="ghost-button mt-3 w-full justify-center" onClick={loadMoreInviteHistory} disabled={accessCodesLoadingMore}>
            {accessCodesLoadingMore ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : inviteHistoryExpanded && !accessCodesHasMore ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
            {accessCodesLoadingMore ? 'Loading invite history...' : inviteHistoryExpanded ? (accessCodesHasMore ? 'Load more codes' : 'Show fewer codes') : `Show ${hiddenAccessCodeCount || 'more'} codes`}
          </button>
        ) : null}
      </section>
      ) : null}

      {photoChooserOpen ? (
        <Modal
          ariaLabelledBy="profile-photo-chooser-title"
          onClose={() => setPhotoChooserOpen(false)}
          overlayClassName="z-50 flex items-end bg-gray-950/40 p-0 sm:items-center sm:justify-center sm:p-4"
        >
          <section className="relative w-full rounded-t-3xl bg-white p-4 shadow-2xl sm:max-w-sm sm:rounded-2xl">
            <div className="app-label">Profile photo</div>
            <h2 id="profile-photo-chooser-title" className="mt-1 text-lg font-black text-gray-950">Choose how to update your photo</h2>
            <div className="mt-4 space-y-2">
              <button type="button" className="primary-button w-full justify-center" onClick={() => handleNativePhotoChoice('camera')} disabled={busy === 'photo-acquire'}>
                Take photo
              </button>
              <button type="button" className="secondary-button w-full justify-center" onClick={() => handleNativePhotoChoice('photos')} disabled={busy === 'photo-acquire'}>
                Choose existing photo
              </button>
              <button type="button" className="ghost-button w-full justify-center" onClick={() => setPhotoChooserOpen(false)} disabled={busy === 'photo-acquire'}>
                Cancel
              </button>
            </div>
          </section>
        </Modal>
      ) : null}
      {accountDeletionOpen ? (
        <div className="fixed inset-0 z-[90] flex items-end bg-gray-950/50 sm:items-center sm:justify-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="account-deletion-title">
          <button type="button" className="absolute inset-0 h-full w-full cursor-default" onClick={() => setAccountDeletionOpen(false)} aria-label="Cancel account deletion" />
          <form className="relative w-full rounded-t-3xl bg-white p-5 shadow-2xl sm:max-w-md sm:rounded-2xl" onSubmit={submitAccountDeletion}>
            <h2 id="account-deletion-title" className="text-xl font-black text-gray-950">Permanently delete account?</h2>
            <p className="mt-2 text-sm font-semibold leading-6 text-gray-600">This signs you out immediately and queues permanent deletion. It cannot be undone. Completion may take up to 30 days.</p>
            <label className="mt-4 block">
              <span className="app-label">Type DELETE to confirm</span>
              <input className="auth-input mt-1" value={accountDeletionConfirmation} onChange={(event) => setAccountDeletionConfirmation(event.target.value)} autoComplete="off" />
            </label>
            <label className="mt-4 block">
              <span className="app-label">Account password (email sign-in only)</span>
              <input className="auth-input mt-1" type="password" value={accountDeletionPassword} onChange={(event) => setAccountDeletionPassword(event.target.value)} autoComplete="current-password" />
            </label>
            {accountDeletionError ? <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{accountDeletionError}</p> : null}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" className="secondary-button justify-center" onClick={() => setAccountDeletionOpen(false)} disabled={busy === 'account-deletion'}>Cancel</button>
              <button type="submit" className="min-h-11 rounded-xl bg-rose-700 px-4 text-sm font-black text-white disabled:opacity-60" disabled={busy === 'account-deletion' || accountDeletionConfirmation.trim().toUpperCase() !== 'DELETE'}>
                {busy === 'account-deletion' ? 'Requesting…' : 'Delete account'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function PreferenceToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-14 items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 px-3">
      <input className="h-5 w-5 accent-primary-600" type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="text-sm font-black text-gray-700">{label}</span>
    </label>
  );
}

function PushPermissionCard({
  permissionStatus,
  loading,
  onOpenSettings,
  onRefresh
}: {
  permissionStatus: PushNotificationPermissionStatus | null;
  loading: boolean;
  onOpenSettings: (statusMessage?: string) => Promise<void>;
  onRefresh: () => void;
}) {
  if (loading && !permissionStatus) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3" role="status" aria-live="polite">
        <div className="flex items-center gap-2 text-sm font-black text-gray-900">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Checking notification access…
        </div>
      </div>
    );
  }

  if (!permissionStatus) {
    return null;
  }

  if (permissionStatus.state === 'enabled') {
    return (
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
        <div className="text-sm font-black text-emerald-900">Push is allowed on this device</div>
        <p className="mt-1 text-sm font-semibold leading-6 text-emerald-800">ALL PLAYS can refresh push registration here without sending you back through a permission prompt.</p>
      </div>
    );
  }

  if (permissionStatus.state === 'blocked') {
    if (!permissionStatus.canOpenSettings) {
      return (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
          <div className="text-sm font-black text-amber-900">Notifications are blocked in this browser</div>
          <p className="mt-1 text-sm font-semibold leading-6 text-amber-800">ALL PLAYS cannot show the browser prompt again until notifications are allowed from this site&apos;s browser settings.</p>
          <button type="button" className="ghost-button mt-3" onClick={onRefresh}>
            Check again
          </button>
        </div>
      );
    }

    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
        <div className="text-sm font-black text-amber-900">Notifications are off in device settings</div>
        <p className="mt-1 text-sm font-semibold leading-6 text-amber-800">ALL PLAYS cannot enable push until notifications are turned back on at the OS level. Open device settings, allow notifications, then return here. This screen refreshes when you come back.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="secondary-button" onClick={() => void onOpenSettings()}>
            Open device settings
          </button>
          <button type="button" className="ghost-button" onClick={onRefresh}>
            Check again
          </button>
        </div>
      </div>
    );
  }

  if (permissionStatus.state === 'unsupported') {
    return (
      <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3">
        <div className="text-sm font-black text-gray-900">Push is unavailable here</div>
        <p className="mt-1 text-sm font-semibold leading-6 text-gray-600">This browser or device cannot register for push notifications right now.</p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-primary-100 bg-primary-50 p-3">
      <div className="text-sm font-black text-primary-900">Allow notifications to finish setup</div>
      <p className="mt-1 text-sm font-semibold leading-6 text-primary-800">{permissionStatus.isNative ? 'The next step will show the iPhone or Android notification prompt.' : 'The next step will show the browser notification prompt.'} After you allow notifications, ALL PLAYS can finish device registration here.</p>
    </div>
  );
}

function AccessCodeCard({ code, onCopy, onShare }: { code: AccessCodeRecord; onCopy: (text: string, label: string) => void; onShare: (code: string, metadata?: { email?: string | null; phone?: string | null; type?: string | null }) => void }) {
  const signupLink = buildSignupLink(code.code, code.type);
  return (
    <div className={`rounded-xl border p-3 ${code.used ? 'border-gray-200 bg-gray-50' : 'border-primary-200 bg-white'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <code className="rounded-lg bg-primary-50 px-3 py-1.5 text-lg font-black tracking-widest text-primary-900">{code.code}</code>
          <span className={`rounded-full px-2 py-1 text-[11px] font-black uppercase tracking-[0.04em] ${code.used ? 'bg-gray-200 text-gray-700' : 'bg-emerald-100 text-emerald-700'}`}>{code.used ? 'Used' : 'Active'}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="ghost-button !min-h-9 !px-3 !py-1.5" onClick={() => onCopy(code.code, 'Code copied.')} aria-label={`Copy saved invite code ${code.code}`}>
            <Copy className="h-4 w-4" aria-hidden="true" />
            <span className="text-xs font-black">Copy code</span>
          </button>
          {!code.used ? (
            <button type="button" className="ghost-button !min-h-9 !px-3 !py-1.5" onClick={() => onShare(code.code, { email: code.email, phone: code.phone, type: code.type })} aria-label={`Share saved invite link for ${code.code}`}>
              <Share2 className="h-4 w-4" aria-hidden="true" />
              <span className="text-xs font-black">Share link</span>
            </button>
          ) : null}
          {!code.used ? (
            <button type="button" className="ghost-button !min-h-9 !px-3 !py-1.5" onClick={() => onCopy(signupLink, 'Link copied.')} aria-label={`Copy saved invite link for ${code.code}`}>
              <Link2 className="h-4 w-4" aria-hidden="true" />
              <span className="text-xs font-black">Copy link</span>
            </button>
          ) : null}
        </div>
      </div>
      <div className="mt-2 space-y-1 text-xs font-semibold text-gray-500">
        {code.email ? <div className="break-all">{code.email}</div> : null}
        {code.phone ? <div>{code.phone}</div> : null}
        <div>Created {formatTimestamp(code.createdAt, 'date')}</div>
        {code.used && code.usedAt ? <div className="text-emerald-700">Used {formatTimestamp(code.usedAt, 'date')}</div> : null}
      </div>
    </div>
  );
}

function StatusMessage({ status, className = '' }: { status: Status | null; className?: string }) {
  if (!status?.message) {
    return null;
  }

  const toneClass = status.tone === 'success' ? 'text-emerald-700' : status.tone === 'error' ? 'text-rose-700' : 'text-gray-600';
  return <span className={`text-sm font-bold ${toneClass} ${className}`}>{status.message}</span>;
}

function formatTimestamp(value: unknown, mode: 'date' | 'datetime' = 'datetime') {
  const date = toDate(value);
  if (!date) {
    return '—';
  }

  if (mode === 'date') {
    return date.toLocaleDateString();
  }

  return date.toLocaleString();
}

function toDate(value: any): Date | null {
  if (!value) {
    return null;
  }
  if (typeof value.toDate === 'function') {
    return value.toDate();
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value.seconds === 'number') {
    return new Date(value.seconds * 1000);
  }
  return null;
}

function buildSignupLink(code: string, inviteType?: string | null) {
  return buildAppAcceptInviteUrl(code, inviteType || 'standard');
}

function buildInviteShareInput(code: string, metadata?: { email?: string | null; phone?: string | null; type?: string | null }) {
  const recipientDetails = [metadata?.email, metadata?.phone].map((value) => String(value || '').trim()).filter(Boolean);
  const recipientLabel = recipientDetails.join(' • ');
  const signupLink = buildSignupLink(code, metadata?.type);
  return {
    title: recipientLabel ? `ALL PLAYS invite for ${recipientLabel}` : 'ALL PLAYS invite link',
    text: recipientLabel ? `Use this ALL PLAYS invite link for ${recipientLabel}.` : 'Use this ALL PLAYS invite link to join ALL PLAYS.',
    url: signupLink,
    clipboardText: signupLink
  };
}

function normalizeEmail(value: string | null | undefined) {
  return String(value || '').trim().toLowerCase();
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function formatProfileSaveError(error: any, stage: 'upload' | 'document' = 'document') {
  const message = String(error?.message || 'Profile save failed.');
  if (/requests-from-referer/i.test(message)) {
    return 'Image uploads are allowlisted for the app and local dev on localhost:8000 or localhost:8100. Refresh the app and try again.';
  }
  if (/permission|unauthori[sz]ed/i.test(message)) {
    if (stage === 'upload') {
      return 'Firebase Storage denied this profile photo upload. Refresh your session and try again.';
    }
    return 'Upload reached Firebase, but this account does not have permission to save the image.';
  }
  if (/cors/i.test(message)) {
    return 'Image upload was blocked by browser upload settings. Refresh the app and try again.';
  }
  return message;
}
