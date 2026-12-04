# Architecture decision records

Write an ADR for each decision. The record holds the context, the decision, the alternatives, and
the consequences.

A record that another record replaces leaves this set. The repository holds the decisions that
stand.

## File name

`NNNN-short-title.md`. Use the next number. The title has 3 words maximum.

## Template

```markdown
# NNNN. Title

Status: accepted | replaced by NNNN

## Context

What is true now. What limits the choice.

## Decision

The selected option, in one sentence.

## Alternatives

The other options, and the reason for the refusal.

## Consequences

What becomes easy. What becomes difficult. What a reader must know.
```

## Index

| ID   | Title                | Status                                    |
| -    | -                    | -                                         |
| 0004 | Tree and writer      | accepted                                  |
| 0006 | Scope and config     | accepted                                  |
| 0007 | Slice and context    | accepted                                  |
| 0008 | Redaction            | accepted                                  |
| 0009 | Agent surface        | accepted                                  |
| 0013 | Tree model           | accepted, 0029 replaces its date span     |
| 0018 | Amend metadata       | accepted                                  |
| 0019 | Review time          | accepted                                  |
| 0020 | Storage pivot        | accepted                                  |
| 0021 | Scope tool modes     | accepted                                  |
| 0022 | Plugin configuration | accepted                                  |
| 0023 | Batch compaction     | accepted                                  |
| 0025 | Context refresh      | accepted                                  |
| 0026 | Memory model         | accepted, 0029 replaces its slot rule     |
| 0027 | Proposals            | accepted                                  |
| 0028 | Agent note time      | accepted, 0029 replaces its position rule |
| 0029 | Note order           | accepted                                  |
| 0030 | UUIDv7 identifiers   | accepted                                  |
