---
name: notes
description: Save, find and delete the person's short notes. Use when they ask to remember something, list or look up what they noted, or remove a note.
---

# Notes

The Notes connector keeps short dated notes for the signed-in person.

1. To find a note, call `list_notes`, then `get_note` with the id it returns. A note's `updated_at` says when it was last saved, so report it as "last saved", not as current state.
2. To remember something, call `create_note` once with a short title and the body.
3. To remove a note, call `get_note` first, show the title, and call `delete_note` only after the person says to delete that note.
4. If a call returns `NOT_FOUND`, call `list_notes` for the current ids.
