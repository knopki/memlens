# 0030. UUIDv7 identifiers

Status: accepted.

## Context

The note id is the only identity across stores, and the slot of a note is the rank of its id. See
0029. The id is a ULID, and the store mints it from its clock. No standard library mints a ULID from
an external clock, so the store carries its own codec.

RFC 9562 defines UUIDv7 with 48 bits of milliseconds and 74 bits for a counter and random data.
A small encoder can pack the store clock into this standard format.

## Decision

The note id is a UUIDv7 that a local encoder mints from the clock of the store.
The time part holds the physical milliseconds. The next 32 bits hold the counter, and 42 random bits follow.
The encoder uses only Node.js builtins and keeps no state. The store clock owns the note order.

A proposal id uses the same encoder with the system time and 74 random bits. It needs no counter.

Each legacy id has its deterministic UUIDv7 copy. The copy holds the same time. Its sequence holds
the top 32 random bits, and its tail holds the next 42. It drops the last 6 bits. The schema migration
rewrites each stored id and each reference to it: the supersede links, the proposal targets, and the
journal targets.

An import of a format 1 file converts each id and each supersede link with the same rule. An old
export thus still merges by id. A format 2 file requires the UUIDv7 form of each id.

## Alternatives

Keep the ULID. The store keeps its own codec, and no library shares the format.

Use the `uuid` library. The store needs only its UUIDv7 encoder with an explicit time and sequence.
A small local encoder meets this need without a package dependency.

Use `crypto.randomUUIDv7` of Node.js. It mints from the system clock and keeps its counter in the
process, so a restart inside one millisecond loses the order.

## Consequences

An id grows from 26 to 36 characters, and the copy drops 6 bits of the legacy randomness. The copy
keeps the id order of a scope, so no slot moves and no summary goes stale.

A row with an id that is not a legacy id keeps its id. An export that holds such a row does not
import again. Two stores that hold one row still merge by id.
