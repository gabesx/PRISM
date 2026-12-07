"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  applyInProgressOverlay,
  filterRitualEpics,
  HIDDEN_PROJECTS_SETTING_KEY,
  hiddenRitualProjectsFromSettings,
  MIX_LABELS,
  MIX_ORDER,
  paginateEpics,
  pickDefaultRitualProject,
  RITUAL_EPICS_PAGE_SIZE,
  ritualOpenGroups,
  ritualOverlayKeys,
  rollUpRitualMix,
  rollUpRitualStages,
  ritualTicketsForBar,
  stageSharePercent,
  sumInProgress,
  ticketSharePercent,
  visibleProjectTabs,
  type MixCell,
  type MixSliceId,
  type MixTicket,
  type QualityTicket,
  type RitualBarId,
  type RitualEpic,
  type RitualTicket,
  type StageCell,
} from "@/lib/performance/qaRituals";
import { formatDuration, type DurationDisplayMode } from "@/lib/performance/dates";
import { NO_EPIC_KEY } from "@/lib/performance/workloadSchedule";
import { loadOverlay, type BatchFailure, type Transport } from "@/lib/performance/qaOverlayLoader";

type Props = { defaultStartDate: string };

const HIDDEN_TABS_LS = "qaRituals.hiddenProjects";
const LAST_PROJECT_LS = "qaRituals.lastProject";
const DURATION_MODE_LS = "qaRituals.durationMode";
const SHOW_WORK_MIX_LS = "qaRituals.showWorkMix";
const SHOW_DEVELOPMENT_LS = "qaRituals.showDevelopment";

type RitualDurationMode = Exclude<DurationDisplayMode, "wall">;

const PANEL = "rounded-xl border border-slate-200 bg-white shadow-sm";
const RING_TRAY = "rounded-lg bg-slate-50/80 p-4 ring-1 ring-inset ring-slate-100";
const TOGGLE_ON = "border-slate-900 bg-slate-900 text-white";
const TOGGLE_OFF = "border-slate-300 bg-white text-slate-700 hover:bg-slate-50";
const RING_CARD =
  "flex min-w-0 flex-col items-center rounded-lg border border-slate-200 bg-white px-2 py-3 text-center transition-shadow hover:bg-slate-50 hover:shadow-sm";
const RING_SELECTED = "ring-2 ring-offset-1 ring-slate-900 shadow-sm";
const RING_GRID = "grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5";
const STAGE_RING_GRID = "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5";
const STAGE_RING_GRID_QA_ONLY = "grid grid-cols-2 gap-3 sm:grid-cols-2 lg:grid-cols-4";
const MIX_DETAILED_GRID = "grid grid-cols-2 gap-3 sm:grid-cols-4";
const MIX_SIMPLE_GRID = "grid grid-cols-2 gap-3 sm:grid-cols-3";

const STAGE_SHORT_LABELS: Record<RitualBarId, string> = {
  prep: "Prep",
  scenario: "Scenario",
  testing: "Testing",
  review: "Review",
};

function readDurationMode(): RitualDurationMode {
  if (typeof window === "undefined") return "working_days";
  try {
    const v = window.localStorage.getItem(DURATION_MODE_LS);
    if (v === "hours" || v === "working_days") return v;
  } catch {
    /* ignore */
  }
  return "working_days";
}

function readShowWorkMix(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SHOW_WORK_MIX_LS) === "1";
  } catch {
    return false;
  }
}

function persistShowWorkMix(on: boolean) {
  try {
    window.localStorage.setItem(SHOW_WORK_MIX_LS, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function readShowDevelopment(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const v = window.localStorage.getItem(SHOW_DEVELOPMENT_LS);
    if (v === "0") return false;
  } catch {
    /* ignore */
  }
  return true;
}

function persistShowDevelopment(on: boolean) {
  try {
    window.localStorage.setItem(SHOW_DEVELOPMENT_LS, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function formatInProgress(seconds: number | null | undefined, mode: RitualDurationMode): string {
  return formatDuration(seconds, mode) ?? "—";
}

function ringActionLabel(count: number, selected: boolean, empty: boolean): string {
  if (empty) return "No tickets";
  return selected ? `Hide · ${count}` : `${count} tickets`;
}

function readLastProject(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const v = window.localStorage.getItem(LAST_PROJECT_LS);
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

function persistLastProject(key: string) {
  try {
    window.localStorage.setItem(LAST_PROJECT_LS, key);
  } catch {
    /* ignore */
  }
}

function formatAppliedRange(start: string, end: string) {
  return end ? `${start} – ${end}` : `${start} – today`;
}

function readHiddenProjectsFromLs(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(HIDDEN_TABS_LS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((p) => String(p).toUpperCase());
  } catch {
    return [];
  }
}

type ApiRitualEpic = Omit<RitualEpic, "mix" | "other"> & {
  mix?: MixCell[];
  other?: MixTicket[];
};

type ApiResponse = {
  success: boolean;
  message?: string;
  period?: { start_date: string; end_date: string };
  jira_browse_base?: string | null;
  projects?: string[];
  filter_options?: { squads: string[] };
  epics?: ApiRitualEpic[];
};

const EMPTY_MIX: MixCell[] = MIX_ORDER.map((id) => ({
  id,
  ticket_count: 0,
  story_point_sum: null,
}));

function normalizeRitualEpic(epic: ApiRitualEpic): RitualEpic {
  return {
    ...epic,
    actual_start_date: epic.actual_start_date ?? null,
    due_date: epic.due_date ?? null,
    end_date: epic.end_date ?? null,
    mix: epic.mix ?? EMPTY_MIX,
    other: epic.other ?? [],
  };
}

type ListedTicket = RitualTicket | QualityTicket | MixTicket;

type OpenSlice =
  | { epicId: string; kind: "ring"; bar: RitualBarId }
  | { epicId: string; kind: "mix"; id: MixSliceId | SimpleSliceId };

const MIX_COLORS: Record<MixSliceId, string> = {
  ritual: "#7c3aed",
  unmatched_te: "#c026d3",
  defect: "#dc2626",
  development: "#2563eb",
  other: "#64748b",
};

function mixTicketsForSlice(epics: RitualEpic[], slice: MixSliceId): ListedTicket[] {
  if (slice === "ritual") return epics.flatMap((e) => e.ritual);
  if (slice === "defect") return epics.flatMap((e) => e.quality);
  return epics.flatMap((e) => e.other).filter((t) => t.mix === slice);
}

// Development has its own ring in the QA Stages grid, so the detailed
// (5-slice) Work Mix view drops it to avoid showing the same count twice.
// Owner mix keeps it — that view exists specifically to compare Development
// against Defects and QA task side by side.
const DETAILED_MIX_ORDER: MixSliceId[] = MIX_ORDER.filter((id) => id !== "development");

// Simplified 3-bucket view of the same mix data: ritual + unmatched TE
// (both "QA-assigned, not development") collapse into one slice, so a
// viewer who just wants "who's doing the work" doesn't have to parse the
// full 5-slice breakdown. Ordinary Tasks, deployments, and off-pattern
// [TE] titles already land in unmatched_te/development upstream, so they
// already count here too.
type SimpleSliceId = "qa_non_dev" | "defect" | "development";

const SIMPLE_ORDER: SimpleSliceId[] = ["qa_non_dev", "defect", "development"];

const SIMPLE_LABELS: Record<SimpleSliceId, string> = {
  qa_non_dev: "QA task (non development)",
  defect: "Defects & bugs",
  development: "Development",
};

const SIMPLE_COLORS: Record<SimpleSliceId, string> = {
  qa_non_dev: "#7c3aed",
  defect: "#dc2626",
  development: "#2563eb",
};

type SimpleCell = { id: SimpleSliceId; ticket_count: number; story_point_sum: number | null };

function sumMaybe(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a == null && b == null) return null;
  return (a ?? 0) + (b ?? 0);
}

function simpleCellsFromMix(mix: MixCell[]): SimpleCell[] {
  const byId = new Map(mix.map((c) => [c.id, c]));
  const ritual = byId.get("ritual");
  const unmatchedTe = byId.get("unmatched_te");
  const defect = byId.get("defect");
  const development = byId.get("development");
  return [
    {
      id: "qa_non_dev",
      ticket_count: (ritual?.ticket_count ?? 0) + (unmatchedTe?.ticket_count ?? 0),
      story_point_sum: sumMaybe(ritual?.story_point_sum, unmatchedTe?.story_point_sum),
    },
    { id: "defect", ticket_count: defect?.ticket_count ?? 0, story_point_sum: defect?.story_point_sum ?? null },
    {
      id: "development",
      ticket_count: development?.ticket_count ?? 0,
      story_point_sum: development?.story_point_sum ?? null,
    },
  ];
}

function simpleTicketsForSlice(epics: RitualEpic[], slice: SimpleSliceId): ListedTicket[] {
  if (slice === "defect") return epics.flatMap((e) => e.quality);
  if (slice === "development") return epics.flatMap((e) => e.other.filter((t) => t.mix === "development"));
  return epics.flatMap((e) => [...e.ritual, ...e.other.filter((t) => t.mix === "unmatched_te")]);
}

type MixViewMode = "detailed" | "simple";

function MixRingGrid<Id extends string>({
  cells,
  order,
  labels,
  colors,
  selected,
  onSelect,
  columnsClassName,
  gridClassName = RING_GRID,
}: {
  cells: { id: Id; ticket_count: number; story_point_sum: number | null }[];
  order: Id[];
  labels: Record<Id, string>;
  colors: Record<Id, string>;
  selected: Id | null;
  onSelect: (id: Id) => void;
  columnsClassName?: string;
  gridClassName?: string;
}) {
  const ordered = order.map(
    (id) => cells.find((c) => c.id === id) ?? { id, ticket_count: 0, story_point_sum: null }
  );
  const total = ordered.reduce((sum, cell) => sum + cell.ticket_count, 0);
  if (total === 0) return null;
  return (
    <div className={columnsClassName ?? gridClassName}>
      {ordered.map((cell) => {
        const count = cell.ticket_count;
        const empty = count === 0;
        const isSelected = selected === cell.id;
        const color = colors[cell.id];
        const share = ticketSharePercent(count, total);
        return (
          <button
            key={cell.id}
            type="button"
            onClick={() => onSelect(cell.id)}
            aria-expanded={isSelected}
            className={`${RING_CARD} cursor-pointer ${
              isSelected ? RING_SELECTED : ""
            } ${empty ? "opacity-60" : ""}`}
          >
            <RitualRing
              color={color}
              arcPercent={share}
              primary={String(count)}
              secondary={`${share}% tickets`}
            />
            <p className="mt-1.5 text-xs font-semibold leading-tight" style={{ color }} title={labels[cell.id]}>
              {labels[cell.id]}
            </p>
            {cell.story_point_sum != null && (
              <p className="mt-0.5 text-[11px] tabular-nums text-slate-500">{cell.story_point_sum} SP</p>
            )}
            <p className="mt-0.5 text-[11px] text-slate-500">{ringActionLabel(count, isSelected, empty)}</p>
          </button>
        );
      })}
    </div>
  );
}

const STAGE_LABELS: Record<StageCell["bar"], string> = {
  prep: "Test data preparation",
  scenario: "Test scenario creation",
  testing: "Testing",
  review: "Review · test doc QA",
};

const STAGE_COLORS: Record<StageCell["bar"], string> = {
  prep: "#7c3aed",
  scenario: "#2563eb",
  testing: "#db2777",
  review: "#0d9488",
};

const QA_STAGE_BARS: RitualBarId[] = ["prep", "scenario", "testing", "review"];

function qaStageMetrics(
  ritual: RitualTicket[],
  stageCells: StageCell[],
  ipOverlay: Record<string, number | null>
) {
  let totalSeconds = 0;
  const byBar = new Map<
    RitualBarId,
    { seconds: number | null; label: string | null; count: number }
  >();
  for (const bar of QA_STAGE_BARS) {
    const tickets = ritualTicketsForBar(ritual, bar);
    const cell = stageCells.find((c) => c.bar === bar);
    const hasOverlay = tickets.some((t) => Object.prototype.hasOwnProperty.call(ipOverlay, t.issueKey));
    const ip = hasOverlay
      ? sumInProgress(tickets)
      : {
          seconds: cell?.in_progress_sum_seconds ?? null,
          label: cell?.in_progress_sum_label ?? null,
        };
    byBar.set(bar, { ...ip, count: tickets.length });
    totalSeconds += ip.seconds ?? 0;
  }
  return { totalSeconds, byBar };
}

function developmentTimeMetrics(tickets: ListedTicket[]) {
  const ip = sumInProgress(tickets);
  return { seconds: ip.seconds, count: tickets.length };
}

function qaGridTimeTotal(
  stageTotalSeconds: number,
  developmentSeconds: number | null,
  includeDevelopment: boolean
): number {
  if (!includeDevelopment) return stageTotalSeconds;
  return stageTotalSeconds + (developmentSeconds ?? 0);
}

function stageRingGridClass(showDevelopment: boolean): string {
  return showDevelopment ? STAGE_RING_GRID : STAGE_RING_GRID_QA_ONLY;
}

function RitualRing({
  color,
  arcPercent,
  primary,
  secondary,
}: {
  color: string;
  arcPercent: number;
  primary: string;
  secondary: string;
}) {
  const r = 36;
  const c = 2 * Math.PI * r;
  const dash = (Math.min(100, Math.max(0, arcPercent)) / 100) * c;
  return (
    <svg viewBox="0 0 96 96" className="pointer-events-none mx-auto h-20 w-20 shrink-0" aria-hidden>
      <circle cx="48" cy="48" r={r} fill="none" stroke="#e2e8f0" strokeWidth="8" />
      <circle
        cx="48"
        cy="48"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="8"
        strokeLinecap="round"
        strokeDasharray={`${dash} ${c - dash}`}
        transform="rotate(-90 48 48)"
      />
      <text x="48" y="44" textAnchor="middle" className="fill-slate-900" style={{ fontSize: "15px", fontWeight: 700 }}>
        {primary}
      </text>
      <text x="48" y="58" textAnchor="middle" className="fill-slate-500" style={{ fontSize: "8px" }}>
        {secondary}
      </text>
    </svg>
  );
}

function TimeRingCard({
  color,
  timeSeconds,
  totalTimeSeconds,
  ticketCount,
  title,
  shortTitle,
  selected,
  empty,
  durationMode,
  onClick,
}: {
  color: string;
  timeSeconds: number | null;
  totalTimeSeconds: number;
  ticketCount: number;
  title: string;
  shortTitle?: string;
  selected: boolean;
  empty: boolean;
  durationMode: RitualDurationMode;
  onClick: () => void;
}) {
  const share = stageSharePercent(timeSeconds, totalTimeSeconds);
  const timeLabel = formatInProgress(timeSeconds, durationMode);
  const label = shortTitle ?? title;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={selected}
      className={`${RING_CARD} cursor-pointer ${selected ? RING_SELECTED : ""} ${empty ? "opacity-60" : ""}`}
    >
      <RitualRing
        color={color}
        arcPercent={share}
        primary={timeLabel}
        secondary={`${share}% time`}
      />
      <p className="mt-1.5 text-xs font-semibold leading-tight" style={{ color }} title={title}>
        {label}
      </p>
      <p className="mt-0.5 text-[11px] text-slate-500">{ringActionLabel(ticketCount, selected, empty)}</p>
    </button>
  );
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatEpicDate(ymd: string | null | undefined): string {
  return ymd?.trim() || "—";
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{children}</p>;
}

function ToolbarToggle({
  pressed,
  onClick,
  children,
  title,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      title={title}
      onClick={onClick}
      className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
        pressed ? TOGGLE_ON : TOGGLE_OFF
      }`}
    >
      {children}
    </button>
  );
}

function EpicDatePills({
  start,
  due,
  end,
}: {
  start: string | null | undefined;
  due: string | null | undefined;
  end: string | null | undefined;
}) {
  const items = [
    ["Start", start],
    ["Due", due],
    ["End", end],
  ] as const;
  return (
    <dl className="mt-2 flex flex-wrap gap-2">
      {items.map(([label, val]) => (
        <div
          key={label}
          className="inline-flex items-center gap-1.5 rounded-md bg-slate-50 px-2 py-1 text-xs ring-1 ring-slate-200/80"
        >
          <dt className="text-slate-500">{label}</dt>
          <dd className="font-medium tabular-nums text-slate-800">{formatEpicDate(val)}</dd>
        </div>
      ))}
    </dl>
  );
}

function TicketListHeader({ durationMode }: { durationMode: RitualDurationMode }) {
  const ipLabel = durationMode === "hours" ? "In Progress" : "In Progress (days)";
  return (
    <li className="hidden border-b border-slate-200 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:grid sm:grid-cols-[auto_1fr_auto_auto_auto] sm:items-baseline sm:gap-x-4">
      <span>Key</span>
      <span>Summary</span>
      <span>Status</span>
      <span>Assignee</span>
      <span className="text-right">{ipLabel}</span>
    </li>
  );
}

function epicJiraUrl(base: string | null | undefined, key: string): string | null {
  if (!base || key === NO_EPIC_KEY) return null;
  return `${base}/browse/${key}`;
}

function ticketLink(base: string | null | undefined, issueKey: string) {
  if (base) {
    return (
      <a
        href={`${base}/browse/${issueKey}`}
        className="font-medium text-slate-800 underline decoration-slate-300 underline-offset-2 hover:text-slate-950"
      >
        {issueKey}
      </a>
    );
  }
  return <span className="font-medium text-slate-800">{issueKey}</span>;
}

/** Tickets whose refined in-progress time could not be loaded: their rows show the stored value, marked as such. */
const OverlayUnavailableContext = createContext<ReadonlySet<string>>(new Set());

function TicketRow({
  ticket,
  jiraBrowseBase,
  durationMode,
}: {
  ticket: ListedTicket;
  jiraBrowseBase: string | null | undefined;
  durationMode: RitualDurationMode;
}) {
  const unavailable = useContext(OverlayUnavailableContext).has(ticket.issueKey);
  return (
    <li className="grid gap-1 border-t border-slate-100 py-2 text-sm text-slate-700 sm:grid-cols-[auto_1fr_auto_auto_auto] sm:items-start sm:gap-x-4">
      {ticketLink(jiraBrowseBase, ticket.issueKey)}
      <span className="min-w-0 line-clamp-2 text-slate-800">{ticket.summary}</span>
      <span className="text-slate-500">{ticket.status}</span>
      <span className="text-slate-500">{ticket.assigneeName ?? "—"}</span>
      <span className="text-right tabular-nums text-slate-800">
        {formatInProgress(ticket.in_progress_seconds, durationMode)}
        {unavailable && (
          <span
            className="ml-1 text-amber-600"
            title="The refined time could not be loaded; this is the stored value."
            aria-label="stored value; refined time unavailable"
            data-testid="overlay-unavailable"
          >
            ≈
          </span>
        )}
      </span>
    </li>
  );
}

function MixTicketList({
  tickets,
  heading,
  jiraBrowseBase,
  durationMode,
  className = "mt-4 border-t border-slate-100 pt-4",
}: {
  tickets: ListedTicket[];
  heading: string;
  jiraBrowseBase: string | null | undefined;
  durationMode: RitualDurationMode;
  className?: string;
}) {
  return (
    <div className={className}>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{heading}</h3>
      {tickets.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">No tickets in this mix.</p>
      ) : (
        <ul>
          <TicketListHeader durationMode={durationMode} />
          {tickets.map((t) => (
            <TicketRow
              key={t.issueKey}
              ticket={t}
              jiraBrowseBase={jiraBrowseBase}
              durationMode={durationMode}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function WorkMixSection({
  mode,
  mix,
  epicsForTickets,
  selected,
  onSelect,
  heading,
  showOwnerToggle,
  onToggleOwnerMix,
}: {
  mode: MixViewMode;
  mix: MixCell[];
  epicsForTickets: RitualEpic[];
  selected: MixSliceId | SimpleSliceId | null;
  onSelect: (id: MixSliceId | SimpleSliceId, keys: string[]) => void;
  heading?: string;
  showOwnerToggle?: boolean;
  onToggleOwnerMix?: () => void;
}) {
  const total =
    mode === "detailed"
      ? DETAILED_MIX_ORDER.reduce((s, id) => s + (mix.find((c) => c.id === id)?.ticket_count ?? 0), 0)
      : mix.reduce((s, c) => s + c.ticket_count, 0);
  if (total === 0) return null;
  const body =
    mode === "detailed" ? (
      <MixRingGrid
        cells={mix}
        order={DETAILED_MIX_ORDER}
        labels={MIX_LABELS}
        colors={MIX_COLORS}
        selected={selected as MixSliceId | null}
        onSelect={(id) => onSelect(id, mixTicketsForSlice(epicsForTickets, id).map((t) => t.issueKey))}
        gridClassName={MIX_DETAILED_GRID}
      />
    ) : (
      <MixRingGrid
        cells={simpleCellsFromMix(mix)}
        order={SIMPLE_ORDER}
        labels={SIMPLE_LABELS}
        colors={SIMPLE_COLORS}
        selected={selected as SimpleSliceId | null}
        onSelect={(id) => onSelect(id, simpleTicketsForSlice(epicsForTickets, id).map((t) => t.issueKey))}
        gridClassName={MIX_SIMPLE_GRID}
      />
    );
  if (!heading && !showOwnerToggle) return body;
  return (
    <div>
      {(heading || showOwnerToggle) && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          {heading ? (
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{heading}</h2>
          ) : (
            <span className="text-xs text-slate-500">
              {mode === "detailed" ? "Ticket mix by type" : "Ticket mix by owner"}
            </span>
          )}
          {showOwnerToggle && onToggleOwnerMix && (
            <button
              type="button"
              aria-pressed={mode === "simple"}
              onClick={onToggleOwnerMix}
              title="Development · Defects & bugs · QA task (non development)"
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === "simple"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              Owner mix
            </button>
          )}
        </div>
      )}
      {body}
    </div>
  );
}

function WorkMixOpenList({
  mode,
  epics,
  selected,
  jiraBrowseBase,
  durationMode,
  className,
}: {
  mode: MixViewMode;
  epics: RitualEpic[];
  selected: MixSliceId | SimpleSliceId | null;
  jiraBrowseBase: string | null | undefined;
  durationMode: RitualDurationMode;
  className?: string;
}) {
  if (!selected) return null;
  const tickets =
    mode === "detailed"
      ? mixTicketsForSlice(epics, selected as MixSliceId)
      : simpleTicketsForSlice(epics, selected as SimpleSliceId);
  const heading =
    mode === "detailed" ? MIX_LABELS[selected as MixSliceId] : SIMPLE_LABELS[selected as SimpleSliceId];
  return (
    <MixTicketList
      tickets={tickets}
      heading={heading}
      jiraBrowseBase={jiraBrowseBase}
      durationMode={durationMode}
      className={className}
    />
  );
}

function OverallProjectRings({
  projectLabel,
  epics,
  ipOverlay,
  openBar,
  openMix,
  mixView,
  durationMode,
  showWorkMix,
  showDevelopment,
  onToggleMixView,
  onToggle,
  onToggleMix,
  jiraBrowseBase,
}: {
  projectLabel: string;
  epics: RitualEpic[];
  ipOverlay: Record<string, number | null>;
  openBar: RitualBarId | null;
  openMix: MixSliceId | SimpleSliceId | null;
  mixView: MixViewMode;
  durationMode: RitualDurationMode;
  showWorkMix: boolean;
  showDevelopment: boolean;
  onToggleMixView: () => void;
  onToggle: (bar: RitualBarId, keys: string[]) => void;
  onToggleMix: (id: MixSliceId | SimpleSliceId, keys: string[]) => void;
  jiraBrowseBase: string | null | undefined;
}) {
  const overlaid = epics.map((epic) => ({
    ...epic,
    ritual: applyInProgressOverlay(epic.ritual, ipOverlay),
    quality: applyInProgressOverlay(epic.quality, ipOverlay),
    other: applyInProgressOverlay(epic.other, ipOverlay),
  }));
  const stages = rollUpRitualStages(overlaid);
  const mix = rollUpRitualMix(overlaid);
  const allRitual = overlaid.flatMap((e) => e.ritual);
  const stageMetrics = qaStageMetrics(allRitual, stages, ipOverlay);
  const developmentTickets = mixTicketsForSlice(overlaid, "development");
  const developmentCount = developmentTickets.length;
  const devMetrics = developmentTimeMetrics(developmentTickets);
  const gridTimeTotal = qaGridTimeTotal(
    stageMetrics.totalSeconds,
    devMetrics.seconds,
    showDevelopment
  );
  const openTickets = openBar ? ritualTicketsForBar(allRitual, openBar) : [];
  const mixHasTickets = mix.reduce((s, c) => s + c.ticket_count, 0) > 0;
  const mixListOpen =
    openMix &&
    (showWorkMix || (showDevelopment && openMix === "development"));
  return (
    <>
      <SectionLabel>Overall · {projectLabel}</SectionLabel>
      <div className={`mt-3 ${RING_TRAY} ${stageRingGridClass(showDevelopment)}`}>
        {QA_STAGE_BARS.map((bar) => {
          const metrics = stageMetrics.byBar.get(bar)!;
          const selected = openBar === bar;
          const empty = metrics.count === 0;
          return (
            <TimeRingCard
              key={bar}
              color={STAGE_COLORS[bar]}
              timeSeconds={metrics.seconds}
              totalTimeSeconds={gridTimeTotal}
              ticketCount={metrics.count}
              title={STAGE_LABELS[bar]}
              shortTitle={STAGE_SHORT_LABELS[bar]}
              selected={selected}
              empty={empty}
              durationMode={durationMode}
              onClick={() =>
                onToggle(bar, ritualTicketsForBar(allRitual, bar).map((t) => t.issueKey))
              }
            />
          );
        })}
        {showDevelopment && (
          <TimeRingCard
            color={MIX_COLORS.development}
            timeSeconds={devMetrics.seconds}
            totalTimeSeconds={gridTimeTotal}
            ticketCount={developmentCount}
            title="Development"
            selected={openMix === "development"}
            empty={developmentCount === 0}
            durationMode={durationMode}
            onClick={() => onToggleMix("development", developmentTickets.map((t) => t.issueKey))}
          />
        )}
      </div>
      {openBar && (
        <div className={`mt-4 ${PANEL} px-4 py-3`}>
          <SectionLabel>{STAGE_LABELS[openBar]}</SectionLabel>
          {openTickets.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No tickets in this stage.</p>
          ) : openBar === "testing" ? (
            ritualOpenGroups(openTickets)
              .filter((g) => g.kind === "testing")
              .map((group) =>
                group.kind === "testing" ? (
                  <div key="testing">
                    {group.flavors.map((flavor) => (
                      <div key={flavor.label} className="mt-2">
                        <h4 className="text-xs font-medium text-slate-600">{flavor.label}</h4>
                        <ul>
                          <TicketListHeader durationMode={durationMode} />
                          {flavor.tickets.map((t) => (
                            <TicketRow
                              key={t.issueKey}
                              ticket={t}
                              jiraBrowseBase={jiraBrowseBase}
                              durationMode={durationMode}
                            />
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : null
              )
          ) : (
            <ul className="mt-2">
              <TicketListHeader durationMode={durationMode} />
              {openTickets.map((t) => (
                <TicketRow
                  key={t.issueKey}
                  ticket={t}
                  jiraBrowseBase={jiraBrowseBase}
                  durationMode={durationMode}
                />
              ))}
            </ul>
          )}
        </div>
      )}
      {showDevelopment && mixListOpen && openMix === "development" && (
        <WorkMixOpenList
          mode={mixView}
          epics={overlaid}
          selected={openMix}
          jiraBrowseBase={jiraBrowseBase}
          durationMode={durationMode}
          className={`mt-4 ${PANEL} px-4 py-3`}
        />
      )}
      {showWorkMix && mixHasTickets && (
        <div className={`mt-4 ${PANEL} px-4 py-3`}>
          <WorkMixSection
            mode={mixView}
            mix={mix}
            epicsForTickets={overlaid}
            selected={openMix}
            onSelect={onToggleMix}
            showOwnerToggle
            onToggleOwnerMix={onToggleMixView}
          />
          {openMix && openMix !== "development" && (
            <WorkMixOpenList
              mode={mixView}
              epics={overlaid}
              selected={openMix}
              jiraBrowseBase={jiraBrowseBase}
              durationMode={durationMode}
            />
          )}
        </div>
      )}
    </>
  );
}

export default function QaRitualsView({ defaultStartDate }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const urlStart = searchParams.get("start_date") || defaultStartDate;
  const urlEnd = searchParams.get("end_date") || "";
  const urlProjectParam = searchParams.get("project");
  const urlSquad = searchParams.get("squad") || "";

  const [start, setStart] = useState(urlStart);
  const [end, setEnd] = useState(urlEnd);
  const [draftStart, setDraftStart] = useState(urlStart);
  const [draftEnd, setDraftEnd] = useState(urlEnd);
  const [selectedProject, setProject] = useState(
    () => urlProjectParam || readLastProject() || ""
  );
  const [squad, setSquad] = useState(urlSquad);
  const [draftSquad, setDraftSquad] = useState(urlSquad);

  const [resp, setResp] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openStage, setOpenStage] = useState<OpenSlice | null>(null);
  const [page, setPage] = useState(1);
  const [ipOverlay, setIpOverlay] = useState<Record<string, number | null>>({});
  // Refined in-progress times load in the background. Keys that could not be loaded are tracked apart from the loaded ones
  // (a failure is never recorded as a duration), and can be retried by the user.
  const [overlayFailures, setOverlayFailures] = useState<Array<BatchFailure & { retryAt: number | null }>>([]);
  const [overlayBusy, setOverlayBusy] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const viewAbort = useRef<AbortController | null>(null);
  const requested = useRef<Set<string>>(new Set());
  const overlayQueue = useRef<Promise<void>>(Promise.resolve());
  const overlayLoaded = useRef<Record<string, number | null>>({});
  // While the server has told us to wait, nothing (a new page, a ring click) sends another request; those keys are listed as unavailable.
  const rateLimitedUntil = useRef(0);
  const [hiddenProjects, setHiddenProjects] = useState(() => readHiddenProjectsFromLs());
  const [openOverall, setOpenOverall] = useState<RitualBarId | null>(null);
  const [openOverallMix, setOpenOverallMix] = useState<MixSliceId | SimpleSliceId | null>(null);
  const [doneOnly, setDoneOnly] = useState(false);
  const [mixView, setMixView] = useState<MixViewMode>("detailed");
  const [durationMode, setDurationMode] = useState<RitualDurationMode>(() => readDurationMode());
  const [showWorkMix, setShowWorkMix] = useState(() => readShowWorkMix());
  const [showDevelopment, setShowDevelopment] = useState(() => readShowDevelopment());
  const abortRef = useRef<AbortController | null>(null);
  function selectDurationMode(mode: RitualDurationMode) {
    setDurationMode(mode);
    try {
      window.localStorage.setItem(DURATION_MODE_LS, mode);
    } catch {
      /* ignore */
    }
  }

  function toggleShowWorkMix() {
    setShowWorkMix((on) => {
      const next = !on;
      persistShowWorkMix(next);
      if (!next) {
        setOpenOverallMix((prev) => (prev && prev !== "development" ? null : prev));
        setOpenStage((prev) =>
          prev?.kind === "mix" && prev.id !== "development" ? null : prev
        );
      }
      return next;
    });
  }

  function toggleShowDevelopment() {
    setShowDevelopment((on) => {
      const next = !on;
      persistShowDevelopment(next);
      if (!next) {
        setOpenOverallMix((prev) => (prev === "development" ? null : prev));
        setOpenStage((prev) =>
          prev?.kind === "mix" && prev.id === "development" ? null : prev
        );
      }
      return next;
    });
  }

  const syncUrl = useCallback(
    (next: { start: string; end: string; project: string; squad: string }) => {
      const params = new URLSearchParams();
      params.set("start_date", next.start);
      if (next.end) params.set("end_date", next.end);
      if (next.project && next.project !== "all") params.set("project", next.project);
      if (next.squad) params.set("squad", next.squad);
      router.replace(`${pathname}?${params}`, { scroll: false });
    },
    [router, pathname]
  );

  function applyFilters() {
    setStart(draftStart);
    setEnd(draftEnd);
    setSquad(draftSquad);
    setPage(1);
    setOpenStage(null);
    setOpenOverall(null);
    setOpenOverallMix(null);
    syncUrl({ start: draftStart, end: draftEnd, project, squad: draftSquad });
  }

  function selectProject(next: string) {
    setProject(next);
    persistLastProject(next);
    setPage(1);
    setOpenStage(null);
    setOpenOverall(null);
    setOpenOverallMix(null);
    syncUrl({ start, end, project: next, squad });
  }

  const filtersDirty = draftStart !== start || draftEnd !== end || draftSquad !== squad;

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ start_date: start });
    if (end) params.set("end_date", end);
    if (squad) params.set("squad", squad);
    try {
      const res = await fetch(`/api/qa/rituals?${params}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const data: ApiResponse = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message ?? "Failed to load rituals.");
        setResp(null);
      } else {
        setResp({ ...data, epics: (data.epics ?? []).map(normalizeRitualEpic) });
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError("Network error. Please try again.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [start, end, squad]);

  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, start]);

  useEffect(() => {
    if (readHiddenProjectsFromLs().length > 0) return;
    void fetch("/api/settings/config", { cache: "no-store" })
      .then((res) => res.json())
      .then((data: { success?: boolean; settings?: Record<string, unknown> }) => {
        if (!data.success || !data.settings) return;
        try {
          if (window.localStorage.getItem(HIDDEN_TABS_LS)) return;
        } catch {
          /* ignore */
        }
        setHiddenProjects(hiddenRitualProjectsFromSettings(data.settings));
      })
      .catch(() => undefined);
  }, []);

  // One request at a time, ever: runs are queued behind each other. `controller` ends a run early (a page change, or leaving the
  // board); the view's own controller ends everything. Keys a run did not get to are released so they can be asked for again.
  const startOverlay = useCallback((keys: string[], controller?: AbortController) => {
    const todo = [...new Set(keys)].filter((k) => !requested.current.has(k) && !Object.prototype.hasOwnProperty.call(overlayLoaded.current, k));
    if (todo.length === 0) return;
    const until = rateLimitedUntil.current;
    if (until > Date.now()) {
      const waitMs = until - Date.now();
      // Keys already listed as unavailable stay as they are; only keys not yet listed are added.
      setOverlayFailures((prev) => {
        const listed = new Set(prev.flatMap((f) => f.keys));
        const fresh = todo.filter((k) => !listed.has(k));
        return fresh.length === 0
          ? prev
          : [...prev, { keys: fresh, reason: "rate_limited", status: 429, retryAfterMs: waitMs, attempts: 0, skipped: true, retryAt: until }];
      });
      return;
    }
    todo.forEach((k) => requested.current.add(k));
    // If this run is ended early (the page changed), the keys it had not loaded go back to "not asked yet" right away, so
    // coming back to that page, or React re-running the effect, asks for them again.
    controller?.signal.addEventListener(
      "abort",
      () => {
        for (const k of todo) if (!Object.prototype.hasOwnProperty.call(overlayLoaded.current, k)) requested.current.delete(k);
      },
      { once: true }
    );
    setOverlayBusy((n) => n + 1);
    overlayQueue.current = overlayQueue.current.then(async () => {
      const view = viewAbort.current;
      const signals = [view?.signal, controller?.signal].filter((x): x is AbortSignal => !!x);
      const run = new AbortController();
      const stop = () => run.abort();
      if (signals.some((sg) => sg.aborted)) stop();
      signals.forEach((sg) => sg.addEventListener("abort", stop, { once: true }));
      const transport: Transport = async (batch, signal) => {
        const res = await fetch(`/api/qa/rituals/in-progress?keys=${encodeURIComponent(batch.join(","))}`, { cache: "no-store", signal });
        const body = await res.json().catch(() => null);
        return { status: res.status, retryAfter: res.headers.get("Retry-After"), body };
      };
      try {
        const out = await loadOverlay({
          keys: todo,
          transport,
          signal: run.signal,
          onBatch: (durations) => {
            if (view?.signal.aborted) return; // never touch state after the board is gone
            Object.assign(overlayLoaded.current, durations);
            setIpOverlay((prev) => ({ ...prev, ...durations }));
          },
        });
        const failed = new Set(out.failures.flatMap((f) => f.keys));
        // Keys that neither loaded nor failed (the run was ended early, or the server had nothing for them) can be asked for again.
        if (!run.signal.aborted) for (const k of todo) if (failed.has(k) || !(k in out.loaded)) requested.current.delete(k);
        if (view?.signal.aborted) return;
        const now = Date.now();
        const backOff = Math.max(0, ...out.failures.filter((f) => f.reason === "rate_limited" && f.retryAfterMs !== null).map((f) => now + (f.retryAfterMs ?? 0)));
        if (backOff > rateLimitedUntil.current) rateLimitedUntil.current = backOff;
        setOverlayFailures((prev) => {
          const stillFailed = prev.filter((f) => !f.keys.every((k) => k in out.loaded));
          return [...stillFailed.filter((f) => !f.keys.some((k) => failed.has(k))), ...out.failures.map((f) => ({ ...f, retryAt: f.retryAfterMs === null ? null : now + f.retryAfterMs }))];
        });
      } finally {
        signals.forEach((sg) => sg.removeEventListener("abort", stop));
        if (!viewAbort.current?.signal.aborted) setOverlayBusy((n) => Math.max(0, n - 1));
      }
    });
  }, []);

  function fetchOverlayKeys(keys: string[]) {
    startOverlay(keys);
  }

  function retryOverlay() {
    const keys = overlayFailures.flatMap((f) => f.keys);
    setOverlayFailures([]); // the notice goes while the retry runs; whatever fails again comes back
    rateLimitedUntil.current = 0;
    startOverlay(keys);
  }

  function toggleStage(epicId: string, bar: RitualBarId, keys: string[]) {
    setOpenStage((prev) => {
      if (prev?.epicId === epicId && prev.kind === "ring" && prev.bar === bar) return null;
      fetchOverlayKeys(keys);
      return { epicId, kind: "ring", bar };
    });
  }

  function toggleEpicMix(epicId: string, id: MixSliceId | SimpleSliceId, keys: string[]) {
    setOpenStage((prev) => {
      if (prev?.epicId === epicId && prev.kind === "mix" && prev.id === id) return null;
      fetchOverlayKeys(keys);
      return { epicId, kind: "mix", id };
    });
  }

  function toggleMixView() {
    setMixView((m) => (m === "detailed" ? "simple" : "detailed"));
    setOpenStage(null);
    setOpenOverallMix(null);
  }

  const allEpics = (resp?.epics ?? []).map(normalizeRitualEpic);
  const projects = resp?.projects ?? [];
  const tabProjects = visibleProjectTabs(projects, hiddenProjects);
  const project = pickDefaultRitualProject({
    tabProjects,
    urlProject: urlProjectParam,
    lastProject: selectedProject || null,
  });
  const byProject =
    project === "all"
      ? allEpics.filter((e) => tabProjects.includes(e.projectKey))
      : allEpics.filter((e) => e.projectKey === project);
  const epics = filterRitualEpics(byProject, doneOnly);
  const pageCount = Math.max(1, Math.ceil(epics.length / RITUAL_EPICS_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageEpics = paginateEpics(epics, safePage);
  const rangeStart = epics.length === 0 ? 0 : (safePage - 1) * RITUAL_EPICS_PAGE_SIZE + 1;
  const rangeEnd = Math.min(epics.length, safePage * RITUAL_EPICS_PAGE_SIZE);
  const jiraBrowseBase = resp?.jira_browse_base;
  const squadOptions = resp?.filter_options?.squads ?? [];

  const visibleIssueKeys = ritualOverlayKeys(pageEpics).sort().join(",");

  // The board's own lifetime: leaving it (navigation, unmount) ends every request and pause still running.
  useEffect(() => {
    const view = new AbortController();
    viewAbort.current = view;
    return () => view.abort();
  }, []);

  // The visible page's tickets. A page change ends this page's run (its keys are released), not the data already loaded.
  useEffect(() => {
    const keys = visibleIssueKeys.split(",").filter(Boolean);
    if (keys.length === 0) return;
    const page = new AbortController();
    startOverlay(keys, page);
    return () => page.abort();
  }, [visibleIssueKeys, startOverlay]);

  // Count down to the moment a refused batch may be asked again.
  const nextRetryAt = Math.max(0, ...overlayFailures.map((f) => f.retryAt ?? 0));
  useEffect(() => {
    if (nextRetryAt <= Date.now()) return;
    const t = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(t);
  }, [nextRetryAt]);

  function persistHidden(next: string[]) {
    const normalized = [...new Set(next.map((p) => p.trim().toUpperCase()).filter(Boolean))].sort();
    setHiddenProjects(normalized);
    try {
      window.localStorage.setItem(HIDDEN_TABS_LS, JSON.stringify(normalized));
    } catch {
      /* ignore */
    }
    void fetch("/api/settings/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { [HIDDEN_PROJECTS_SETTING_KEY]: normalized } }),
    }).catch(() => undefined);
  }

  function toggleProjectTab(key: string, show: boolean) {
    const next = show
      ? hiddenProjects.filter((p) => p !== key)
      : [...hiddenProjects, key];
    persistHidden(next);
    if (!show && project === key) selectProject("all");
  }

  const unavailableKeys = new Set(overlayFailures.flatMap((f) => f.keys));
  const failedCount = unavailableKeys.size;
  const rateLimited = overlayFailures.some((f) => f.reason === "rate_limited");
  const waitSeconds = nextRetryAt > clock ? Math.ceil((nextRetryAt - clock) / 1000) : 0;
  const reasonText = rateLimited
    ? "the server is rate limiting requests"
    : overlayFailures.some((f) => f.reason === "network")
      ? "the connection failed"
      : overlayFailures.some((f) => f.reason === "rejected")
        ? "the request was refused"
        : "the service is unavailable";

  return (
    <OverlayUnavailableContext.Provider value={unavailableKeys}>
    <div className="min-h-screen bg-slate-50/80">
      <div className="mx-auto max-w-[1280px] space-y-4 px-4 py-6">
        <div className={`${PANEL} px-6 py-5`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">QA</p>
              <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900">Rituals</h1>
            </div>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-sm tabular-nums text-slate-600">
              {formatAppliedRange(start, resp?.period?.end_date ?? end)}
            </span>
          </div>
          <details className="mt-3 group">
            <summary className="cursor-pointer text-sm font-medium text-slate-600 hover:text-slate-900">
              How to read this page
            </summary>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              QA stage rings show In Progress time in the center (arc = share of stage time). Toggle hours
              vs working days where 1d = 8h. Use Work mix for ticket-type breakdown.
            </p>
          </details>
        </div>

        <div className={`${PANEL} px-6 py-5`}>
          <SectionLabel>Filters</SectionLabel>
          <div className="mt-3 grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto]">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Start</label>
              <input
                type="date"
                value={draftStart}
                max={draftEnd || todayStr()}
                onChange={(e) => setDraftStart(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-400"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                End <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                type="date"
                value={draftEnd}
                min={draftStart}
                max={todayStr()}
                onChange={(e) => setDraftEnd(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-400"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Squad</label>
              <select
                value={draftSquad}
                onChange={(e) => setDraftSquad(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-400"
              >
                <option value="">All squads</option>
                {squadOptions.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={applyFilters}
              disabled={loading || !filtersDirty}
              className={`rounded-lg px-5 py-2 text-sm font-semibold text-white disabled:opacity-60 ${
                filtersDirty ? "bg-slate-800 hover:bg-slate-900" : "bg-slate-400"
              }`}
            >
              Apply
            </button>
          </div>
        </div>

        <div className={`${PANEL} space-y-4 px-6 py-5`}>
          {tabProjects.length > 0 && (
            <div>
              <SectionLabel>Project</SectionLabel>
              <div
                className="mt-2 inline-flex max-w-full flex-wrap gap-1 rounded-lg border border-slate-200 bg-slate-50/50 p-1"
                role="tablist"
                aria-label="Project"
              >
                {["all", ...tabProjects].map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={project === key}
                    onClick={() => selectProject(key)}
                    className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
                      project === key ? "bg-slate-900 text-white shadow-sm" : "text-slate-600 hover:bg-white"
                    }`}
                  >
                    {key === "all" ? "All projects" : key}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div>
            <SectionLabel>View</SectionLabel>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <ToolbarToggle
                pressed={doneOnly}
                onClick={() => {
                  setDoneOnly((on) => !on);
                  setPage(1);
                  setOpenStage(null);
                  setOpenOverall(null);
                  setOpenOverallMix(null);
                }}
              >
                Done epics
              </ToolbarToggle>
              <ToolbarToggle pressed={showWorkMix} onClick={toggleShowWorkMix}>
                Work mix
              </ToolbarToggle>
              <ToolbarToggle pressed={showDevelopment} onClick={toggleShowDevelopment}>
                Development
              </ToolbarToggle>
              <div
                className="inline-flex rounded-lg border border-slate-300 p-0.5"
                role="group"
                aria-label="In Progress time display"
              >
                <button
                  type="button"
                  aria-pressed={durationMode === "hours"}
                  onClick={() => selectDurationMode("hours")}
                  className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                    durationMode === "hours"
                      ? "bg-slate-900 text-white"
                      : "text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Hours
                </button>
                <button
                  type="button"
                  aria-pressed={durationMode === "working_days"}
                  onClick={() => selectDurationMode("working_days")}
                  title="1 working day = 8 hours In Progress"
                  className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                    durationMode === "working_days"
                      ? "bg-slate-900 text-white"
                      : "text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Working days
                </button>
              </div>
            </div>
          </div>
          {projects.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-slate-600 hover:text-slate-900">
                Tab settings
              </summary>
              <fieldset className="mt-3">
                <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Show project tabs
                </legend>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                  {projects.map((key) => {
                    const shown = !hiddenProjects.includes(key);
                    return (
                      <label key={key} className="inline-flex items-center gap-2 text-sm text-slate-700">
                        <input
                          type="checkbox"
                          checked={shown}
                          onChange={(e) => toggleProjectTab(key, e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        {key}
                      </label>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  Uncheck a key to hide its tab. New projects stay visible until you hide them.
                </p>
              </fieldset>
            </details>
          )}
        </div>

        {overlayBusy > 0 && failedCount === 0 && epics.length > 0 && (
          <p role="status" data-testid="overlay-loading" className="px-1 text-xs text-slate-500">
            Refining in-progress times…
          </p>
        )}
        {failedCount > 0 && (
          <div
            role="status"
            data-testid="overlay-notice"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            <p>
              Refined in-progress times could not be loaded for {failedCount} {failedCount === 1 ? "ticket" : "tickets"} because {reasonText}.
              {" "}Those rows and the totals that include them show stored values, marked <span aria-hidden>≈</span>; tickets without a mark are
              unaffected.
              {rateLimited && waitSeconds > 0 ? ` You can retry in ${waitSeconds}s.` : ""}
            </p>
            <button
              type="button"
              onClick={retryOverlay}
              disabled={waitSeconds > 0 || overlayBusy > 0}
              data-testid="overlay-retry"
              className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              {overlayBusy > 0 ? "Retrying…" : waitSeconds > 0 ? `Retry in ${waitSeconds}s` : "Retry"}
            </button>
          </div>
        )}

        {epics.length > 0 && (
          <div className={`${PANEL} px-6 py-5`}>
            <OverallProjectRings
              projectLabel={project === "all" ? "visible projects" : project}
              epics={epics}
              ipOverlay={ipOverlay}
              openBar={openOverall}
              openMix={openOverallMix}
              mixView={mixView}
              durationMode={durationMode}
              showWorkMix={showWorkMix}
              showDevelopment={showDevelopment}
              onToggleMixView={toggleMixView}
              onToggle={(bar, keys) => {
                setOpenOverallMix(null);
                setOpenOverall((prev) => (prev === bar ? null : bar));
                fetchOverlayKeys(keys);
              }}
              onToggleMix={(id, keys) => {
                setOpenOverall(null);
                setOpenOverallMix((prev) => (prev === id ? null : id));
                fetchOverlayKeys(keys);
              }}
              jiraBrowseBase={jiraBrowseBase}
            />
          </div>
        )}

        {error && (
          <div className={`${PANEL} px-6 py-4 text-sm text-red-600`}>{error}</div>
        )}

        <div className={loading ? "space-y-4 opacity-60" : "space-y-4"}>
          {!error && !loading && epics.length === 0 && (
            <div className={`${PANEL} px-6 py-8 text-sm text-slate-600`}>
              {doneOnly
                ? "No completed epics in this range."
                : "No tickets in this range."}
            </div>
          )}

        {pageEpics.map((epic) => {
          const ritual = applyInProgressOverlay(epic.ritual, ipOverlay);
          const quality = applyInProgressOverlay(epic.quality, ipOverlay);
          const other = applyInProgressOverlay(epic.other, ipOverlay);
          const overlaidEpic = { ...epic, ritual, quality, other };
          const developmentTickets = mixTicketsForSlice([overlaidEpic], "development");
          const developmentCount = developmentTickets.length;
          const devMetrics = developmentTimeMetrics(developmentTickets);
          const stageMetrics = qaStageMetrics(ritual, epic.stages, ipOverlay);
          const gridTimeTotal = qaGridTimeTotal(
            stageMetrics.totalSeconds,
            devMetrics.seconds,
            showDevelopment
          );
          const defects = quality.filter((q) => q.kind === "defect");
          const bugs = quality.filter((q) => q.kind === "bug");
          const sliceOpen = openStage?.epicId === epic.id ? openStage : null;
          const stageOpen = sliceOpen?.kind === "ring" ? sliceOpen.bar : null;
          const mixOpen = sliceOpen?.kind === "mix" ? sliceOpen.id : null;
          const stageTickets = stageOpen ? ritualTicketsForBar(ritual, stageOpen) : [];
          const epicUrl = epicJiraUrl(jiraBrowseBase, epic.key);
          return (
            <article key={epic.id} className={PANEL}>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-900">
                      {epicUrl ? (
                        <a
                          href={epicUrl}
                          className="text-slate-900 underline decoration-slate-300 underline-offset-2 hover:text-slate-950"
                        >
                          {epic.label}
                        </a>
                      ) : (
                        epic.label
                      )}
                    </h2>
                    {epic.key !== NO_EPIC_KEY && (
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                        {epicUrl ? (
                          <a
                            href={epicUrl}
                            className="hover:text-slate-900 hover:underline"
                          >
                            {epic.key}
                          </a>
                        ) : (
                          epic.key
                        )}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{epic.projectKey}</p>
                  {epic.key !== NO_EPIC_KEY && (
                    <EpicDatePills
                      start={epic.actual_start_date}
                      due={epic.due_date}
                      end={epic.end_date}
                    />
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                    Bugs · {epic.bug_count}
                  </span>
                  <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-900">
                    Defects · {epic.defect_count}
                  </span>
                </div>
              </div>

              <div className={`mx-5 my-4 ${RING_TRAY} ${stageRingGridClass(showDevelopment)}`}>
                {QA_STAGE_BARS.map((bar) => {
                  const metrics = stageMetrics.byBar.get(bar)!;
                  const selected = stageOpen === bar;
                  const empty = metrics.count === 0;
                  return (
                    <TimeRingCard
                      key={bar}
                      color={STAGE_COLORS[bar]}
                      timeSeconds={metrics.seconds}
                      totalTimeSeconds={gridTimeTotal}
                      ticketCount={metrics.count}
                      title={STAGE_LABELS[bar]}
                      shortTitle={STAGE_SHORT_LABELS[bar]}
                      selected={selected}
                      empty={empty}
                      durationMode={durationMode}
                      onClick={() => toggleStage(epic.id, bar, ritualTicketsForBar(ritual, bar).map((t) => t.issueKey))}
                    />
                  );
                })}
                {showDevelopment && (
                  <TimeRingCard
                    color={MIX_COLORS.development}
                    timeSeconds={devMetrics.seconds}
                    totalTimeSeconds={gridTimeTotal}
                    ticketCount={developmentCount}
                    title="Development"
                    selected={mixOpen === "development"}
                    empty={developmentCount === 0}
                    durationMode={durationMode}
                    onClick={() =>
                      toggleEpicMix(epic.id, "development", developmentTickets.map((t) => t.issueKey))
                    }
                  />
                )}
              </div>

              {stageOpen && (
                <div className="border-t border-slate-100 px-5 py-4">
                  <SectionLabel>{STAGE_LABELS[stageOpen]}</SectionLabel>
                  {stageTickets.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-500">No tickets in this stage.</p>
                  ) : stageOpen === "testing" ? (
                    ritualOpenGroups(stageTickets)
                      .filter((g) => g.kind === "testing")
                      .map((group) =>
                        group.kind === "testing" ? (
                          <div key="testing">
                            {group.flavors.map((flavor) => (
                              <div key={flavor.label} className="mt-2">
                                <h4 className="text-xs font-medium text-slate-600">{flavor.label}</h4>
                                <ul>
                                  <TicketListHeader durationMode={durationMode} />
                                  {flavor.tickets.map((t) => (
                                    <TicketRow
                                      key={t.issueKey}
                                      ticket={t}
                                      jiraBrowseBase={jiraBrowseBase}
                                      durationMode={durationMode}
                                    />
                                  ))}
                                </ul>
                              </div>
                            ))}
                          </div>
                        ) : null
                      )
                  ) : (
                    <ul className="mt-2">
                      <TicketListHeader durationMode={durationMode} />
                      {stageTickets.map((t) => (
                        <TicketRow
                          key={t.issueKey}
                          ticket={t}
                          jiraBrowseBase={jiraBrowseBase}
                          durationMode={durationMode}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {showDevelopment && mixOpen === "development" && (
                <WorkMixOpenList
                  mode={mixView}
                  epics={[overlaidEpic]}
                  selected={mixOpen}
                  jiraBrowseBase={jiraBrowseBase}
                  durationMode={durationMode}
                  className="border-t border-slate-100 px-5 py-4"
                />
              )}

              {showWorkMix && epic.mix.reduce((s, c) => s + c.ticket_count, 0) > 0 && (
                <div className="border-t border-slate-100 px-5 py-4">
                  <WorkMixSection
                    mode={mixView}
                    mix={epic.mix}
                    epicsForTickets={[overlaidEpic]}
                    selected={mixOpen}
                    onSelect={(id, keys) => toggleEpicMix(epic.id, id, keys)}
                    showOwnerToggle
                    onToggleOwnerMix={toggleMixView}
                  />
                  {mixOpen && mixOpen !== "development" && (
                    <WorkMixOpenList
                      mode={mixView}
                      epics={[overlaidEpic]}
                      selected={mixOpen}
                      jiraBrowseBase={jiraBrowseBase}
                      durationMode={durationMode}
                    />
                  )}
                </div>
              )}

              {(defects.length > 0 || bugs.length > 0) && (
                <div className="space-y-4 border-t border-slate-100 px-5 py-4">
                  {defects.length > 0 && (
                    <section>
                      <SectionLabel>Defects</SectionLabel>
                      <ul className="mt-2">
                        <TicketListHeader durationMode={durationMode} />
                        {defects.map((t) => (
                          <TicketRow
                            key={t.issueKey}
                            ticket={t}
                            jiraBrowseBase={jiraBrowseBase}
                            durationMode={durationMode}
                          />
                        ))}
                      </ul>
                    </section>
                  )}
                  {bugs.length > 0 && (
                    <section>
                      <SectionLabel>Bugs</SectionLabel>
                      <ul className="mt-2">
                        <TicketListHeader durationMode={durationMode} />
                        {bugs.map((t) => (
                          <TicketRow
                            key={t.issueKey}
                            ticket={t}
                            jiraBrowseBase={jiraBrowseBase}
                            durationMode={durationMode}
                          />
                        ))}
                      </ul>
                    </section>
                  )}
                </div>
              )}
            </article>
          );
        })}

        {epics.length > 0 && (
          <div className={`${PANEL} flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm text-slate-600`}>
            <p>
              Showing {rangeStart}–{rangeEnd} of {epics.length} epics
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1));
                  setOpenStage(null);
                }}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40"
              >
                Previous
              </button>
              <span className="tabular-nums text-slate-500">
                Page {safePage} of {pageCount}
              </span>
              <button
                type="button"
                disabled={safePage >= pageCount}
                onClick={() => {
                  setPage((p) => Math.min(pageCount, p + 1));
                  setOpenStage(null);
                }}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
      </div>
    </div>
    </OverlayUnavailableContext.Provider>
  );
}
