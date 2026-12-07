// Shared by the server (rowAdmin.ts) and the browser (the row editor). Pure types and constants: it must never import the database.

export const EDITABLE_FIELDS = [
  "summary", "statusId", "issueTypeId", "assigneeId", "reporterId", "ownerId", "parentKey", "parentSummary",
  "severityId", "serviceId", "labels", "description", "createdDate", "endDate",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

export type EditChanges = Partial<{
  summary: string;
  statusId: number;
  issueTypeId: number;
  assigneeId: number | null;
  reporterId: number | null;
  ownerId: number | null;
  parentKey: string | null;
  parentSummary: string | null;
  severityId: number | null;
  serviceId: number | null;
  labels: string[];
  description: string;
  createdDate: string;
  endDate: string | null;
}>;

export type EditValues = {
  summary: string;
  statusId: number | null;
  issueTypeId: number | null;
  assigneeId: number | null;
  reporterId: number | null;
  ownerId: number | null;
  parentKey: string | null;
  parentSummary: string | null;
  severityId: number | null;
  serviceId: number | null;
  labels: string[];
  /** null = never synced from Jira; "" = Jira has none */
  description: string | null;
  createdDate: string | null;
  endDate: string | null;
};

export type EditSnapshot = { key: string; version: string; values: EditValues; state: "active" | "candidate" | "deleted" };
export type Option = { id: number; name: string };
export type EditOptions = { statuses: Option[]; issueTypes: Option[]; severities: Option[]; services: Option[]; people: Option[] };

