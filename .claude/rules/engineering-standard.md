# Engineering standard: modern, compliant, current, complete

This applies to all work in this repository. Every solution must be
state-of-the-art and production-ready.

## Modern

- Use only stable, non-deprecated syntax, libraries, frameworks and APIs.
- Reject deprecated elements. If code you touch uses one, replace it with the
  current equivalent instead of building on it.

## Compliant

- Follow the latest actively maintained industry standards and security
  practices for the language, framework or protocol involved.

## Current

- Do not rely on memory for versions, APIs, configuration or facts. Before
  implementing, check the live source:
  - the installed packages and lockfile;
  - the package registry;
  - official documentation;
  - live chain state for addresses, fees and reserves.
- Treat what you remember as possibly outdated until you have checked it.

## Complete

- Deliver end-to-end solutions, not fragments: working code, tests, and the
  project's checks passing (see `.claude/CLAUDE.md`, "Development and
  validation").
- The result must be robust and deployable as delivered.
- Deploying still requires the owner's go-ahead, as the project instructions
  say.
