import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Camera, Loader2, RefreshCw, Save } from 'lucide-react';
import { AvatarImage } from '../components/AvatarImage';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { deleteTeamForApp, loadParentTeamDetailBootstrap, updateTeamSettingsForApp } from '../lib/teamDetailService';
import { normalizeOptionalHttpUrl, parseTeamLivestreamInput } from '../lib/teamLinks';
import { useAsyncOperation } from '../lib/useAsyncOperation';
import { useShellLayout } from '../lib/useShellLayout';
import type { AuthState } from '../lib/types';

type TeamSettingsDraft = {
  name: string;
  sport: string;
  zip: string;
  isPublic: boolean;
  photoUrl: string;
  leagueUrl: string;
  streamUrl: string;
};

const emptyDraft: TeamSettingsDraft = {
  name: '',
  sport: '',
  zip: '',
  isPublic: true,
  photoUrl: '',
  leagueUrl: '',
  streamUrl: ''
};

export function isTeamSettingsDraftDirty(current: TeamSettingsDraft, loaded: TeamSettingsDraft | null, photoFile: File | null) {
  if (!loaded) return false;
  return photoFile !== null
    || current.name !== loaded.name
    || current.sport !== loaded.sport
    || current.zip !== loaded.zip
    || current.isPublic !== loaded.isPublic
    || current.photoUrl !== loaded.photoUrl
    || current.leagueUrl !== loaded.leagueUrl
    || current.streamUrl !== loaded.streamUrl;
}

export function TeamSettings({ auth }: { auth: AuthState }) {
  const { teamId = '' } = useParams();
  const navigate = useNavigate();
  const { isDesktopWeb } = useShellLayout();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoPreviewUrlRef = useRef('');
  const activeLoadIdRef = useRef(0);
  const { loading, error, run: runPrimaryLoad } = useAsyncOperation();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [nameError, setNameError] = useState('');
  const [leagueUrlError, setLeagueUrlError] = useState('');
  const [streamUrlError, setStreamUrlError] = useState('');
  const [canManageTeam, setCanManageTeam] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [hasResolvedInitialLoad, setHasResolvedInitialLoad] = useState(false);
  const [teamName, setTeamName] = useState('Team');
  const [form, setForm] = useState<TeamSettingsDraft>(emptyDraft);
  const [loadedSnapshot, setLoadedSnapshot] = useState<TeamSettingsDraft | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState('');
  const isDirty = isTeamSettingsDraftDirty(form, loadedSnapshot, photoFile);

  useEffect(() => {
    photoPreviewUrlRef.current = photoPreviewUrl;
  }, [photoPreviewUrl]);

  const loadSettings = useCallback(async () => {
    if (!teamId) return null;

    const loadId = activeLoadIdRef.current + 1;
    activeLoadIdRef.current = loadId;

    return runPrimaryLoad(
      () => loadParentTeamDetailBootstrap(teamId, auth.user, { includeOverviewSchedule: false }),
      {
        errorMessage: 'Unable to load team settings.',
        rethrow: false,
        onSuccess: (model) => {
          if (loadId !== activeLoadIdRef.current) return;
          setCanManageTeam(model.canManageTeam);
          setIsOwner(Boolean(auth.user?.uid) && model.team.ownerId === auth.user?.uid);
          setTeamName(model.team.name || 'Team');
          const loadedDraft = {
            name: model.team.name || '',
            sport: model.team.sport === 'Sport not set' ? '' : model.team.sport,
            zip: model.team.zip || '',
            isPublic: model.team.isPublic !== false,
            photoUrl: model.team.photoUrl || '',
            leagueUrl: model.team.leagueUrl || '',
            streamUrl: model.team.streamUrl || ''
          };
          setForm(loadedDraft);
          setLoadedSnapshot(loadedDraft);
          setPhotoFile(null);
          setPhotoPreviewUrl(model.team.photoUrl || '');
        },
        onError: () => {
          if (loadId !== activeLoadIdRef.current) return;
          setCanManageTeam(false);
          setIsOwner(false);
          setTeamName('Team');
          setForm(emptyDraft);
          setLoadedSnapshot(null);
          setPhotoFile(null);
          setPhotoPreviewUrl('');
        },
        onFinally: () => {
          if (loadId !== activeLoadIdRef.current) return;
          setHasResolvedInitialLoad(true);
        }
      }
    );
  }, [auth.user, runPrimaryLoad, teamId]);

  useEffect(() => {
    setHasResolvedInitialLoad(false);
    setDeleteConfirmOpen(false);
    setDeleteError('');
    void loadSettings();

    return () => {
      activeLoadIdRef.current += 1;
      if (photoPreviewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(photoPreviewUrlRef.current);
      }
    };
  }, [loadSettings]);

  function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] || null;
    setPhotoFile(file);
    if (photoPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(photoPreviewUrl);
    }
    setPhotoPreviewUrl(file ? URL.createObjectURL(file) : form.photoUrl || '');
  }

  async function handleDeleteTeam() {
    setDeleteConfirmOpen(false);
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteTeamForApp(teamId, auth.user);
      navigate('/teams', { replace: true });
    } catch (deleteFailure: any) {
      setDeleteError(deleteFailure?.message || 'Unable to delete this team.');
    } finally {
      setDeleting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = form.name.trim();
    setNameError('');
    setLeagueUrlError('');
    setStreamUrlError('');
    setSaveError('');

    if (!trimmedName) {
      setNameError('Team name is required.');
      return;
    }

    const rawLeagueUrl = form.leagueUrl.trim();
    if (rawLeagueUrl && !normalizeOptionalHttpUrl(rawLeagueUrl)) {
      setLeagueUrlError('League link must be a valid http:// or https:// URL.');
      return;
    }

    const rawStreamUrl = form.streamUrl.trim();
    if (rawStreamUrl && !parseTeamLivestreamInput(rawStreamUrl)) {
      setStreamUrlError('Livestream link must be a valid YouTube or Twitch URL.');
      return;
    }

    setSaving(true);
    try {
      await updateTeamSettingsForApp(teamId, auth.user, {
        name: trimmedName,
        sport: form.sport,
        zip: form.zip,
        isPublic: form.isPublic,
        leagueUrl: rawLeagueUrl,
        streamUrl: rawStreamUrl,
        photoFile
      });
      navigate(`/teams/${encodeURIComponent(teamId)}`, { replace: true });
    } catch (saveFailure: any) {
      const message = saveFailure?.message || 'Unable to save team settings.';
      if (message === 'Team name is required.') {
        setNameError(message);
      } else if (message === 'League link must be a valid http:// or https:// URL.') {
        setLeagueUrlError(message);
      } else if (message === 'Livestream link must be a valid YouTube or Twitch URL.') {
        setStreamUrlError(message);
      } else {
        setSaveError(message);
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading || !hasResolvedInitialLoad) {
    return (
      <div className="app-card flex min-h-[240px] items-center justify-center p-5 text-center">
        <div className="flex items-center gap-3 text-sm font-semibold text-gray-600">
          <Loader2 className="h-4 w-4 animate-spin text-primary-600" aria-hidden="true" />
          Loading team settings…
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <section className="app-card p-4">
        <Link to={teamId ? `/teams/${encodeURIComponent(teamId)}` : '/teams'} className="ghost-button w-fit">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <div className="mt-4 text-lg font-black text-gray-950">Team settings unavailable</div>
        <div className="mt-2 text-sm font-semibold text-rose-700">{error}</div>
        <button type="button" className="primary-button mt-4" onClick={() => void loadSettings()} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
          Retry
        </button>
      </section>
    );
  }

  if (!canManageTeam) {
    return (
      <section className="app-card p-4">
        <Link to={teamId ? `/teams/${encodeURIComponent(teamId)}` : '/teams'} className="ghost-button w-fit">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to team
        </Link>
        <h1 className="mt-4 text-2xl font-black text-gray-950">Team settings</h1>
        <p className="mt-2 text-sm font-semibold text-gray-600">Only team staff can edit this team.</p>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      <Link to={`/teams/${encodeURIComponent(teamId)}`} className="ghost-button w-fit">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to team
      </Link>

      <section className={`app-card p-4 sm:p-5 ${isDirty && !isDesktopWeb ? 'mobile-team-settings-save-offset' : ''}`}>
        <div>
          <h1 className="text-2xl font-black text-gray-950">Edit team</h1>
          <p className="mt-2 text-sm font-semibold text-gray-600">Update the basics for {teamName} without leaving the app.</p>
        </div>

        <form className="mt-5 space-y-4" onSubmit={(event) => void handleSubmit(event)}>
          <div className="flex items-center gap-4">
            <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-2xl border border-gray-200 bg-gray-100">
              {photoPreviewUrl ? <AvatarImage src={photoPreviewUrl} alt="Team" className="h-full w-full object-cover" fallback={<Camera className="h-8 w-8 text-gray-400" aria-hidden="true" />} /> : <Camera className="h-8 w-8 text-gray-400" aria-hidden="true" />}
            </div>
            <div>
              <input ref={fileInputRef} className="hidden" type="file" accept="image/*" onChange={handlePhotoChange} />
              <button type="button" className="secondary-button" onClick={() => fileInputRef.current?.click()}>
                <Camera className="h-4 w-4" aria-hidden="true" />
                {photoPreviewUrl ? 'Change photo' : 'Upload photo'}
              </button>
              <div className="mt-2 text-xs font-semibold text-gray-500">JPG, PNG, or HEIC from camera or library.</div>
            </div>
          </div>

          <label className="block">
            <span className="text-sm font-black text-gray-950">Team name</span>
            <input
              value={form.name}
              onChange={(event) => {
                setForm((current) => ({ ...current, name: event.target.value }));
                if (nameError) setNameError('');
              }}
              className={`mt-1 w-full rounded-xl border px-3 py-3 text-sm font-semibold text-gray-950 shadow-sm outline-none ${nameError ? 'border-rose-400 bg-rose-50' : 'border-gray-200 bg-white focus:border-primary-500'}`}
              placeholder="Team name"
            />
            {nameError ? <span className="mt-1 block text-xs font-semibold text-rose-700">{nameError}</span> : null}
          </label>

          <label className="block">
            <span className="text-sm font-black text-gray-950">Sport</span>
            <input
              value={form.sport}
              onChange={(event) => setForm((current) => ({ ...current, sport: event.target.value }))}
              className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-3 text-sm font-semibold text-gray-950 shadow-sm outline-none focus:border-primary-500"
              placeholder="Basketball"
            />
          </label>

          <label className="block">
            <span className="text-sm font-black text-gray-950">ZIP</span>
            <input
              value={form.zip}
              onChange={(event) => setForm((current) => ({ ...current, zip: event.target.value }))}
              inputMode="numeric"
              className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-3 text-sm font-semibold text-gray-950 shadow-sm outline-none focus:border-primary-500"
              placeholder="e.g. 66210"
            />
          </label>

          <label className="block">
            <span className="text-sm font-black text-gray-950">League link</span>
            <input
              value={form.leagueUrl}
              onChange={(event) => {
                setForm((current) => ({ ...current, leagueUrl: event.target.value }));
                if (leagueUrlError) setLeagueUrlError('');
              }}
              className={`mt-1 w-full rounded-xl border px-3 py-3 text-sm font-semibold text-gray-950 shadow-sm outline-none ${leagueUrlError ? 'border-rose-400 bg-rose-50' : 'border-gray-200 bg-white focus:border-primary-500'}`}
              placeholder="https://league.example.com/standings"
            />
            <div className="mt-1 flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-gray-500">Shows up as the league page on the native team detail screen.</span>
              {form.leagueUrl.trim() ? <button type="button" className="text-xs font-black text-rose-700" onClick={() => {
                setForm((current) => ({ ...current, leagueUrl: '' }));
                setLeagueUrlError('');
              }}>Remove</button> : null}
            </div>
            {leagueUrlError ? <span className="mt-1 block text-xs font-semibold text-rose-700">{leagueUrlError}</span> : null}
          </label>

          <label className="block">
            <span className="text-sm font-black text-gray-950">Livestream link</span>
            <input
              value={form.streamUrl}
              onChange={(event) => {
                setForm((current) => ({ ...current, streamUrl: event.target.value }));
                if (streamUrlError) setStreamUrlError('');
              }}
              className={`mt-1 w-full rounded-xl border px-3 py-3 text-sm font-semibold text-gray-950 shadow-sm outline-none ${streamUrlError ? 'border-rose-400 bg-rose-50' : 'border-gray-200 bg-white focus:border-primary-500'}`}
              placeholder="https://youtu.be/... or https://twitch.tv/..."
            />
            <div className="mt-1 flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-gray-500">Accepts YouTube watch, live, channel, embed, and Twitch channel links.</span>
              {form.streamUrl.trim() ? <button type="button" className="text-xs font-black text-rose-700" onClick={() => {
                setForm((current) => ({ ...current, streamUrl: '' }));
                setStreamUrlError('');
              }}>Remove</button> : null}
            </div>
            {streamUrlError ? <span className="mt-1 block text-xs font-semibold text-rose-700">{streamUrlError}</span> : null}
          </label>

          <label className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-gray-50 p-4">
            <input
              type="checkbox"
              checked={form.isPublic}
              onChange={(event) => setForm((current) => ({ ...current, isPublic: event.target.checked }))}
              className="mt-1 h-4 w-4 rounded border-gray-300 text-primary-600"
            />
            <span>
              <span className="block text-sm font-black text-gray-950">Public team</span>
              <span className="mt-1 block text-xs font-semibold leading-5 text-gray-500">If unchecked, the team is hidden from Browse Teams but still works by direct link.</span>
            </span>
          </label>

          {saveError ? <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{saveError}</div> : null}

          {isDesktopWeb || !isDirty ? (
            <button type="submit" className="primary-button w-full justify-center" disabled={saving || deleting} aria-disabled={saving || deleting}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              Save team
            </button>
          ) : null}

          {!isDesktopWeb && isDirty ? (
            <div
              className="mobile-team-settings-save-tray"
              role="region"
              aria-label="Team settings with unsaved changes"
            >
              <div className="mobile-team-settings-save-tray__surface rounded-2xl border border-amber-200 bg-white p-3 shadow-app-lg">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-sm font-bold text-amber-700" role="status" aria-live="polite">Unsaved changes</div>
                  <button type="submit" className="primary-button shrink-0" disabled={saving || deleting} aria-disabled={saving || deleting}>
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                    Save team
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </form>
      </section>

      {isOwner ? (
        <section className="app-card border-rose-200 p-4 sm:p-5" aria-label="Danger zone">
          <h2 className="text-lg font-black text-gray-950">Danger zone</h2>
          <p className="mt-2 text-sm font-semibold text-gray-600">
            Deleting this team removes it from the app for everyone. Only the team owner can delete it.
          </p>
          {deleteError ? (
            <div className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">
              {deleteError}
            </div>
          ) : null}
          <button
            type="button"
            className="secondary-button mt-3 !border-rose-200 !bg-rose-50 !text-rose-700"
            onClick={() => setDeleteConfirmOpen(true)}
            disabled={deleting || saving}
          >
            {deleting ? 'Deleting…' : 'Delete team'}
          </button>
        </section>
      ) : null}
      {isOwner && deleteConfirmOpen ? (
        <ConfirmDialog
          title={`Delete ${teamName}?`}
          message="This deactivates the team for everyone. Players, schedule history, and messages stay in the database, but the team will no longer appear in the app."
          confirmLabel="Delete team"
          destructive
          onConfirm={() => void handleDeleteTeam()}
          onClose={() => setDeleteConfirmOpen(false)}
        />
      ) : null}
    </div>
  );
}
