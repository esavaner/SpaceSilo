# Linear workflow

Use team **Space silo** (`SPA`).

## Implement an issue

1. Read the [Product Overview](https://linear.app/space-silo/document/spacesilo-product-overview-bbd2dec77664) once per session, then the project, issue and blockers. Wait for all blockers to be **Done**.
2. Move to **In Progress** before coding. If the user requests a branch, use Linear's branch name. Include `SPA-<n>` in commits and PRs.
3. Validate, tick completed criteria, correct outdated specs in scope and link separate follow-ups as **Backlog** issues.
4. Comment on changes, deviations, omissions and manual checks. Move validated work to **In Review**. Only the user marks issues **Done**.

## Write an issue

Search for duplicates. Use an imperative title for one capability across layers. Split only for multiple PRs.

- Set project, priority and blocker or related links. Use **Todo** for ready work, **Backlog** for future work, **Canceled** or **Duplicate** where applicable.
- Pick one type (`Feature`, `Improvement`, `Bug`, `Tech debt`, `Security`, `Idea`) and all affected layers (`Shared`, `Backend`, `Client`, `Infra`).
- Keep useful sections only. State who benefits and why under **Story**. Use testable **Acceptance criteria** checkboxes. For **Done** issues, describe current **Behavior** instead.
