import { CalendarDays, Clock, ClipboardCheck, ExternalLink, FileText, MapPin, Users, type LucideIcon } from 'lucide-react';
import {
  formatEventDateLabel,
  formatEventTimeLabel,
  getScheduleForecastHref,
  getScheduleMapHref,
  getScheduleTournamentInfo,
  type ParentScheduleEvent,
  type ScheduleTournamentInfo,
  type ScheduleTournamentStandingRow
} from '../../lib/scheduleLogic';

type EventDetailRow = {
  label: string;
  value: string;
  detail?: string | null;
  icon: LucideIcon;
  emphasis?: boolean;
};

export function EventDetailsPanel({ event, open }: { event: ParentScheduleEvent; open: boolean }) {
  if (!open) return null;
  const rows = getEventDetailRows(event);
  const mapHref = getScheduleMapHref(event.location);
  const forecastHref = getScheduleForecastHref(event.location);
  const tournamentInfo = getScheduleTournamentInfo(event);

  return (
    <div className="mt-3 rounded-xl border border-gray-200 bg-white">
      {tournamentInfo.isTournament ? <TournamentEventDetailsSummary info={tournamentInfo} /> : null}
      <dl className="divide-y divide-gray-200 px-3">
        {rows.map((row) => (
          <div
            key={row.label}
            className={`flex items-start gap-3 py-3 ${row.emphasis ? '-mx-3 bg-primary-50/60 px-3' : ''}`}
          >
            <div className="mt-0.5 flex h-8 w-8 flex-none items-center justify-center rounded-full bg-primary-50 text-primary-600">
              <row.icon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <dt className="text-sm font-black text-gray-950">{row.value}</dt>
              {row.detail ? <div className="mt-0.5 text-xs font-semibold text-gray-600">{row.detail}</div> : null}
              <dd className="mt-0.5 text-xs font-semibold text-gray-500">{row.label}</dd>
            </div>
          </div>
        ))}
      </dl>
      {(mapHref || forecastHref) ? (
        <div className="flex flex-wrap gap-2 border-t border-gray-100 p-3">
          {mapHref ? (
            <a href={mapHref} target="_blank" rel="noreferrer" className="secondary-button min-h-9 flex-1 px-3 py-2 text-xs">
              <MapPin className="h-4 w-4" aria-hidden="true" />
              Directions
            </a>
          ) : null}
          {forecastHref ? (
            <a href={forecastHref} target="_blank" rel="noreferrer" className="secondary-button min-h-9 flex-1 px-3 py-2 text-xs">
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
              Forecast
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function getEventDetailRows(event: ParentScheduleEvent) {
  const rows: Array<EventDetailRow | null> = [
    { label: 'Date', value: formatEventDateLabel(event.date), icon: CalendarDays },
    { label: 'Start time', value: formatEventTimeLabel(event.date), icon: Clock },
    event.endDate ? { label: 'End time', value: formatEventTimeLabel(event.endDate), icon: Clock } : null,
    event.arrivalTime ? { label: 'Arrival time', value: formatEventTimeLabel(event.arrivalTime), icon: Clock } : null,
    {
      label: 'Location',
      value: event.locationDetail || event.location || 'TBD',
      detail: event.locationDetail ? event.location || 'TBD' : null,
      icon: MapPin,
      emphasis: Boolean(event.locationDetail)
    },
    { label: event.type === 'practice' ? 'Practice info' : 'Game info', value: formatGameInfo(event), icon: ClipboardCheck },
    event.seasonLabel ? { label: 'Season', value: event.seasonLabel, icon: CalendarDays } : null,
    event.competitionType ? { label: 'Competition', value: event.competitionType, icon: ClipboardCheck } : null,
    event.sourceLabel ? { label: 'Source', value: event.sourceLabel, icon: ExternalLink } : null,
    event.kitColor ? { label: 'Kit', value: event.kitColor, icon: Users } : null,
    event.practiceAttendanceSummary ? { label: 'Practice', value: event.practiceAttendanceSummary, icon: ClipboardCheck } : null,
    event.practiceHomePacketSummary ? { label: 'Home packet', value: event.practiceHomePacketSummary, icon: FileText } : null,
    event.notes ? { label: 'Notes', value: event.notes, icon: FileText } : null
  ];
  return rows.filter((row): row is EventDetailRow => Boolean(row));
}

function TournamentEventDetailsSummary({ info }: { info: ScheduleTournamentInfo }) {
  const standingsRows = info.standings?.rows.slice(0, 4) || [];
  const hiddenStandingCount = Math.max((info.standings?.rows.length || 0) - standingsRows.length, 0);
  const showMatchup = Boolean(info.matchupLabel && !info.details.includes(info.matchupLabel));

  return (
    <div className="border-b border-indigo-100 bg-indigo-50 px-3 py-3" aria-label="Tournament information">
      <div className="text-xs font-black text-indigo-950">{info.label}</div>
      {info.details ? <div className="mt-0.5 text-xs font-semibold text-indigo-800">{info.details}</div> : null}
      {showMatchup ? <div className="mt-0.5 text-xs font-semibold text-indigo-800">{info.matchupLabel}</div> : null}
      {info.standings ? (
        <div className="mt-2 border-t border-indigo-100 pt-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-black uppercase tracking-[0.04em] text-indigo-900">
            <span>{info.standings.groupName} standings</span>
            {info.standings.note ? <span className="rounded-full bg-white px-2 py-0.5 text-indigo-700">{info.standings.note}</span> : null}
          </div>
          <div className="mt-1 grid gap-1">
            {standingsRows.map((row) => (
              <div key={`${row.rank}-${row.teamName}`} className="truncate text-xs font-semibold text-indigo-900">
                #{row.rank} {row.teamName}{formatTournamentStandingMeta(row)}
              </div>
            ))}
            {hiddenStandingCount ? (
              <div className="text-xs font-semibold text-indigo-700">+{hiddenStandingCount} more</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function formatTournamentStandingMeta(row: ScheduleTournamentStandingRow) {
  const parts = [
    row.record,
    row.points !== null ? `${row.points} pts` : ''
  ].filter(Boolean);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

function formatGameInfo(event: ParentScheduleEvent) {
  if (event.type === 'practice') return event.isCancelled ? 'Cancelled' : 'Practice details';
  const pieces = [
    event.isHome === true ? 'Home' : event.isHome === false ? 'Away' : '',
    event.kitColor ? `${event.kitColor} kit` : '',
    event.countsTowardSeasonRecord === false ? 'Exhibition' : '',
    event.isCancelled ? 'Cancelled' : ''
  ].filter(Boolean);
  return pieces.length ? pieces.join(' · ') : 'Game-day details';
}
