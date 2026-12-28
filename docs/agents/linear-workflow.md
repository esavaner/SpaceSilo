# Linear workflow

Use **Space silo** (`SPA`).

## Implement an issue

1. Read the [Product Overview](https://linear.app/space-silo/document/spacesilo-product-overview-bbd2dec77664) once per session, then the project, issue and blockers. Wait for blockers to be **Done**.
2. Move to **In Progress** before coding. If asked to branch, use Linear's branch name. Include `SPA-<n>` in commits and PRs.
3. Validate, tick completed criteria, update affected specs and link follow-ups as **Backlog** issues.
4. Comment on changes, deviations, omissions and manual checks. Move validated work to **In Review**. Only the user marks **Done**.

## Write an issue

- Check for duplicates. Use an imperative title for one capability across layers. Split only for multiple PRs.
- Set project, priority, blockers and related links. Use **Todo** for ready work, **Backlog** for later, **Canceled** or **Duplicate** as applicable.
- Pick one type (`Feature`, `Improvement`, `Bug`, `Tech debt`, `Security`, `Idea`) and all affected layers (`Shared`, `Backend`, `Client`, `Infra`).
- Keep **Story** (who benefits and why) and testable **Acceptance criteria** checkboxes where useful. For **Done** issues, describe current **Behavior** instead.
