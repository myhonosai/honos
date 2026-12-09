/**
 * 0730: notes and follow-up tasks on any contact of one exact school, shown on the contact card (owner, 2026-12-03).
 * Notes: many per person, 1-2,000 characters, pin to the top, removed notes are kept as removed (never erased).
 * Tasks: title, optional due time, priority, Open -> Done or Cancelled, Reopen, edit. Nothing is sent, charged or scheduled.
 * The database decides the human, school, person and permission; ids here are selectors only.
 */
import { accountClosed, accountUuid } from './school-owner-invitations.js';

export const CONTACT_NOTE_ACTIONS = ['ADD', 'PIN', 'UNPIN', 'REMOVE'] as const;
export type ContactNoteAction = typeof CONTACT_NOTE_ACTIONS[number];
export const CONTACT_TASK_ACTIONS = ['ADD', 'EDIT', 'DONE', 'REOPEN', 'CANCEL'] as const;
export type ContactTaskAction = typeof CONTACT_TASK_ACTIONS[number];
export const CONTACT_TASK_PRIORITIES = ['LOW', 'NORMAL', 'HIGH'] as const;
export type ContactTaskPriority = typeof CONTACT_TASK_PRIORITIES[number];
export const CONTACT_TASK_STATUSES = ['OPEN', 'DONE', 'CANCELLED'] as const;
export type ContactTaskStatus = typeof CONTACT_TASK_STATUSES[number];
export const CONTACT_NOTE_MAX = 2000;
export const CONTACT_TASK_TITLE_MAX = 120;
export const CONTACT_WORK_LIST_MAX = 100;

export interface ContactNoteChangeInput {
  schoolId: string; personId: string; action: ContactNoteAction; noteId: string | null; expectedVersion: number | null; body: string | null;
}
export interface ContactTaskChangeInput {
  schoolId: string; personId: string; action: ContactTaskAction; taskId: string | null; expectedVersion: number | null;
  title: string | null; dueAt: string | null; priority: ContactTaskPriority | null;
}
export interface ContactNote { noteId: string; version: number; body: string; pinned: boolean; authorName: string; mine: boolean; createdAt: string }
export interface ContactTask {
  taskId: string; version: number; title: string; priority: ContactTaskPriority; status: ContactTaskStatus;
  dueAt: string | null; createdByName: string; createdAt: string; closedAt: string | null;
  /** 0769: the staff member who holds the task, or null. */
  assigneeId: string | null; assigneeName: string | null;
}
/** 0769: a staff member of the school who can read people and so may hold a task (editors only; empty for readers). */
export interface ContactTaskAssignee { assigneeId: string; name: string }
export interface ContactWork {
  personId: string; canEdit: boolean; notes: readonly ContactNote[]; tasks: readonly ContactTask[]; assignees: readonly ContactTaskAssignee[];
}
/** 0769: assign an open task to a staff member (or clear it with null). The assignee, if not the person assigning, gets one email. */
export interface ContactTaskAssignInput { schoolId: string; personId: string; taskId: string; expectedVersion: number; assigneeId: string | null }
export const CONTACT_TASK_ASSIGNEES_MAX = 200;
export interface ContactNoteChangeResult { noteId: string; work: ContactWork }
export interface ContactTaskChangeResult { taskId: string; work: ContactWork }

// eslint-disable-next-line no-control-regex
const NOTE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** The exact UTC instant shape the database writes and accepts (milliseconds, Z). */
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function fail(response: boolean): never { throw new Error(response ? 'PERSON_RESPONSE_INVALID' : 'PERSON_INPUT_INVALID'); }
function closed(v: unknown, keys: readonly string[], response: boolean): Record<string, unknown> { try { return accountClosed(v, keys); } catch { fail(response); } }
function id(v: unknown, response: boolean): string { try { return accountUuid(v); } catch { fail(response); } }
function oneOf<T extends string>(v: unknown, set: readonly T[], response: boolean): T {
  if (typeof v !== 'string' || !(set as readonly string[]).includes(v)) fail(response);
  return v as T;
}
function version(v: unknown, response: boolean): number {
  if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 999_999_999) fail(response);
  return v as number;
}
function text(v: unknown, max: number, lines: boolean, response: boolean): string {
  if (typeof v !== 'string') fail(response);
  const t = v.trim();
  if (!t || t.length > max || (lines ? NOTE_CONTROL : CONTROL).test(t) || (response && t !== v)) fail(response);
  return t;
}
/** A real UTC instant in 2000-2099, written exactly as the database writes it. */
export function contactInstant(v: unknown, response = false): string {
  if (typeof v !== 'string' || !UTC.test(v)) fail(response);
  const d = new Date(v);
  if (Number.isNaN(d.getTime()) || d.toISOString() !== v || v < '2000-01-01' || v >= '2100-01-01') fail(response);
  return v;
}
function instantOrNull(v: unknown, response: boolean): string | null { return v === null ? null : contactInstant(v, response); }

export function validateContactNoteChangeInput(v: unknown): ContactNoteChangeInput {
  const o = closed(v, ['schoolId', 'personId', 'action', 'noteId', 'expectedVersion', 'body'], false);
  const action = oneOf(o.action, CONTACT_NOTE_ACTIONS, false);
  const base = { schoolId: id(o.schoolId, false), personId: id(o.personId, false), action };
  if (action === 'ADD') {
    if (o.noteId !== null || o.expectedVersion !== null) fail(false);
    return Object.freeze({ ...base, noteId: null, expectedVersion: null, body: text(o.body, CONTACT_NOTE_MAX, true, false) });
  }
  if (o.body !== null) fail(false);
  return Object.freeze({ ...base, noteId: id(o.noteId, false), expectedVersion: version(o.expectedVersion, false), body: null });
}

export function validateContactTaskChangeInput(v: unknown): ContactTaskChangeInput {
  const o = closed(v, ['schoolId', 'personId', 'action', 'taskId', 'expectedVersion', 'title', 'dueAt', 'priority'], false);
  const action = oneOf(o.action, CONTACT_TASK_ACTIONS, false);
  const base = { schoolId: id(o.schoolId, false), personId: id(o.personId, false), action };
  const target = action === 'ADD'
    ? (o.taskId !== null || o.expectedVersion !== null ? fail(false) : { taskId: null, expectedVersion: null })
    : { taskId: id(o.taskId, false), expectedVersion: version(o.expectedVersion, false) };
  if (action === 'ADD' || action === 'EDIT')
    return Object.freeze({ ...base, ...target, title: text(o.title, CONTACT_TASK_TITLE_MAX, false, false), dueAt: instantOrNull(o.dueAt, false),
      priority: oneOf(o.priority, CONTACT_TASK_PRIORITIES, false) });
  if (o.title !== null || o.dueAt !== null || o.priority !== null) fail(false);
  return Object.freeze({ ...base, ...target, title: null, dueAt: null, priority: null });
}

export function validateContactTaskAssignInput(v: unknown): ContactTaskAssignInput {
  const o = closed(v, ['schoolId', 'personId', 'taskId', 'expectedVersion', 'assigneeId'], false);
  return Object.freeze({ schoolId: id(o.schoolId, false), personId: id(o.personId, false), taskId: id(o.taskId, false),
    expectedVersion: version(o.expectedVersion, false), assigneeId: o.assigneeId === null ? null : id(o.assigneeId, false) });
}

function note(v: unknown): ContactNote {
  const o = closed(v, ['noteId', 'version', 'body', 'pinned', 'authorName', 'mine', 'createdAt'], true);
  if (typeof o.pinned !== 'boolean' || typeof o.mine !== 'boolean') fail(true);
  return Object.freeze({ noteId: id(o.noteId, true), version: version(o.version, true), body: text(o.body, CONTACT_NOTE_MAX, true, true),
    pinned: o.pinned, authorName: text(o.authorName, 200, false, true), mine: o.mine, createdAt: contactInstant(o.createdAt, true) });
}
function task(v: unknown): ContactTask {
  const o = closed(v, ['taskId', 'version', 'title', 'priority', 'status', 'dueAt', 'createdByName', 'createdAt', 'closedAt', 'assigneeId', 'assigneeName'], true);
  const status = oneOf(o.status, CONTACT_TASK_STATUSES, true);
  const closedAt = instantOrNull(o.closedAt, true);
  if ((status === 'OPEN') !== (closedAt === null)) fail(true);
  const assigneeId = o.assigneeId === null ? null : id(o.assigneeId, true);
  // A display name can be blank in the database; it then shows as "a staff member".
  const assigneeName = assigneeId === null ? (o.assigneeName === null ? null : fail(true))
    : (o.assigneeName === null || o.assigneeName === '' ? '' : text(o.assigneeName, 200, false, true));
  return Object.freeze({ taskId: id(o.taskId, true), version: version(o.version, true), title: text(o.title, CONTACT_TASK_TITLE_MAX, false, true),
    priority: oneOf(o.priority, CONTACT_TASK_PRIORITIES, true), status, dueAt: instantOrNull(o.dueAt, true),
    createdByName: text(o.createdByName, 200, false, true), createdAt: contactInstant(o.createdAt, true), closedAt, assigneeId, assigneeName });
}
function assignee(v: unknown): ContactTaskAssignee {
  const o = closed(v, ['assigneeId', 'name'], true);
  return Object.freeze({ assigneeId: id(o.assigneeId, true), name: text(o.name, 200, false, true) });
}

/** Closed read of one person's notes and tasks; a different person than asked for is refused. */
export function validateContactWork(v: unknown, personId?: string): ContactWork {
  const o = closed(v, ['personId', 'canEdit', 'notes', 'tasks', 'assignees'], true);
  const pid = id(o.personId, true);
  if (personId !== undefined && pid !== personId.toLowerCase()) fail(true);
  if (typeof o.canEdit !== 'boolean' || !Array.isArray(o.notes) || !Array.isArray(o.tasks) || !Array.isArray(o.assignees)
    || o.notes.length > CONTACT_WORK_LIST_MAX || o.tasks.length > CONTACT_WORK_LIST_MAX || o.assignees.length > CONTACT_TASK_ASSIGNEES_MAX
    || (!o.canEdit && o.assignees.length > 0)) fail(true);
  const notes = o.notes.map(note), tasks = o.tasks.map(task), assignees = o.assignees.map(assignee);
  if (new Set(notes.map(n => n.noteId)).size !== notes.length || new Set(tasks.map(t => t.taskId)).size !== tasks.length
    || new Set(assignees.map(a => a.assigneeId)).size !== assignees.length) fail(true);
  return Object.freeze({ personId: pid, canEdit: o.canEdit, notes: Object.freeze(notes), tasks: Object.freeze(tasks), assignees: Object.freeze(assignees) });
}

export function validateContactNoteChangeResult(v: unknown, personId?: string): ContactNoteChangeResult {
  const o = closed(v, ['noteId', 'work'], true);
  return Object.freeze({ noteId: id(o.noteId, true), work: validateContactWork(o.work, personId) });
}
export function validateContactTaskChangeResult(v: unknown, personId?: string): ContactTaskChangeResult {
  const o = closed(v, ['taskId', 'work'], true);
  return Object.freeze({ taskId: id(o.taskId, true), work: validateContactWork(o.work, personId) });
}
