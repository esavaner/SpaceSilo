# Working with Linear

Use team **Space silo** (`SPA`). The [Product Overview](https://linear.app/space-silo/document/spacesilo-product-overview-bbd2dec77664) defines product rules and MVP scope. Projects describe features. Issues track individual changes. Keep engineering rules in [AGENTS.md](../../AGENTS.md).

## Implement an issue

1. Read the overview once per session, then the project, issue and `blocked by` relations. Check each blocker's status. Start only when all are **Done**.
2. Move ready work to **In Progress** before implementation. Use Linear's branch name if the user requests a branch. Include `SPA-<n>` in commits and PRs.
3. Validate the change and tick completed criteria. Correct outdated specifications within scope. Track separate follow-ups as linked **Backlog** issues.
4. Comment with changes, deviations, omissions and manual checks. Move completed work to **In Review** for the user's device or web check. Only the user moves it to **Done**.

## Write an issue

Search for duplicates first. Set the project, priority and explicit blocker or related links. Cover one capability across all affected layers. Split into sub-issues only when it needs multiple PRs.

- Choose a type from `Feature`, `Improvement`, `Bug`, `Tech debt`, `Security` or `Idea`.
- Add every affected layer from `Shared`, `Backend`, `Client` and `Infra`.
- Use **Backlog** for future work and **Todo** for ready work. Use **Canceled** or **Duplicate** when applicable.

Use an imperative title. Keep only useful sections. When updating a **Done** issue, describe current **Behavior** in place of acceptance criteria.

```markdown
## Story
As a <role>, I want <capability> so I can <benefit>.

## Acceptance criteria
- [ ] Observable, testable outcome
```
