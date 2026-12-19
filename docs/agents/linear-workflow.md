# Linear workflow

Use team **Space silo** (`SPA`).

## Implement an issue

1. Read the [Product Overview](https://linear.app/space-silo/document/spacesilo-product-overview-bbd2dec77664) once per session, then the project, issue and blockers. Wait until every blocker is **Done**.
2. Move ready work to **In Progress** before coding. If the user requests a branch, use Linear's branch name. Include `SPA-<n>` in commits and PRs.
3. Validate, tick completed criteria and correct outdated specs in scope. Link separate follow-ups as **Backlog** issues.
4. Comment on changes, deviations, omissions and manual checks. Move validated work to **In Review**. Only the user marks issues **Done**.

## Write an issue

Search for duplicates. Use an imperative title and cover one capability across layers. Split only for multiple PRs.

- Set project, priority and explicit blocker or related links.
- Choose one type from `Feature`, `Improvement`, `Bug`, `Tech debt`, `Security` or `Idea`. Add all affected layers from `Shared`, `Backend`, `Client` and `Infra`.
- Use **Todo** for ready work, **Backlog** for future work and **Canceled** or **Duplicate** when applicable.
- Keep useful sections only. Under **Story**, state who benefits and why. Use testable checkboxes under **Acceptance criteria**. For **Done** issues, replace criteria with current **Behavior**.
