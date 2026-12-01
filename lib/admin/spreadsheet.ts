import { z } from "zod";
import { adminRequestSchema } from "./validation";
import { LOCAL_ADMIN_OWNER_ID, parseLocalAdminCommand, parseLocalAdminStore, type LocalAdminStore } from "./local";
import type { AdminCapability, AdminClient, AdminHome, AdminMission, AdminResource } from "./contracts";
import { capabilityAliasesAfterRename, capabilityNameKey, engagementPlanSchema, type EngagementPlan, type EngagementRole, type ResourceProfile } from "./engagement";
import { formatNamedList, parseNamedList } from "./named-list";
import { clientBookendsSchema, type ClientBookend } from "../scheduling/client-bookends";

export const MAX_SPREADSHEET_BYTES = 5 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 1004, MAX_COLUMNS = 64, MAX_RECORDS = 1000;
export const SPREADSHEET_HEADERS = {
  HOMEs: ["HOME code", "HOME name", "Description", "Record ID", "Revision", "Active"],
  Clients: ["Client code", "Client name", "Contact name", "Contact email", "Notes", "Record ID", "Revision", "Active"],
  "Client bookends": ["Client code", "Bookend name", "Purpose", "Phase", "Enforcement", "Cadence", "Every", "Anchor date", "Window days", "Notice days", "Until date", "Excluded dates", "Notes", "Rule ID", "Client ID", "Revision", "Active"],
  People: ["Person name", "HOME code", "Owner name", "Delivery roles", "Skills", "Designation", "Record ID", "Revision", "Active"],
  Missions: ["Mission name", "Client code", "Record ID", "Revision", "Active"],
  Engagements: ["Engagement name", "Client code", "SOW reference", "Status", "Signed on", "Start date", "End date", "Outcomes", "Source", "Record ID", "Revision", "Active", "Pipeline stage", "Confidence %", "Expected close", "Extends engagement ID"],
  "Engagement roles": ["Engagement name", "Client code", "Role name", "Headcount", "Allocation %", "Skills", "Responsibilities", "Start date", "End date", "Role ID", "Engagement ID", "Revision", "Selected people IDs"],
  Roles: ["Name", "Description", "Record ID", "Revision", "Active"],
  Skills: ["Name", "Description", "Record ID", "Revision", "Active"],
} as const;
export const SPREADSHEET_REFERENCE_SHEETS = ["Workspace", "Members", "Playbooks", "Requirements", "SOW notes", "Team selections", "Forecast", "Capacity", "Commitments", "Scenarios"] as const;
export type SpreadsheetSheetName = keyof typeof SPREADSHEET_HEADERS;
export type SpreadsheetCell = string | number | boolean | null | { formula: string } | { unsupported: string };
export type SpreadsheetIssue = { sheet: string; row: number; field: string; message: string };
export type SpreadsheetWorkbook = { sheets: { name: string; rows: SpreadsheetCell[][] }[]; errors?: SpreadsheetIssue[] };
export type SpreadsheetChange = { sheet: SpreadsheetSheetName; row: number; action: "add" | "update" | "skip"; label: string; fields?: { field: string; before: string; after: string }[] };
export type SpreadsheetImportPlan = {
  baselineRevision: number;
  counts: { adds: number; updates: number; skips: number };
  sheets: { name: SpreadsheetSheetName; adds: number; updates: number; unchanged: number }[];
  errors: SpreadsheetIssue[];
  changes: SpreadsheetChange[];
  /** The detached source and canonical baseline allow apply to revalidate the reviewed plan. */
  workbook: SpreadsheetWorkbook;
  baselineSnapshot: string;
};
export class SpreadsheetImportError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = "SpreadsheetImportError"; }
}
function ensure(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new SpreadsheetImportError(code, message);
}
const cellSchema = z.union([z.string().max(20_000), z.number().finite(), z.boolean(), z.null(), z.object({ formula: z.string().max(20_000) }).strict(), z.object({ unsupported: z.string().max(200) }).strict()]);
const workbookSchema = z.object({
  sheets: z.array(z.object({ name: z.string().min(1).max(128), rows: z.array(z.array(cellSchema).max(256)).max(10_005) }).strict()).max(20),
  errors: z.array(z.object({ sheet: z.string().max(128), row: z.int().min(0), field: z.string().max(200), message: z.string().max(2000) }).strict()).max(10_000).optional(),
}).strict();
function columnName(index: number) {
  let name = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name;
  return name;
}
function nonblank(cell: SpreadsheetCell | undefined) { return cell !== undefined && cell !== null && !(typeof cell === "string" && !cell.trim()); }
function isDataSheet(name: string): name is SpreadsheetSheetName { return Object.hasOwn(SPREADSHEET_HEADERS, name); }
function isReferenceSheet(name: string) { return (SPREADSHEET_REFERENCE_SHEETS as readonly string[]).includes(name); }
type ImportedRow = { sheet: SpreadsheetSheetName; row: number; values: Map<string, string>; columns: Set<string> };
function requiredHeaders(name: SpreadsheetSheetName): readonly string[] {
  if (name === "People") return ["Person name"];
  if (name === "Roles" || name === "Skills") return ["Name"];
  if (name === "Engagements") return ["Engagement name", "Client code", "Start date", "End date"];
  if (name === "Engagement roles") return SPREADSHEET_HEADERS[name].slice(0, 5);
  if (name === "Client bookends") return SPREADSHEET_HEADERS[name].slice(0, 10);
  return SPREADSHEET_HEADERS[name].slice(0, 2);
}
function mapRows(workbook: SpreadsheetWorkbook, errors: SpreadsheetIssue[]): ImportedRow[] {
  const result: ImportedRow[] = [], seen = new Set<string>();
  let recognized = 0;
  for (const sheet of workbook.sheets) {
    if (sheet.name === "Start here" || isReferenceSheet(sheet.name)) continue;
    if (!isDataSheet(sheet.name)) {
      if (sheet.rows.some(row => row.some(nonblank))) errors.push({ sheet: sheet.name, row: 1, field: "Sheet name", message: "Use HOMEs, Clients, Client bookends, People, Engagements, Engagement roles, Roles, Skills, or Missions for import data. Start here and the labeled workspace reference sheets are not imported." });
      continue;
    }
    recognized++;
    if (seen.has(sheet.name)) { errors.push({ sheet: sheet.name, row: 1, field: "Sheet name", message: "This import contains the same sheet more than once." }); continue; }
    seen.add(sheet.name);
    if (sheet.name === "Client bookends" && !sheet.rows.some(row => row.some(nonblank))) continue;
    const expected: readonly string[] = SPREADSHEET_HEADERS[sheet.name], rawHeaders = sheet.rows[3] ?? [];
    const headers = new Map<number, string>(), columns = new Set<string>();
    const issue = (row: number, field: string, message: string) => errors.push({ sheet: sheet.name, row, field, message });
    rawHeaders.forEach((value, index) => {
      if (!nonblank(value)) return;
      if (typeof value !== "string") { issue(4, columnName(index), "Use a plain-text column heading. Formulas and other cell types cannot be imported."); return; }
      const known = expected.find(header => header.toLocaleLowerCase() === value.trim().toLocaleLowerCase());
      if (known) {
        if (columns.has(known)) issue(4, known, "This column heading appears more than once.");
        else { headers.set(index, known); columns.add(known); }
      }
    });
    const required = requiredHeaders(sheet.name);
    for (const header of required) if (!columns.has(header)) issue(4, header, `Add the required '${header}' heading on row 4.`);
    let count = 0;
    for (let index = 4; index < sheet.rows.length; index++) {
      const cells = sheet.rows[index] ?? [];
      if (!cells.some(nonblank)) continue;
      count++;
      if (index >= MAX_ROWS || count > MAX_RECORDS) { issue(index + 1, "Row", "Each sheet supports 1,000 data rows, starting on row 5 and ending on row 1004."); continue; }
      const values = new Map<string, string>();
      const priorErrors = errors.length;
      cells.forEach((value, col) => {
        const header = headers.get(col);
        if (!nonblank(value)) { if (header) values.set(header, ""); return; }
        if (!header || col >= MAX_COLUMNS) { issue(index + 1, typeof rawHeaders[col] === "string" && rawHeaders[col]!.trim() ? String(rawHeaders[col]) : columnName(col), "This populated column is not part of the import format. Move its data to a supported column or remove it."); return; }
        if (typeof value === "object") { issue(index + 1, header, value && "formula" in value ? "Replace this formula with a plain value before importing; cached formula results are not imported." : "Use a plain text value here; dates, hyperlinks, and errors are not imported."); return; }
        if (typeof value === "boolean" && header !== "Active") { issue(index + 1, header, "Use a name or code as plain text here."); return; }
        values.set(header, String(value).trim());
      });
      for (const header of required) if (!values.get(header)) issue(index + 1, header, "This value is required for every populated row.");
      if (errors.length === priorErrors && required.every(header => columns.has(header))) result.push({ sheet: sheet.name, row: index + 1, values, columns });
    }
  }
  if (!recognized) errors.push({ sheet: "Workbook", row: 0, field: "Sheets", message: "Add at least one import sheet: HOMEs, Clients, Client bookends, People, Engagements, Engagement roles, Roles, Skills, or Missions." });
  return result;
}
function key(...values: string[]) { return JSON.stringify(values); }
function matching<T>(records: T[], getKey: (value: T) => string) {
  const values = new Map<string, T[]>();
  for (const record of records) { const recordKey = getKey(record); values.set(recordKey, [...(values.get(recordKey) ?? []), record]); }
  return values;
}
function equal(left: unknown, right: unknown) { return JSON.stringify(left) === JSON.stringify(right); }
function changed<T extends object>(current: T, values: Partial<T>) { return Object.entries(values).some(([field, value]) => !equal(current[field as keyof T], value)); }
function buildPlan(store: LocalAdminStore, workbook: SpreadsheetWorkbook) {
  const draft = structuredClone(store), data = draft.data;
  const errors = [...(workbook.errors ?? [])], rows = mapRows(workbook, errors), changes: SpreadsheetChange[] = [];
  const seen = new Map<string, number>();
  const homes = matching(data.homes, row => row.code), clients = matching(data.clients, row => row.code);
  const people = matching(data.resources, row => key(row.name, row.home));
  const missions = matching(data.missions, row => key(row.name, data.clients.find(client => client.id === row.clientId)!.code));
  const catalogRecords = data.capabilities ??= [], capabilities = new Map<string, AdminCapability[]>(), catalogSeen = new Set<string>();
  for (const item of catalogRecords) for (const name of new Set([item.name, ...(item.aliases ?? [])].map(capabilityNameKey))) {
    const catalogKey = key(item.kind, name); capabilities.set(catalogKey, [...(capabilities.get(catalogKey) ?? []), item]);
  }
  const engagementRows = new Map<string, ImportedRow>(), roleRows = new Map<string, ImportedRow>(), touchedEngagements = new Set<string>();
  const originalRecords = new Map([...store.data.homes, ...store.data.clients, ...store.data.resources, ...store.data.missions, ...(store.data.capabilities ?? [])].map(record => [record.id, record]));
  const seenRecordIds = new Map<string, number>(), seenRoleIds = new Map<string, number>(), seenBookends = new Map<string, number>();
  const rowIssue = (row: ImportedRow, field: string, message: string) => errors.push({ sheet: row.sheet, row: row.row, field, message });
  function listCell(row: ImportedRow, field: string, value: string) {
    const parsed = parseNamedList(value);
    if (parsed.error) { rowIssue(row, field, parsed.error); return null; }
    return parsed.values;
  }
  function validRevision(row: ImportedRow, recordId: string) {
    const supplied = row.values.get("Revision") ?? "", original = originalRecords.get(recordId);
    if (!/^[1-9]\d*$/.test(supplied) || !original || Number(supplied) !== original.revision) {
      rowIssue(row, "Revision", "This row is missing its original revision or has changed since export. Export fresh data before editing this record."); return false;
    }
    return true;
  }
  function activeValue(row: ImportedRow, existing?: { active: boolean }) {
    const supplied = row.values.get("Active")?.toLocaleLowerCase("en-US");
    return supplied ? supplied === "true" : existing?.active ?? true;
  }
  function identify<T extends { id: string; revision: number; active: boolean }>(row: ImportedRow, rowKey: string, records: Map<string, T[]>, field: string): { existing?: T; valid: boolean } {
    const recordId = row.values.get("Record ID"), active = row.values.get("Active")?.toLocaleLowerCase("en-US");
    if (active && active !== "true" && active !== "false") { rowIssue(row, "Active", "Use TRUE or FALSE, or leave blank to keep the existing status."); return { valid: false }; }
    if (!recordId && row.values.get("Revision")) { rowIssue(row, "Record ID", "Keep the Record ID with its revision. For a new record, leave both cells blank."); return { valid: false }; }
    const importKey = key(row.sheet === "Engagements" ? "Missions" : row.sheet, recordId || rowKey), first = seen.get(importKey);
    if (first !== undefined) { rowIssue(row, field, `This key is already listed on row ${first}. Keep one row for each record.`); return { valid: false }; }
    seen.set(importKey, row.row);
    const found = recordId ? [...new Map([...records.values()].flat().filter(record => record.id === recordId).map(record => [record.id, record])).values()] : records.get(rowKey) ?? [];
    if (recordId && !found.length) { rowIssue(row, "Record ID", "This Record ID does not belong to an existing record on this sheet. Keep exported IDs unchanged; leave ID and revision blank for a new record."); return { valid: false }; }
    if (found.length > 1) { rowIssue(row, field, "More than one existing record matches this name and scope. Resolve the duplicate records before importing."); return { valid: false }; }
    if (found[0]) {
      if (recordId && (row.sheet === "Roles" || row.sheet === "Skills") && "kind" in found[0] && found[0].kind !== (row.sheet === "Roles" ? "role" : "skill")) { rowIssue(row, "Record ID", "This Record ID belongs to a different catalog kind. Keep roles on Roles and skills on Skills."); return { valid: false }; }
      const firstRow = seenRecordIds.get(found[0].id);
      if (firstRow !== undefined) { rowIssue(row, field, `Another row already matches this record on row ${firstRow}. Keep one row per record.`); return { valid: false }; }
      seenRecordIds.set(found[0].id, row.row);
      if (recordId && !validRevision(row, recordId)) return { valid: false };
      if (!recordId && !found[0].active) { rowIssue(row, field, "This record is archived. Export its Record ID and Revision to edit it, or reactivate it in Administration."); return { valid: false }; }
      if (recordId && (row.sheet === "Clients" || row.sheet === "HOMEs") && "code" in found[0] && found[0].code !== rowKey) { rowIssue(row, field, "Codes are permanent identifiers. Keep the exported code unchanged and edit the display name instead."); return { valid: false }; }
    }
    return { existing: found[0], valid: true };
  }
  function validate(row: ImportedRow, command: unknown, fields: Record<string, string>) {
    if (row.sheet === "People") {
      try { parseLocalAdminCommand(command); return true; }
      catch (error) {
        if (!(error instanceof z.ZodError)) throw error;
        for (const issue of error.issues) rowIssue(row, fields[String(issue.path[0])] ?? "Row", issue.message);
        return false;
      }
    }
    const result = adminRequestSchema.safeParse({ idempotencyKey: LOCAL_ADMIN_OWNER_ID, command });
    if (!result.success) {
      for (const issue of result.error.issues) {
        const field = fields[String(issue.path[1])] ?? "Row";
        const message = field === "Contact email" ? "Enter a valid email address or leave this cell blank." : issue.code === "too_small" ? `Enter a value for ${field}.` : issue.message;
        rowIssue(row, field, message);
      }
      return false;
    }
    return true;
  }
  function merge<T extends { id: string; revision: number; active: boolean }>(row: ImportedRow, existing: T | undefined, values: Omit<T, "id" | "revision" | "active">, records: T[], map: Map<string, T[]>, rowKey: string, label: string) {
    const updated = { ...values, active: activeValue(row, existing) };
    if (existing) {
      if (!changed(existing, updated as Partial<T>)) { changes.push({ sheet: row.sheet, row: row.row, action: "skip", label }); return; }
      const fieldLabels: Record<string, string> = { name: row.sheet === "HOMEs" ? "HOME name" : row.sheet === "Clients" ? "Client name" : row.sheet === "People" ? "Person name" : row.sheet === "Roles" || row.sheet === "Skills" ? "Name" : "Mission name", code: row.sheet === "HOMEs" ? "HOME code" : "Client code", description: "Description", contactName: "Contact name", contactEmail: "Contact email", notes: "Notes", home: "HOME code", ownerId: "Owner name", clientId: "Client code" };
      const display = (field: string, value: unknown) => field === "ownerId" ? value ? data.members.find(member => member.id === value)?.name ?? "Unavailable owner" : "No owner" : field === "clientId" ? data.clients.find(client => client.id === value)?.code ?? "Unavailable client" : field === "engagement" && value ? describeEngagement(value as EngagementPlan) : field === "profile" ? describeProfile(value as ResourceProfile | undefined) : String(value ?? "");
      const fields = Object.entries(updated).filter(([field, value]) => !equal(existing[field as keyof T], value)).map(([field, value]) => ({ field: field === "engagement" ? "SOW and delivery dates" : field === "profile" ? "Designation, delivery roles and skills" : field === "active" ? "Active" : fieldLabels[field] ?? field, before: display(field, existing[field as keyof T]), after: display(field, value) }));
      Object.assign(existing, updated); existing.revision++;
      if (row.sheet !== "Roles" && row.sheet !== "Skills") for (const [oldKey, records] of map) if (oldKey !== rowKey && records.includes(existing)) map.set(oldKey, records.filter(record => record.id !== existing.id));
      map.set(rowKey, [...(map.get(rowKey) ?? []).filter(record => record.id !== existing.id), existing]);
      changes.push({ sheet: row.sheet, row: row.row, action: "update", label, fields });
    } else {
      if (records.length >= MAX_RECORDS) { rowIssue(row, "Row", "This import would exceed the 1,000-record limit for this section."); return; }
      const record = { ...updated, id: crypto.randomUUID(), revision: 1 } as T;
      records.push(record); map.set(rowKey, [record]);
      changes.push({ sheet: row.sheet, row: row.row, action: "add", label });
    }
  }
  // Resolve parents first, regardless of worksheet order in the uploaded file.
  for (const name of ["HOMEs", "Clients", "Client bookends", "Roles", "Skills", "People", "Missions", "Engagements", "Engagement roles"] as const) for (const row of rows.filter(row => row.sheet === name)) {
    const value = (header: string) => row.values.get(header) ?? "";
    if (name === "Roles" || name === "Skills") {
      const kind: AdminCapability["kind"] = name === "Roles" ? "role" : "skill", catalogKey = key(kind, capabilityNameKey(value("Name")));
      const found = identify(row, catalogKey, capabilities, "Name"); if (!found.valid) continue;
      if (found.existing && catalogSeen.has(found.existing.id)) { rowIssue(row, "Name", "Another row already matches this catalog item, possibly through an earlier name. Keep one row per item."); continue; }
      if (found.existing) catalogSeen.add(found.existing.id);
      const fields = { kind, name: value("Record ID") ? value("Name") : found.existing?.name ?? value("Name"), description: row.columns.has("Description") ? value("Description") : found.existing?.description ?? "" };
      if (!validate(row, { type: "save_capability", ...fields }, { name: "Name", description: "Description" })) continue;
      const renamed = found.existing && found.existing.name !== fields.name;
      const aliases = renamed ? { aliases: capabilityAliasesAfterRename(found.existing!, fields.name) } : {};
      merge<AdminCapability>(row, found.existing, { ...fields, ...aliases }, catalogRecords, capabilities, catalogKey, `${fields.name} · ${kind}`);
    } else if (name === "HOMEs") {
      const code = value("HOME code"), found = identify(row, code, homes, "HOME code"); if (!found.valid) continue;
      const fields = { code, name: value("HOME name"), description: row.columns.has("Description") ? value("Description") : found.existing?.description ?? "" };
      if (!validate(row, { type: "save_home", ...fields }, { code: "HOME code", name: "HOME name", description: "Description" })) continue;
      merge<AdminHome>(row, found.existing, fields, data.homes, homes, code, `${fields.name} · ${code}`);
    } else if (name === "Clients") {
      const code = value("Client code"), found = identify(row, code, clients, "Client code"); if (!found.valid) continue;
      const fields = { code, name: value("Client name"), contactName: row.columns.has("Contact name") ? value("Contact name") : found.existing?.contactName ?? "", contactEmail: row.columns.has("Contact email") ? value("Contact email") : found.existing?.contactEmail ?? "", notes: row.columns.has("Notes") ? value("Notes") : found.existing?.notes ?? "" };
      if (!validate(row, { type: "save_client", ...fields }, { code: "Client code", name: "Client name", contactName: "Contact name", contactEmail: "Contact email", notes: "Notes" })) continue;
      merge<AdminClient>(row, found.existing, fields, data.clients, clients, code, `${fields.name} · ${code}`);
    } else if (name === "Client bookends") {
      const clientCode = value("Client code"), clientId = value("Client ID"), ruleId = value("Rule ID");
      const found = clientId ? data.clients.filter(item => item.id === clientId) : clients.get(clientCode) ?? [];
      const client = found[0];
      if (found.length !== 1 || !client || client.code !== clientCode) { rowIssue(row, "Client code", "Match one client code in the workspace or Clients sheet. Keep an exported Client ID linked to its original code."); continue; }
      const original = store.data.clients.find(item => item.id === client.id);
      if (original && !validRevision(row, client.id)) continue;
      if (!original && (value("Revision") || clientId)) { rowIssue(row, "Revision", "For a client created in this workbook, leave Client ID and Revision blank."); continue; }
      const rules = client.bookends ?? [], existing = ruleId ? rules.find(item => item.id === ruleId) : undefined;
      if (ruleId && !existing) { rowIssue(row, "Rule ID", "This Rule ID does not belong to this client. Keep exported IDs unchanged; leave Rule ID blank for a new bookend."); continue; }
      if (!existing && !client.active) { rowIssue(row, "Client code", "Reactivate this client before adding a new bookend."); continue; }
      if (!ruleId && rules.some(item => item.name.toLocaleLowerCase("en-US") === value("Bookend name").toLocaleLowerCase("en-US"))) { rowIssue(row, "Rule ID", "A bookend with this name already exists. Export its Rule ID and client Revision to update it without creating a duplicate."); continue; }
      const duplicateKey = key(client.id, ruleId || value("Bookend name").toLocaleLowerCase("en-US")), firstRow = seenBookends.get(duplicateKey);
      if (firstRow !== undefined) { rowIssue(row, "Rule ID", `This bookend is already listed on row ${firstRow}. Keep one row per rule.`); continue; }
      seenBookends.set(duplicateKey, row.row);
      const active = value("Active").toLocaleLowerCase("en-US");
      if (active && active !== "true" && active !== "false") { rowIssue(row, "Active", "Use TRUE or FALSE, or leave blank to keep the existing status."); continue; }
      const excludedDates = row.columns.has("Excluded dates") ? listCell(row, "Excluded dates", value("Excluded dates")) : existing?.excludedDates;
      if (excludedDates === null) continue;
      const candidate = {
        id: existing?.id ?? crypto.randomUUID(), name: value("Bookend name"), purpose: value("Purpose").toLowerCase(), phase: value("Phase").toLowerCase(),
        enforcement: value("Enforcement").toLowerCase(), cadence: value("Cadence").toLowerCase(), every: Number(value("Every")), anchorDate: value("Anchor date"),
        windowDays: Number(value("Window days")), noticeDays: Number(value("Notice days")), until: row.columns.has("Until date") ? value("Until date") || null : existing?.until ?? null,
        notes: row.columns.has("Notes") ? value("Notes") : existing?.notes ?? "", active: activeValue(row, existing),
        ...(excludedDates?.length || existing?.excludedDates ? { excludedDates: excludedDates ?? [] } : {}),
      };
      const labels: Record<string, string> = { name: "Bookend name", purpose: "Purpose", phase: "Phase", enforcement: "Enforcement", cadence: "Cadence", every: "Every", anchorDate: "Anchor date", windowDays: "Window days", noticeDays: "Notice days", until: "Until date", excludedDates: "Excluded dates", notes: "Notes", active: "Active" };
      const parsed = clientBookendsSchema.safeParse(existing ? rules.map(item => item.id === existing.id ? candidate : item) : [...rules, candidate]);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) rowIssue(row, labels[String(issue.path[1])] ?? "Row", issue.message);
        continue;
      }
      const next = parsed.data.find(item => item.id === candidate.id)!;
      if (existing && equal(existing, next)) { changes.push({ sheet: row.sheet, row: row.row, action: "skip", label: `${next.name} · ${client.name}` }); continue; }
      const fields = existing ? (Object.keys(next) as (keyof ClientBookend)[]).filter(field => !equal(existing[field], next[field])).map(field => ({ field: labels[field] ?? field, before: Array.isArray(existing[field]) ? formatNamedList(existing[field] as string[]) : String(existing[field] ?? ""), after: Array.isArray(next[field]) ? formatNamedList(next[field] as string[]) : String(next[field] ?? "") })) : undefined;
      client.bookends = parsed.data; client.revision++;
      changes.push({ sheet: row.sheet, row: row.row, action: existing ? "update" : "add", label: `${next.name} · ${client.name}`, fields });
    } else if (name === "People") {
      const suppliedHome = value("HOME code"), personName = value("Person name"), recordId = value("Record ID");
      const identifiedPerson = recordId ? data.resources.find(person => person.id === recordId) : undefined;
      const sameNameRows = rows.filter(item => item.sheet === "People" && item.values.get("Person name") === personName);
      if (!recordId && sameNameRows.length > 1 && sameNameRows.some(item => !item.values.get("HOME code"))) { rowIssue(row, "Person name", "This name appears more than once with a blank HOME. Keep one row for this person, or supply distinct HOME codes for different people with the same name."); continue; }
      const namedPeople = data.resources.filter(person => person.name === personName);
      if (!recordId && !suppliedHome && namedPeople.length > 1) { rowIssue(row, "Person name", "More than one existing person has this name. Supply the HOME code to identify the intended person, or resolve duplicates in Administration."); continue; }
      // Legacy name-matched imports preserve blank relationships. Exported IDs
      // identify the person even when HOME or owner is intentionally cleared.
      const home = recordId ? row.columns.has("HOME code") ? suppliedHome : identifiedPerson?.home ?? "" : suppliedHome || namedPeople[0]?.home || "", personKey = key(personName, home);
      const found = identify(row, personKey, people, "Person name"); if (!found.valid) continue;
      const personActive = activeValue(row, found.existing), linkedHome = homes.get(home)?.[0];
      if (home && (!linkedHome || personActive && !linkedHome.active)) { rowIssue(row, "HOME code", "Choose an active HOME code already in the workspace or included on the HOMEs sheet."); continue; }
      const ownerName = value("Owner name");
      const currentOwner = found.existing ? data.members.find(member => member.id === found.existing!.ownerId) : undefined;
      const owners = currentOwner?.name === ownerName && (!personActive || currentOwner.active) ? [currentOwner] : ownerName ? data.members.filter(member => member.active && member.name === ownerName) : [];
      if (ownerName && owners.length !== 1) { rowIssue(row, "Owner name", "Owner name must match exactly one active local member. Resolve missing or duplicate names in Administration."); continue; }
      const current = found.existing?.profile;
      const roles = row.columns.has("Delivery roles") ? listCell(row, "Delivery roles", value("Delivery roles")) : current?.roles ?? [];
      const skills = row.columns.has("Skills") ? listCell(row, "Skills", value("Skills")) : current?.skills ?? [];
      if (!roles || !skills) continue;
      const designation = row.columns.has("Designation") ? value("Designation").toLocaleLowerCase("en-US") : current?.affiliation ?? "";
      if (designation && designation !== "impower" && designation !== "contractor") { rowIssue(row, "Designation", "Choose Impower or Contractor, or leave blank for no designation."); continue; }
      const profile: ResourceProfile = { roles, skills };
      if (designation === "impower" || designation === "contractor") profile.affiliation = designation;
      const includeProfile = (row.columns.has("Delivery roles") || row.columns.has("Skills") || row.columns.has("Designation")) && (!!current || roles.length > 0 || skills.length > 0 || !!designation);
      const ownerId = owners[0]?.id ?? (recordId && row.columns.has("Owner name") ? "" : found.existing?.ownerId ?? "");
      const fields = { name: personName, home, ownerId, ...(includeProfile ? { profile } : {}) };
      if (!validate(row, { type: "save_resource", ...fields }, { name: "Person name", home: "HOME code", ownerId: "Owner name", profile: "Delivery roles and skills" })) continue;
      merge<AdminResource>(row, found.existing, fields, data.resources, people, personKey, home ? `${personName} · ${home}` : personName);
    } else if (name === "Engagement roles") {
      const clientCode = value("Client code"), missionName = value("Engagement name"), roleName = value("Role name"), missionKey = key(missionName, clientCode);
      const engagementId = value("Engagement ID"), roleId = value("Role ID");
      const found = engagementId ? data.missions.filter(item => item.id === engagementId) : missions.get(missionKey) ?? [], mission = found[0];
      if (roleId && !engagementId) { rowIssue(row, "Engagement ID", "Keep the Engagement ID with its Role ID so the role stays on the correct team."); continue; }
      if (found.length !== 1 || !mission?.engagement || (!engagementId && !mission.active)) { rowIssue(row, engagementId ? "Engagement ID" : "Engagement name", "Match one existing engagement with team details. For an archived engagement, keep its exported Engagement ID and Revision."); continue; }
      if (engagementId && data.clients.find(client => client.id === mission.clientId)?.code !== clientCode) { rowIssue(row, "Client code", "The client code does not match this Engagement ID. Keep this row linked to its engagement's client."); continue; }
      if (engagementId && !validRevision(row, engagementId)) continue;
      if (!engagementId && value("Revision")) { rowIssue(row, "Engagement ID", "Keep the Engagement ID with its exported revision, or leave both blank for a new engagement."); continue; }
      const roleKey = key(mission.id, roleName.toLocaleLowerCase()), prior = roleRows.get(roleKey);
      if (prior) { rowIssue(row, "Role name", `This role is already listed on row ${prior.row}. Keep one row per role within this engagement.`); continue; }
      roleRows.set(roleKey, row);
      const matchingRoles = mission.engagement.roles.filter(role => roleId ? role.id === roleId : role.name.toLocaleLowerCase() === roleName.toLocaleLowerCase());
      if (roleId && matchingRoles.length !== 1) { rowIssue(row, "Role ID", "This Role ID does not belong to the selected engagement. Keep exported IDs unchanged; leave Role ID blank for a new role."); continue; }
      if (matchingRoles.length > 1) { rowIssue(row, "Role name", "More than one existing role has this name in the engagement. Give those roles distinct names in Administration before importing."); continue; }
      const existing = matchingRoles[0];
      if (existing) {
        const first = seenRoleIds.get(existing.id);
        if (first !== undefined) { rowIssue(row, "Role ID", `This role is already listed on row ${first}. Keep one row per role.`); continue; }
        seenRoleIds.set(existing.id, row.row);
      }
      const read = (header: string, fallback: string) => row.columns.has(header) ? value(header) : fallback;
      const skills = listCell(row, "Skills", read("Skills", formatNamedList(existing?.skills ?? [])));
      const selected = row.columns.has("Selected people IDs") ? listCell(row, "Selected people IDs", value("Selected people IDs")) : existing?.selectedResourceIds;
      if (!skills || selected === null) continue;
      const selection = selected && (selected.length || existing?.selectedResourceIds) ? { selectedResourceIds: selected } : {};
      const role: EngagementRole = { ...existing, id: existing?.id ?? crypto.randomUUID(), name: roleName, headcount: Number(value("Headcount")), allocationPercent: Number(value("Allocation %").replace(/%$/, "")), skills, responsibilities: read("Responsibilities", existing?.responsibilities ?? ""), start: read("Start date", existing?.start ?? mission.engagement.start) || mission.engagement.start, end: read("End date", existing?.end ?? mission.engagement.end) || mission.engagement.end, ...selection };
      if (existing && equal(existing, role)) { changes.push({ sheet: row.sheet, row: row.row, action: "skip", label: `${roleName} · ${missionName}` }); continue; }
      const fields = existing ? (["name", "headcount", "allocationPercent", "skills", "responsibilities", "start", "end", "selectedResourceIds"] as const).filter(field => !equal(existing[field], role[field])).map(field => {
        const before = existing[field], after = role[field];
        return { field: ({ name: "Role name", headcount: "Headcount", allocationPercent: "Allocation %", skills: "Skills", responsibilities: "Responsibilities", start: "Start date", end: "End date", selectedResourceIds: "Selected people IDs" })[field], before: Array.isArray(before) ? formatNamedList(before) : String(before ?? ""), after: Array.isArray(after) ? formatNamedList(after) : String(after ?? "") };
      }) : undefined;
      mission.engagement.roles = existing ? mission.engagement.roles.map(item => item.id === existing.id ? role : item) : [...mission.engagement.roles, role];
      mission.revision++;
      touchedEngagements.add(mission.id);
      changes.push({ sheet: row.sheet, row: row.row, action: existing ? "update" : "add", label: `${roleName} · ${missionName}`, fields });
    } else {
      const clientCode = value("Client code"), missionName = value(name === "Engagements" ? "Engagement name" : "Mission name"), missionKey = key(missionName, clientCode);
      const found = identify(row, missionKey, missions, "Mission name"); if (!found.valid) continue;
      const client = clients.get(clientCode)?.[0];
      if (!client || activeValue(row, found.existing) && !client.active) { rowIssue(row, "Client code", "Choose an active client code already in the workspace or included on the Clients sheet."); continue; }
      const fields = { name: missionName, clientId: client.id };
      if (!validate(row, { type: "save_mission", ...fields }, { name: "Mission name", clientId: "Client code" })) continue;
      if (name === "Engagements") {
        const current = found.existing?.engagement;
        const read = (header: string, fallback: string) => row.columns.has(header) ? value(header) : fallback;
        const engagement: EngagementPlan = { ...current, version: 1, sowReference: read("SOW reference", current?.sowReference ?? ""), status: (read("Status", current?.status ?? "draft") || "draft") as EngagementPlan["status"], signedOn: read("Signed on", current?.signedOn ?? "") || null, start: value("Start date"), end: value("End date"), outcomes: read("Outcomes", current?.outcomes ?? ""), roles: current?.roles ?? [] };
        const extensionOf = read("Extends engagement ID", current?.extensionOf ?? "");
        if (extensionOf) engagement.extensionOf = extensionOf;
        else delete engagement.extensionOf;
        const source = read("Source", current?.source ?? "").toLocaleLowerCase("en-US");
        if (source && source !== "direct" && source !== "sow") { rowIssue(row, "Source", "Choose direct or sow, or leave blank for the original SOW interpretation."); continue; }
        if (source === "direct" || source === "sow") engagement.source = source; else delete engagement.source;
        if (row.columns.has("Pipeline stage")) {
          const stage = value("Pipeline stage").toLocaleLowerCase("en-US");
          if (!stage) {
            if (value("Confidence %") || value("Expected close")) { rowIssue(row, "Pipeline stage", "Choose a pipeline stage with confidence, or clear all three pipeline fields for an ordinary engagement."); continue; }
            delete engagement.pipeline;
          } else {
            if (!["exploring", "qualified", "proposal", "negotiation", "lost"].includes(stage)) { rowIssue(row, "Pipeline stage", "Choose exploring, qualified, proposal, negotiation, or lost."); continue; }
            const confidence = read("Confidence %", current?.pipeline ? String(current.pipeline.confidence) : "").replace(/%$/, "");
            if (!confidence || !Number.isFinite(Number(confidence)) || Number(confidence) < 0 || Number(confidence) > 100) { rowIssue(row, "Confidence %", "Enter confidence from 0 to 100 for this potential SOW."); continue; }
            engagement.pipeline = { stage: stage as NonNullable<EngagementPlan["pipeline"]>["stage"], confidence: Number(confidence), expectedClose: read("Expected close", current?.pipeline?.expectedClose ?? "") || null };
          }
        }

        merge<AdminMission>(row, found.existing, { ...fields, engagement }, data.missions, missions, missionKey, `${missionName} · ${clientCode}`);
        const saved = missions.get(missionKey)?.[0]; if (saved) { engagementRows.set(saved.id, row); touchedEngagements.add(saved.id); }
      } else merge<AdminMission>(row, found.existing, fields, data.missions, missions, missionKey, `${missionName} · ${clientCode}`);
    }
  }
  // Validate complete engagements after every role row has merged. A bad child row
  // prevents the whole workbook from applying, including its parent/client changes.
  for (const mission of data.missions.filter(item => item.engagement && touchedEngagements.has(item.id))) {
    const result = engagementPlanSchema.safeParse(mission.engagement);
    if (!result.success) for (const issue of result.error.issues) {
      const role = issue.path[0] === "roles" && typeof issue.path[1] === "number" ? mission.engagement!.roles[issue.path[1]] : undefined;
      const row = role ? roleRows.get(key(mission.id, role.name.toLocaleLowerCase())) ?? engagementRows.get(mission.id) : engagementRows.get(mission.id);
      const fieldKey = String(issue.path[role ? 2 : 0] ?? "Row");
      const field = ({ sowReference: "SOW reference", status: "Status", signedOn: "Signed on", start: "Start date", end: "End date", outcomes: "Outcomes", roles: "Engagement roles", name: "Role name", headcount: "Headcount", allocationPercent: "Allocation %", skills: "Skills", responsibilities: "Responsibilities", selectedResourceIds: "Selected people IDs", source: "Source", pipeline: "Pipeline stage, confidence and expected close" } as Record<string, string>)[fieldKey] ?? "Row";
      errors.push({ sheet: row?.sheet ?? "Engagement roles", row: row?.row ?? 0, field, message: issue.message });
    }
  }
  const counts = { adds: changes.filter(change => change.action === "add").length, updates: changes.filter(change => change.action === "update").length, skips: changes.filter(change => change.action === "skip").length };
  if (counts.adds || counts.updates) { draft.revision++; draft.data.asOf = new Date().toISOString(); }
  if (!errors.length) {
    try { parseLocalAdminStore(draft); }
    catch (error) { errors.push({ sheet: "Workbook", row: 0, field: "Workspace", message: error instanceof Error ? error.message : "This import would leave invalid workspace references." }); }
  }
  const sheets = [...new Set(workbook.sheets.filter(sheet => isDataSheet(sheet.name)).map(sheet => sheet.name as SpreadsheetSheetName))].map(name => ({ name, adds: changes.filter(change => change.sheet === name && change.action === "add").length, updates: changes.filter(change => change.sheet === name && change.action === "update").length, unchanged: changes.filter(change => change.sheet === name && change.action === "skip").length }));
  return { draft, counts, sheets, errors, changes };
}

function describeEngagement(plan: EngagementPlan) { return `${plan.pipeline ? `Potential: ${plan.pipeline.stage} · ${plan.pipeline.confidence}% confidence${plan.pipeline.expectedClose ? ` · close ${plan.pipeline.expectedClose}` : ""} · ` : ""}${plan.source === "direct" ? "Direct team plan" : "SOW plan"} · ${plan.status} · ${plan.sowReference || "No SOW reference"} · ${plan.start} to ${plan.end}${plan.signedOn ? ` · signed ${plan.signedOn}` : ""}${plan.outcomes ? ` · ${plan.outcomes}` : ""}`; }
function describeProfile(profile?: ResourceProfile) { return `${profile?.affiliation === "impower" ? "Impower" : profile?.affiliation === "contractor" ? "Contractor" : "Not designated"} · ${formatNamedList(profile?.roles ?? []) || "No delivery roles"} · ${formatNamedList(profile?.skills ?? []) || "No skills"}`; }

export function planSpreadsheetImport(input: LocalAdminStore, raw: SpreadsheetWorkbook): SpreadsheetImportPlan {
  const store = parseLocalAdminStore(input), workbook = workbookSchema.parse(raw);
  const { counts, sheets, errors, changes } = buildPlan(store, workbook);
  return { baselineRevision: store.revision, baselineSnapshot: JSON.stringify(store), workbook, counts, sheets, errors, changes };
}
export function applySpreadsheetImport(input: LocalAdminStore, plan: SpreadsheetImportPlan): LocalAdminStore {
  const store = parseLocalAdminStore(input);
  ensure(plan.baselineRevision === store.revision && plan.baselineSnapshot === JSON.stringify(store), "conflict", "The workspace changed after this preview. Review the spreadsheet again before applying it.");
  ensure(plan.errors.length === 0, "invalid_import", "Fix every spreadsheet issue before applying this import. Nothing has been changed.");
  const rebuilt = buildPlan(store, workbookSchema.parse(plan.workbook));
  ensure(rebuilt.errors.length === 0, "invalid_import", "The spreadsheet no longer passes validation. Review it again; nothing has been changed.");
  return parseLocalAdminStore(rebuilt.draft);
}

/** Parses locally on demand. No upload, macro execution, external-link fetch, or formula evaluation. */
export async function readSpreadsheetFile(file: File): Promise<SpreadsheetWorkbook> {
  ensure(/\.xlsx$/i.test(file.name), "invalid_file", "Choose an .xlsx workbook. Use the BOOKENDS template to match the import columns.");
  ensure(file.size > 0 && file.size <= MAX_SPREADSHEET_BYTES, "too_large", "Choose an Excel workbook no larger than 5 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  ensure(bytes.byteLength <= MAX_SPREADSHEET_BYTES, "too_large", "Choose an Excel workbook no larger than 5 MiB.");
  const { unzipSync, Unzip, UnzipInflate } = await import("fflate");
  let entries = 0, uncompressed = 0;
  try {
    unzipSync(bytes, { filter(entry) {
      entries++; uncompressed += entry.originalSize;
      ensure(entries <= 2000 && uncompressed <= MAX_UNCOMPRESSED_BYTES, "too_large", "This workbook expands beyond the supported size. Remove unused sheets or embedded media and try again.");
      return false;
    } });
    ensure(entries > 0, "invalid_file", "This file is not a readable Excel workbook.");
    // Directory sizes can be falsified. Count actual streamed output in small input
    // chunks before ExcelJS is allowed to allocate a complete workbook.
    let actualBytes = 0, fileCount = 0, cellCount = 0, mergeCount = 0, mergedCells = 0, formattedColumns = 0;
    const paths = new Set<string>();
    const stream = new Unzip(entry => {
      ensure(++fileCount <= 2000 && !paths.has(entry.name), "invalid_file", "This workbook contains too many or duplicate archive entries.");
      ensure(!entry.name.startsWith("/") && !entry.name.includes("\\") && !entry.name.split("/").some((part, index, parts) => part === "." || part === ".." || (part === "" && index < parts.length - 1)), "invalid_file", "This workbook contains unsupported archive paths. Save a standard Excel copy.");
      paths.add(entry.name);
      const inspectXml = /\.xml$/i.test(entry.name), chunks: Uint8Array[] = [];
      entry.ondata = (error, chunk, final) => {
        if (error) throw error;
        actualBytes += chunk.byteLength;
        ensure(actualBytes <= MAX_UNCOMPRESSED_BYTES, "too_large", "This workbook expands beyond 20 MiB. Remove unused sheets or embedded media and try again.");
        if (inspectXml) chunks.push(chunk);
        if (!final || !inspectXml) return;
        const bytes = new Uint8Array(chunks.reduce((sum, part) => sum + part.byteLength, 0));
        let offset = 0; for (const part of chunks) { bytes.set(part, offset); offset += part.byteLength; }
        const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        ensure(!/<!DOCTYPE|<!ENTITY/i.test(xml), "invalid_file", "Use a standard Excel workbook without XML document entities.");
        if (!/^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name)) return;
        for (const match of xml.matchAll(/<(?:[\w.-]+:)?row\b[^>]*\br\s*=\s*["']([^"']+)["']/g)) ensure(/^\d+$/.test(match[1]) && Number(match[1]) >= 1 && Number(match[1]) <= MAX_ROWS, "too_large", `A worksheet contains an unsupported row (${match[1]}). Keep worksheet data and formatting within rows 1–1004.`);
        for (const match of xml.matchAll(/<(?:[\w.-]+:)?col\b([^>]*)>/g)) {
          const min = /\bmin\s*=\s*["'](\d+)["']/.exec(match[1]), max = /\bmax\s*=\s*["'](\d+)["']/.exec(match[1]);
          ensure(min && max && Number(min[1]) >= 1 && Number(max[1]) >= Number(min[1]) && Number(max[1]) <= 16_384, "too_large", "Worksheet column formatting exceeds Excel's physical column limit.");
          formattedColumns += Number(max[1]) - Number(min[1]) + 1;
          ensure(formattedColumns <= 100_000, "too_large", "This workbook contains too much column formatting. Remove unused worksheet formatting and try again.");
        }
        for (const match of xml.matchAll(/<(?:[\w.-]+:)?c\b[^>]*\br\s*=\s*["']([^"']+)["']/g)) {
          const point = /^([A-Z]+)(\d+)$/.exec(match[1]);
          const column = point && [...point[1]].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
          ensure(++cellCount <= 100_000 && point && column && column <= MAX_COLUMNS && Number(point[2]) >= 1 && Number(point[2]) <= MAX_ROWS, "too_large", `A worksheet contains a cell outside the supported import area (${match[1]}). Keep data in the template columns and rows.`);
        }
        for (const match of xml.matchAll(/<(?:[\w.-]+:)?mergeCell\b[^>]*\bref\s*=\s*["']([^"']+)["']/g)) {
          ensure(++mergeCount <= 200, "too_large", "This workbook contains too many merged areas. Use the import template.");
          const points: { column: number; row: number }[] = [];
          for (const address of match[1].split(":")) {
            const point = /^([A-Z]+)(\d+)$/.exec(address);
            const column = point && [...point[1]].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
            ensure(point && column && column <= MAX_COLUMNS && Number(point[2]) >= 1 && Number(point[2]) <= MAX_ROWS, "too_large", "A merged area extends beyond the supported import area. Use the template's worksheet layout.");
            points.push({ column, row: Number(point[2]) });
          }
          const first = points[0], last = points[points.length - 1];
          ensure(points.length <= 2 && last.column >= first.column && last.row >= first.row, "invalid_file", "This workbook contains an invalid merged area.");
          mergedCells += (last.column - first.column + 1) * (last.row - first.row + 1);
          ensure(mergedCells <= 100_000, "too_large", "The workbook's merged areas cover too many cells. Use the template's worksheet layout.");
        }
      };
      entry.start();
    });
    stream.register(UnzipInflate);
    for (let offset = 0; offset < bytes.length; offset += 4096) stream.push(bytes.subarray(offset, offset + 4096), offset + 4096 >= bytes.length);
  } catch (error) {
    if (error instanceof SpreadsheetImportError) throw error;
    throw new SpreadsheetImportError("invalid_file", "This file is not a readable .xlsx workbook. Open it in Excel and save a new copy.");
  }
  const { default: ExcelJS } = await import("exceljs");
  const excel = new ExcelJS.Workbook();
  try { await excel.xlsx.load(bytes.buffer as Parameters<typeof excel.xlsx.load>[0]); }
  catch { throw new SpreadsheetImportError("invalid_file", "This workbook could not be read. Save it as a standard, unencrypted .xlsx file and try again."); }
  ensure(excel.worksheets.length <= 20, "too_large", "Import at most 20 worksheets in one workbook.");
  const result: SpreadsheetWorkbook = { sheets: [], errors: [] };
  for (const sheet of excel.worksheets) {
    if (sheet.name === "Start here") continue;
    // Retain presence for the preview's reference-only notice without allowing
    // reference contents to enter editable rows or permission/policy commands.
    if (isReferenceSheet(sheet.name)) { result.sheets.push({ name: sheet.name, rows: [] }); continue; }
    const rows: SpreadsheetCell[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (isDataSheet(sheet.name) && rowNumber < 4) return;
      row.eachCell({ includeEmpty: false }, (cell, column) => {
        if (cell.value === null || cell.value === undefined || cell.value === "") return;
        if (rowNumber > MAX_ROWS || column > MAX_COLUMNS) {
          result.errors!.push({ sheet: sheet.name, row: rowNumber, field: columnName(column - 1), message: rowNumber > MAX_ROWS ? "Move data into rows 5–1004; later data cannot be imported." : "Move data into a supported template column; this column is outside the import area." }); return;
        }
        let value: SpreadsheetCell;
        if (cell.value instanceof Date && Number.isFinite(cell.value.getTime()) && ["Start date", "End date", "Signed on", "Expected close", "Anchor date", "Until date"].some(header => String(sheet.getCell(4, column).value).trim().toLowerCase() === header.toLowerCase())) value = cell.value.toISOString().slice(0, 10);
        else if (typeof cell.value === "number" && ["allocation %", "confidence %"].includes(String(sheet.getCell(4, column).value).trim().toLowerCase()) && (cell.numFmt ?? "").replace(/"[^"]*"|\\./g, "").includes("%")) value = cell.value * 100;
        else if (typeof cell.value === "string" || typeof cell.value === "number" || typeof cell.value === "boolean") value = cell.value;
        else if (typeof cell.value === "object" && ("formula" in cell.value || "sharedFormula" in cell.value)) value = { formula: String(cell.formula || "formula") };
        else if (typeof cell.value === "object" && "hyperlink" in cell.value && typeof cell.value.text === "string") value = cell.value.text;
        else if (typeof cell.value === "object" && "richText" in cell.value) value = cell.value.richText.map(part => part.text).join("");
        else value = { unsupported: cell.value instanceof Date ? "date" : "non-text cell" };
        while (rows.length < rowNumber) rows.push([]);
        while (rows[rowNumber - 1].length < column) rows[rowNumber - 1].push(null);
        rows[rowNumber - 1][column - 1] = value;
      });
    });
    result.sheets.push({ name: sheet.name, rows });
  }
  return result;
}
