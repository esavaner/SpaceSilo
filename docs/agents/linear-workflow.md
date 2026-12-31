# Linear workflow

Use **Space silo** (`SPA`). Only the user marks **Done**.

## Implement an issue

1. Read the [Product Overview](https://linear.app/space-silo/document/spacesilo-product-overview-bbd2dec77664) once per session, then the project and issue. Wait for blockers to be **Done**.
2. Set **In Progress** before coding. Use Linear's branch name if asked to branch. Include `SPA-<n>` in commits and PRs.
3. Validate, tick completed criteria, update affected specs and link **Backlog** follow-ups.
4. Comment on changes, deviations, omissions and manual checks. Move validated work to **In Review**.

## Write an issue

- Check for duplicates. Use an imperative title per capability across layers. Split only for separate PRs.
- Set project, priority, blockers and links. Use **Todo** for ready work, **Backlog** for later, **Canceled** or **Duplicate** as applicable.
- Pick one type (`Feature`, `Improvement`, `Bug`, `Tech debt`, `Security`, `Idea`) and all affected layers (`Shared`, `Backend`, `Client`, `Infra`).
- Include **Story** and testable **Acceptance criteria** checkboxes where useful. For **Done** issues describe current **Behavior**.
