# Contributing to Vertecs

Thank you for your interest in contributing to **Vertecs**! Whether you are fixing a bug, improving documentation, adding tests, or designing a new engine subsystem, your help is welcome.

## Design Invariants

Before opening a pull request, please read [docs/architecture.md](./docs/architecture.md) and make sure your changes preserve Vertecs's core invariants:

1. **Zero game-domain coupling** — `src/` must only contain generic engine primitives. Never introduce game-specific rules, story terms, or balance tables into `vertecs`.
2. **Minimal runtime dependencies** — Keep `three` as the sole runtime dependency. Avoid pulling in heavy third-party packages when a clean, self-contained module suffices.
3. **Headless-first compatibility** — Core simulation (`core/`, `world/`, `environment/`, `time/`, `runtime3d/`) must remain importable and runnable in Node without DOM or WebGL globals (`typeof window` / `typeof location` guarded).
4. **Explicit lifecycle & cleanup** — Every allocated GPU resource, worker, listener, or shared context (`StyleRenderContext`) must support deterministic `reset()` / `dispose()`.

## Local Development

Requirements: **Node.js >= 20** and **npm**.

```bash
git clone https://github.com/zhang-dc/vertecs.git
cd vertecs
npm install

# Run strict TypeScript check
npm run typecheck

# Run unit tests
npm test

# Run both gates together
npm run check
```

## Pull Request Workflow

1. Fork the repository and create a descriptive branch from `main` (e.g. `feat/ecs-archetype-cache`, `fix/ink-hull-distance-fade`).
2. Keep commits focused and follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `refactor:`, `perf:`, `test:`, `chore:`).
3. Add or update unit tests in `test/` for any behavioral change or bug fix.
4. Update `docs/architecture.md` if you introduce or change a public architectural contract.
5. Verify `npm run check` passes with zero errors before opening your PR.

## Reporting Issues

- Use the [Bug Report](https://github.com/zhang-dc/vertecs/issues/new?template=bug_report.yml) template for reproducible defects.
- Use the [Feature Request](https://github.com/zhang-dc/vertecs/issues/new?template=feature_request.yml) template for new engine capabilities.
- For security vulnerabilities, see [SECURITY.md](./SECURITY.md).
