# 0030. UUIDv7 identifiers

Status: accepted.

## Context

The note id is the only identity across stores, and the slot of a note is the rank of its id. See
0029. The id is a ULID, and the store mints it from its clock. No standard library mints a ULID from
an external clock, so the store carries its own codec.

RFC 9562 defines UUIDv7 with the layout of a ULID: 48 bits of milliseconds, a counter, and random
bits. The `uuid` library mints one from a given time and sequence, so the store clock can drive it.

## Decision

The note id is a UUIDv7 that the `uuid` library mints from the clock of the store. The time part
holds the physical milliseconds, and the sequence part holds the counter.

Each legacy id has its deterministic UUIDv7 copy. The copy holds the same time. Its sequence holds
the top 32 random bits, and its tail holds the next 42. It drops the last 6 bits. The schema migration
rewrites each stored id and each reference to it: the supersede links, the proposal targets, and the
journal targets.

An import of a format 1 file converts each id and each supersede link with the same rule. An old
export thus still merges by id. A format 2 file requires the UUIDv7 form of each id.

## Alternatives

Keep the ULID. The store keeps its own codec, and no library shares the format.

Hand-roll the UUIDv7 mint. The `uuid` library gives the same layout with no house code.

Use `crypto.randomUUIDv7` of Node.js. It mints from the system clock and keeps its counter in the
process, so a restart inside one millisecond loses the order.

## Consequences

An id grows from 26 to 36 characters, and the copy drops 6 bits of the legacy randomness. The copy
keeps the id order of a scope, so no slot moves and no summary goes stale.

A row with an id that is not a legacy id keeps its id. An export that holds such a row does not
import again. Two stores that hold one row still merge by id.
