# Core restructure plan: the config edge

Status: draft, written for the owner on 2026-11-29. Nothing is final until the owner agrees to this
text. No production code changed. The LikeC4 model in `docs/arch` already shows the target state,
per the rule to update the model during planning.

## Goal

- The barrel API of `@memlens/core` does not change. Every public name keeps its name and its kind.
- `domain/` holds pure rules: no file read, no TOML parse, no zod.
- One new module owns the configuration edge: the zod schemas of the three layers and the merge over
  typed values.
- `store/` stays the persistence edge, and the `Store` class stays the port. No full
  ports-and-adapters ceremony: one engine, three thin frontends.

## Module boundaries

The new module is `packages/core/src/config/`, one edge module beside `domain/` and `store/`. The
name follows the flat convention of `store/`, the existing persistence edge.

| File | Purpose |
| --- | --- |
| `src/config/schema.ts` | The zod schemas of the three layers. Each schema satisfies its layer type, so a type drift fails the build. |
| `src/config/load.ts` | Read the base TOML text and the harness rows into one complete layer each. |
| `src/config/merge.ts` | Merge the three layers into one resolved configuration over typed values. |
| `src/config/paths.ts` | Give the platform directories and expand the tilde. This file reads the platform and the environment. |
| `src/config/errors.ts` | Turn the zod issues into `MemlensError` with the code `Data`. The message wording follows the open decision below. |

The domain keeps two files:

| File | Purpose |
| --- | --- |
| `src/domain/config.ts` | The pure rules: the glob match, the scope listing, the store path pick, and the profile names. |
| `src/domain/config-types.ts` | The layer types and the default values. The file does not move, because the domain code reads its types and the edge imports from the domain. |

The dependency rule: `domain/` imports no file of `config/`. The edge imports the types and the pure
rules of the domain.

`src/domain/config-read.ts` moves to `src/config/read.ts` in the first commit and dies in the third
commit, when the schemas replace its readers.

## Public API check

The barrel `src/index.ts` keeps every name. Only the source paths change. No package imports a deep
path of the config files today (checked in the CLI, the plugin, and the UI source).

Ten values today from `./domain/config.js`:

| Name | Source after |
| --- | --- |
| `expandTilde` | `./config/paths.js` |
| `globMatches` | `./domain/config.js` |
| `listed` | `./domain/config.js` |
| `loadBaseConfig` | `./config/load.js` |
| `loadPatchConfig` | `./config/load.js` |
| `loadPresetConfig` | `./config/load.js` |
| `nativeDirs` | `./config/paths.js` |
| `profileNames` | `./domain/config.js` |
| `resolveConfig` | `./config/merge.js` |
| `storePath` | `./domain/config.js` |

Twelve names from `./domain/config-types.js` stay at the same path: the types `BaseConfig`, `Budget`,
`CompactionConfig`, `PatchConfig`, `PresetConfig`, `ResolvedConfig`, `Rule`, `ScopeDefault`,
`StoreConfig`, `SubagentMode`, and the constants `DEFAULT_REVIEW_DAYS`, `NUDGE_TEXTS`.

The proof: `pnpm run verify` typechecks the CLI, the plugin, and the UI against the barrel, and the
core tests import the moved names. Commit 1 also changes the import paths of
`tests/config.test.ts` and no test body.

## The zod dependency

Proposal: add `"zod": "4.6.6"` to the dependencies of `@memlens/core`, as an exact pin. The pin
matches the plugin development dependency and the host peer range `^4.6.6`, so the lockfile keeps
one copy. zod 4.6.6 declares no engines and no dependencies, so the core `engines` field stays
`^22.19.0 || >=24.0.0` and no frontend changes its Node requirement.

Bundle impact:

- The CLI bundles core into one file with no externals, so `dist/cli.js` grows by the zod code.
- The plugin build keeps zod external, and the host provides it at run time, so the plugin bundle
  does not change.
- The UI client imports types from the barrel and values only from `@memlens/core/view`, so no
  browser bundle holds zod.

## Commit series

Each commit leaves `pnpm run verify` green. The command runs the build, the typecheck, the tests,
the lint, the document check, and the change check.

1. `refactor: move the config parsing out of the domain`
   - Move `src/domain/config-read.ts` to `src/config/read.ts` with no logic change.
   - Split `src/domain/config.ts`: the three loaders and the TOML parse move to
     `src/config/load.ts`, `resolveConfig` moves to `src/config/merge.ts`, the platform helpers move
     to `src/config/paths.ts`. The four pure rules stay.
   - Update the barrel paths and the test import paths. Write the module contract of each new file
     before its code.
2. `refactor: validate the config layers through zod schemas`
   - Add the zod dependency and run `pnpm install`.
   - Add `src/config/schema.ts`. Bind each schema with `satisfies z.ZodType<...>` per layer, the
     same trick that commit 5c47106 used for the wire schemas. Use `strictObject` for the key
     whitelists, `.int().min(1)` for the counts, and refinement for the scope keys, the `{repo}`
     placeholder, and the `{n}` part of the nudge texts.
   - Rewire the readers of `src/config/read.ts` to run the schemas behind the same `expect*` API,
     with the same error texts.
   - Proof of no behavior change: `tests/config.test.ts` stays unchanged and green.
3. `refactor: remove the expect helpers and route the config errors`
   - Delete `src/config/read.ts`. The loaders call the schemas.
   - Add `src/config/errors.ts` with the wording of the open decision. The loaders always raise
     `MemlensError`, because the CLI maps its codes to exit codes.
   - Update the error assertions of the tests in the same commit, when the decision changes the
     texts.
4. `docs: describe the config edge`
   - Update the core section of `docs/architecture.md` to name the boundary and the pure domain.
   - `docs/configuration.md` needs no change: the keys, the defaults, and the user behavior stay
     the same. No new glossary row and no new ADR without agreement.
   - The LikeC4 model was updated during planning; run `pnpm run arch:export` again and confirm no
     drift.

## Open decision: the error wording

The hand-written error texts are user-facing. The profile page and the console show the load error
of an invalid base file. Example: `store.idle is not a whole number above 0`.

- Option A, keep the wording. Each zod check states its error text, and one formatter in
  `errors.ts` rebuilds the paths that carry a name or an index, for example `profile.<name>.budget`.
  Cost: about 90 lines, and each new check must state its text. The current tests keep passing.
- Option B, accept the zod wording. `errors.ts` shrinks to a thin wrapper that adds the path and
  raises `MemlensError`. Cost: the user-facing texts change, and the error assertions of
  `tests/config.test.ts` and the plugin config tests need updates in the same commit.

Recommendation: option A. The texts name the exact field, the tests pin them today, and the cost
stays inside one file.

## Risks and the test that covers each

| Risk | Cover |
| --- | --- |
| A public name disappears or changes its kind | `pnpm run verify` typechecks the CLI, the plugin, and the UI against the barrel. |
| A schema accepts or refuses the wrong input: an unknown key, a count limit, `{repo}`, `{n}`, the scope grammar | The rejection cases of `tests/config.test.ts` stay unchanged and green in commit 2. |
| The optional patch and preset fields break the type check under `exactOptionalPropertyTypes` | The build fails at compile time. The `Wire` helper of commit 5c47106 is the known fix. |
| The error wording changes and reaches the operator | Option A keeps the texts. The regex assertions of `tests/config.test.ts` and the plugin config tests pin them. |
| The merge order of the three layers changes | The resolve cases of `tests/config.test.ts` and the plugin service tests cover the order. |
| A raw `ZodError` escapes a loader and the CLI prints no exit code | One new test asserts that each loader raises `MemlensError` with the code `Data`. |
