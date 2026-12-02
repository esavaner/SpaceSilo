# Working with Linear

This repository is the canonical source for Linear workflow and engineering rules. The Linear document `Agent Guide — How we work in Linear` links here instead of duplicating this file.

## Ownership

| Source | Owns |
|---|---|
| Linear **SpaceSilo — Product Overview** | Product vision, principles, glossary, feature map, definition of done |
| Linear **project** | Feature specification and status |
| Linear **issue** | One implementation story and its acceptance criteria |
| Repository `AGENTS.md` | Engineering commands, architecture entry points, localization, validation |
| This file | Issue hierarchy, labels, states, templates, and agent workflow |

Engineering details belong in the repository because they change with the code.

## Hierarchy

SpaceSilo uses workspace `space-silo`, team **Space silo**, and key `SPA`. There are no sprints, cycles, or milestones.

- **Project:** one feature area such as Files, Gallery, or Backups.
- **Issue (`SPA-<n>`):** one user-visible capability, covering every layer it needs.
- **Sub-issue:** use only when a story is too large for one PR.

Work is ordered by priority and `blocked by` relations. Do not start an issue whose blockers are not **Done**.

## Labels and states

Type labels: `Feature`, `Improvement`, `Bug`, `Tech debt`, `Security`, `Idea`.

Layer labels: `Backend`, `Client`, `Shared`, `Infra`. Apply every affected layer.

State flow:

`Backlog` → `Todo` → `In Progress` → `In Review` → `Done`

Use `Canceled` or `Duplicate` when applicable. **In Review** means implementation is complete and waiting for the user's manual device/web check. Only the user moves an issue to **Done**.

## Agent workflow

1. Read the Product Overview once per session, then the issue's project, issue, and blockers.
2. If the issue is `Todo` or otherwise ready, move it to **In Progress**.
3. Use the Linear branch name when the user requests a branch, and mention `SPA-<n>` in commits and PRs.
4. Implement according to `AGENTS.md`; use shared → backend → client order when all are affected.
5. Validate the affected packages and add focused tests for backend behavior.
6. Tick completed acceptance criteria.
7. Comment with what changed, deviations or omissions, and what the user should test manually.
8. Move the issue to **In Review**.
9. If the specification is wrong, update the issue/project. Put separate follow-up work in a new linked Backlog issue.

## Issue template

```markdown
## Story
As a <role>, I want <capability>, so that <benefit>.

## Acceptance criteria
- [ ] Observable, testable outcome

## Implementation
**Shared:** DTO, Prisma, or component changes
**Backend:** endpoint, service, guard, or test changes
**Client:** screen, hook, API client, and i18n changes

## Edge cases
- ...

## Code pointers
- `path/to/file.ts:line`

## Out of scope
- ...
```

Keep only sections that add information. Done issues replace acceptance criteria with **Behavior**, describing current code truth.

When creating an issue:

- Use an imperative title, such as `Move files between folders`.
- Set its project, type label, and all affected layer labels.
- Link blockers and related issues explicitly.
- Keep one user-visible capability per issue unless a separate layer can ship independently.
