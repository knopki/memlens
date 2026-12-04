# 0028. Agent note time

Status: accepted. [0029 Note order](0029-note-order.md) replaces the rule that the note time sets the
position of a note.

## Context

The note time sets its position in the tree. An insert before existing notes shifts their slots and invalidates summaries.
The agent interface asks the model to use past event dates as note times. Routine writes can thus invalidate many summaries.

## Decision

The `memory_note` tool takes no `ts` field, and the store assigns the write time to each agent note.
An agent proposal also carries no note time. The store assigns the write time when a human accepts the proposal.

The agent puts an event date in the body or longform when that date changes the meaning of the fact.
The agent omits the current date when it only identifies when someone reported or saved the fact.
The CLI, the console, and import retain their date controls.

## Alternatives

Keep `ts` with stronger instructions. The model can still insert routine notes before existing notes.
Limit the permitted date range. Inserts within that range still shift slots and invalidate summaries.
Remove all date controls. This also removes deliberate corrections and historical imports from the human interfaces.

## Consequences

The agent cannot select a past note time through the memory tool. Dates in search filters still refer to note times.
Event dates remain part of the note text. Existing notes and their dates do not change.
This interface limit does not prevent an agent with shell access from using the CLI.
