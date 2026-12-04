# 0029. Note order

Status: accepted. This record replaces the slot rule of [0026 Memory model](0026-memory-model.md) and
the period of a temporary line of [0013 Tree model](0013-tree-model.md). It also replaces the rule of
[0028 Agent note time](0028-agent-note-time.md) that the note time sets the position of a note.

## Context

The store keeps a slot for each note, and the slot is the rank of its `(ts, id)` key in its scope.
The CLI, the console, and import accept any note time. A write with a past note time takes a slot
below the notes of a later time. That write shifts each later slot and deletes each node over that
part of the tree. One note with a past date thus invalidates most summaries of a large scope.

A write with a future date shifts again at each later write, until the clock passes that date. Each
shift changes the addresses that the agent holds, and `memory_note` reports the shift. The directions
rank a scope by the note time of its newest live note. A note with a future date thus holds its scope
at the first rank.

A note states what is true at its write, also when the note reports a past event. The order of the
writes is thus the order that the memory needs.

## Decision

The notes of a scope stand in the order of their `id` values. The slot of a note is its rank in that
order. The store keeps no slot column, and a new note is one insert. The import, the move, and a
scope change follow the same order.

The store mints each `id` from its clock, and the clock stays above each `id` that the store
receives. A new note thus has the greatest `id` of the store and stands last.

The note time is a label and a search filter. No write places a note by its note time, and the store
accepts a future date. The date span of a range runs from the earliest to the latest note time of its
live notes.

The directions rank a scope by the `id` of its newest live note. The age of the scope is the time
from the minting of that `id` to now.

The answer of `memory_note` has no `moved` field.

## Alternatives

Keep `(ts, id)` and refuse a future note time. A note with a past date still shifts a large part of a
scope.

Add each incoming row at the tail. Old notes then stand to the right of newer notes, and the tree
reads them as the newest state. Two stores with the same rows keep different orders.

Keep a stored slot. Each insert then needs a rank lookup and a shift of the rows above it, and an
import needs a replay of these shifts.

Place a row by `created_at` and `id`. A merge changes `created_at`, and a tombstone does not carry it.

Mint each `id` from the system clock. A step back of that clock places a new note below other notes.

## Consequences

A new note deletes only the nodes that cover the last slots of its scope. An amend that changes the
note time changes no slot. An address stays valid until a row with a smaller `id` enters the scope.

The import, the move, and a scope change can bring rows with smaller `id` values. The rows above them
get other slots, and the nodes over them are invalid. Two stores with the same rows keep the same
order.

The change keeps each note row, and a scope has no empty slot below its last note. A scope that an
older build ordered by note time gets a new order. The nodes over the changed slots are invalid.

The date controls stay in the CLI, the console, and import, and a future date changes no order.
