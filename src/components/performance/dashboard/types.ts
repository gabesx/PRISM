export type MetricCard = {
  key: string;
  label: string;
  value: number;
  previous: number;
  change_pct: number | null;
  sparkline: number[];
  invert_delta?: boolean;
};

export type TaskRow = {
  id: string;
  title: string;
  status: string;
  assignee: string;
  source: string;
  updated_at: string;
  url: string | null;
};

export type PrCycleTime = {
  open_to_first_review_hours: number | null;
  open_to_first_review_previous: number | null;
  open_to_first_review_change_pct: number | null;
  first_review_to_merge_hours: number | null;
  first_review_to_merge_previous: number | null;
  first_review_to_merge_change_pct: number | null;
  sample_current: number;
  sample_previous: number;
};

export type ReviewLoadItem = {
  title: string;
  url: string | null;
  repo: string | null;
};

export type ReviewHealth = {
  merged: number;
  reviewed: number;
  unreviewed: number;
  coverage_pct: number | null;
  unreviewed_pct: number | null;
  prev_coverage_pct: number | null;
  coverage_pts_change: number | null;
  unreviewed_items: ReviewLoadItem[];
};

export type ReviewLoadEntry = {
  login: string;
  name: string;
  division: string | null;
  reviews: number;
  mapped: boolean;
  items: ReviewLoadItem[];
};

export type RepoDistributionEntry = [string, number];

export type WorkItem = {
  title: string;
  url: string | null;
  repo: string | null;
  status: "done" | "in progress";
};

export type TopicEntry = {
  topic: string;
  count: number;
  items: WorkItem[];
};

export type ContributorEntry = {
  name: string;
  done: number;
  inProgress: number;
  total: number;
  items: WorkItem[];
};

export type StalePr = {
  title: string;
  url: string | null;
  repo: string | null;
  author: string;
  authorHandle: string | null;
  ageDays: number;
  reviewed: boolean;
};

export type DatePreset = "this_month" | "last_month" | "last_30_days" | "custom";

export type ApiPayload = {
  success: boolean;
  period: { start_date: string; end_date: string };
  previous_period: { start_date: string; end_date: string };
  sync: { at: string | null; label: string };
  filters: {
    divisions: string[];
    people: Array<{ id: number; name: string; division: string; githubLogin: string | null }>;
    division: string | null;
    person_id: number | null;
  };
  cards: MetricCard[];
  pr_cycle_time: PrCycleTime;
  tasks_done: TaskRow[];
  tasks_in_progress: TaskRow[];
  unmapped_authors: number;
  review_health: ReviewHealth;
  review_load: ReviewLoadEntry[];
  repo_distribution: RepoDistributionEntry[];
  contributors: ContributorEntry[];
  topics: TopicEntry[];
  stale_prs: StalePr[];
  stale_pr_threshold_days: number;
  /** Set when the row cap bit — the oldest rows in the window are missing. */
  truncation?: { truncated: boolean; cap: number; oldest_retained: string | null };
};
