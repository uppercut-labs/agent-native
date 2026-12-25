import {
  bindCapability,
  CapabilityError,
  createCapabilityRegistry,
  defineCapability,
} from '@uppercut-labs/agent-native';
import { fromZod } from '@uppercut-labs/agent-native/schema/zod';
import * as z from 'zod';

export const READ_SCOPE = 'notes:read';
export const WRITE_SCOPE = 'notes:write';

const note = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  updated_at: z.string(),
});

function define(name, { title, description, input, output, risk, scope }) {
  return defineCapability({
    identity: { namespace: 'notes', name, majorVersion: 1 },
    title,
    description,
    input: fromZod(input),
    output: fromZod(output),
    risk,
    access: { kind: 'protected', scopes: [scope] },
  });
}

const listNotes = define('list-notes', {
  title: 'List notes',
  description:
    "List the person's notes, newest first. Use it to find a note's id before get_note or delete_note.",
  input: z.object({ limit: z.number().int().min(1).max(50).default(20) }),
  output: z.object({ notes: z.array(note.omit({ body: true })) }),
  risk: 'read',
  scope: READ_SCOPE,
});
const getNote = define('get-note', {
  title: 'Get a note',
  description: 'Read one note with its body. updated_at says when it was last saved.',
  input: z.object({ id: z.string() }),
  output: note,
  risk: 'read',
  scope: READ_SCOPE,
});
const createNote = define('create-note', {
  title: 'Create a note',
  description: 'Save a new note. It changes nothing that already exists.',
  input: z.object({ title: z.string().min(1).max(120), body: z.string().max(10_000) }),
  output: note,
  risk: 'write',
  scope: WRITE_SCOPE,
});
const deleteNote = define('delete-note', {
  title: 'Delete a note',
  description: 'Permanently delete one note. Read it with get_note first.',
  input: z.object({ id: z.string() }),
  output: z.object({ deleted: z.string() }),
  risk: 'destructive',
  scope: WRITE_SCOPE,
});

// Both transports get these, so tool names, guidance and exposure cannot drift apart.
// docs:start shared-options
export const sharedOptions = {
  serverInfo: { name: 'notes', title: 'Notes', version: '1.0.0' },
  instructions:
    'Notes keeps short dated notes for the signed-in person. Read with list_notes and get_note. Change things only with create_note and delete_note.',
  toolName: ({ identity }) => identity.name.replaceAll('-', '_'),
  surfaceExposure: { mcp: { destructive: ['notes:delete-note@1'] } },
};
// docs:end shared-options

/** Notes per person, in memory. Replace it with your product's own API client. */
export function createNotesRegistry() {
  const notesByOwner = new Map();
  let count = 0;
  // The executor has already authorized this caller.
  const notesOf = ({ caller }) => {
    const notes = notesByOwner.get(caller.subject) ?? new Map();
    notesByOwner.set(caller.subject, notes);
    return notes;
  };
  const find = (id, context) => {
    const found = notesOf(context).get(id);
    if (found === undefined) {
      throw new CapabilityError({
        code: 'NOT_FOUND',
        message: `There is no note ${id}. Call list_notes for the current ids.`,
        details: { retryable: false },
      });
    }
    return found;
  };
  const bind = (definition, execute) =>
    bindCapability(definition, { id: definition.identity.name, targets: ['server'], execute });

  return createCapabilityRegistry(
    [listNotes, getNote, createNote, deleteNote],
    [
      bind(listNotes, ({ limit }, context) => ({
        notes: [...notesOf(context).values()]
          .reverse()
          .slice(0, limit)
          .map(({ body: _, ...summary }) => summary),
      })),
      bind(getNote, ({ id }, context) => find(id, context)),
      bind(createNote, ({ title, body }, context) => {
        count += 1;
        const created = { id: `note_${count}`, title, body, updated_at: new Date().toISOString() };
        notesOf(context).set(created.id, created);
        return created;
      }),
      bind(deleteNote, ({ id }, context) => {
        notesOf(context).delete(find(id, context).id);
        return { deleted: id };
      }),
    ],
  );
}
