# Contributing

## General Guideline

### Reporting Issues

If you have found what you think is a bug, please [start a discussion](https://github.com/pmndrs/valtio/discussions/new?category=bug-report).

For any usage questions, please [start a discussion](https://github.com/pmndrs/valtio/discussions/new?category=q-a).

### Suggesting New Features

If you are here to suggest a feature, first [start a discussion](https://github.com/pmndrs/valtio/discussions/new?category=ideas) if it does not already exist. From there, we will discuss use-cases for the feature and then finally discuss how it could be implemented.

### Committing

We are applying [conventional commit spec](https://www.conventionalcommits.org/en/v1.0.0/) here. In short, that means a commit has to be one of the following types:

Your commit type must be one of the following:

- **feat**: A new feature.
- **fix**: A bug fix.
- **refactor**: A code change that neither fixes a bug nor adds a feature.
- **chore**: Changes to the build process, configuration, dependencies, CI/CD pipelines, or other auxiliary tools and libraries.
- **docs**: Documentation-only changes.
- **test**: Adding missing or correcting existing tests.

If you are unfamiliar with the usage of conventional commits,
the short version is to simply specify the type as a first word,
and follow it with a colon and a space, then start your message
from a lowercase letter, like this:

```
feat: add a 'foo' type support
```

You can also specify the scope of the commit in the parentheses after a type:

```
fix(react): change the 'bar' parameter type
```

### Development

If you would like to contribute by fixing an open issue or developing a new feature you can use this suggested workflow:

#### General

1. Fork this repository.
2. Create a new feature branch based off the `main` branch.
3. Follow the [Core](#Core) and/or the [Documentation](#Documentation) guide below and come back to this once done.
4. Run `pnpm run fix:format` to format the code.
5. Git stage your required changes and commit (review the commit guidelines below).
6. Start or continue the relevant discussion, share your fork branch, and wait for maintainer guidance. We don't accept direct PRs, but a maintainer may open a PR from your fork branch for review.

##### Core

1. Run `pnpm install` to install dependencies.
2. Create failing tests for your fix or new feature in the [`tests`](./tests/) folder.
3. Implement your changes, following the [coding rules](#coding-rules-and-conventions).
4. Run `pnpm run build` to build the library. _(Pro-tip: `pnpm run build-watch` runs the build in watch mode)_
5. Run the tests by running `pnpm run test` and ensure that they pass.
6. You can use `pnpm link` to sym-link this package and test it locally on your own project. Alternatively, you may use CodeSandbox CI's canary releases to test the changes in your own project. (requires a PR to be created first)
7. Follow step 4 and onwards from the [General](#General) guide above to bring it to the finish line.

### Pull Requests

We don't accept direct pull requests from contributors. Please use a discussion to report bugs, ask questions, or propose features, and share a branch from your fork when a maintainer asks for code.

If a maintainer opens a pull request from your fork branch, please try to keep it focused in scope and avoid including unrelated commits.

When a pull request is opened from your fork branch, we'll try to get back to you as soon as possible. We may suggest some changes or request improvements, therefore, please check ✅ ["Allow edits from maintainers"](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request-from-a-fork) on your PR.

## Valtio-specific Guideline

##### Documentation

1. Navigate to the [`website`](./website/) folder. (e.g., `cd website`).
2. Run `pnpm install` to install dependencies in the `website` folder.
3. Run `pnpm run dev` to start the dev server.
4. Navigate to [`http://localhost:3000`](http://localhost:3000) to view the documents.
5. Navigate to the [`docs`](./docs/) folder and make necessary changes to the documents.
6. Add your changes to the documents and see them live reloaded in the browser.
7. Follow step 4 and onwards from the [General](#General) guide above to bring it to the finish line.

## Coding rules and conventions

Keep changes focused and code direct. Prefer fewer concepts, respect module boundaries, and preserve observable behavior. Public APIs have explicit types and useful JSDoc. Implementation details rely on inference and have no narrating comments. Changed behavior gets focused tests.

Unstable APIs use `Unstable_` for TypeScript types and `unstable_` for other values and functions. The marker belongs to the name that an entry point exports. An import may drop it, as in `unstable_deepProxy as deepProxy`. Released names without the marker, such as `INTERNAL_Op`, stay as they are.

If you use a coding agent, tell it to read this file, for example in `AGENTS.md`, and to treat these rules as hard constraints, not style tips.

### Scope and design

- Keep changes focused. Don't combine a bug fix with an unrelated refactor. Prefer a readable diff over either the fewest changed lines or a broad cleanup.
- Don't expand the task to improve nearby code. Within code already being changed, fix misleading names and remove misleading or redundant comments. In tests, avoid unrelated cleanup.
- Preserve observable behavior, such as the order of notifications and error messages, unless changing it is the purpose of the change.
- Prefer a simpler supported contract when applications have a straightforward workaround. Document the limitation rather than adding coordination or recovery for it. A bug in supported behavior gets a fix, even if it has a workaround.
- Fix behavior in the layer that owns it. Don't add a public option, a generic abstraction or a compatibility layer for one exceptional case.
- Prefer fewer concepts. Each new name, file or type represents a distinction that the code needs.
- Validate input at the public API. Don't add guards for states that internal types or invariants exclude.
- Across entry points, `valtio/react` and `valtio/vanilla/utils` import only what `valtio/vanilla` exports, and `valtio/react/utils` also what `valtio/react` exports, as a separate library would.

### Duplication

- Don't duplicate an operation. When two places do the same thing for the same reason, one helper owns it. Code that only looks alike may repeat.
- A small definition, such as `isObject`, may repeat across modules, since an entry point can't import another's internals. Keep its copies identical.
- Don't add an abstraction only to remove repetition, and split a module only at a real boundary.

### Implementation

- Prefer direct control flow, early returns and the native platform APIs that every supported environment has.
- Use `const` unless a binding is reassigned. Local mutation of an array, map, set or result object is fine when it makes the algorithm clearer.
- Extract a helper when it owns an operation or an invariant, not merely to shorten its caller. Don't create a wrapper that only supplies fixed arguments to another function.
- Prefer plain functions and objects to classes.
- Use recursion when the problem is naturally recursive and the call depth is safe.
- Prefer `function` declarations for what an entry point exports, and `const` arrow functions for the rest.
- Positional parameters and tuples can be deliberate, since they minify better than object properties. Don't convert them to objects for style alone.

### Naming

These are defaults. A clear distinction, a native API convention, a name collision or client bundle size can justify an exception.

- Give one concept one name, and use it for variables, properties, types and files.
- Name functions with verbs: `get` for lightweight access, `find` for a search, and `create` for a new value, object or closure.
- Name operations and results, not steps of the control flow.
- Use full words in public APIs and outer scopes. Inner scopes may use short names.
- Avoid shadowing an outer binding.
- Import a binding under its exported name, unless it collides or the import drops an unstable marker.

### TypeScript

- Prefer inference for local implementation details, and explicit types for public contracts.
- Prefer `unknown` to `any`, and narrow values before using them.
- Prefer type aliases to interfaces.
- Keep casts narrow and close to where they are needed.
- Use `import type` for type-only imports.

### Comments and documentation

Before adding a comment, look for a better home, in this order: a name, a test, the docs, and the commit message.

- A comment explains code that exists: why a branch exists, which invariant the code next to it relies on, or which external behavior forces a workaround.
- Keep a comment to one line, rarely two. One that needs a paragraph belongs in one of the homes above.
- Write a comment for the code as it stands. A comparison with an earlier version, such as "no longer copies the array", belongs in the commit message, or in the docs or `@deprecated` if users need it.
- Don't explain code that isn't there. Why something was removed belongs in the commit message, and a test guards it.
- Tests may comment more freely than the rules above allow. A comment there can explain the scenario, why a fixture or input is set up the way it is, or what an assertion guards, in a few lines if that helps. Write it for the code as it stands.
- Don't restate a name or a type, and don't repeat a fact in several places.
- `TODO`, `FIXME` and `HACK` are fine for an unresolved issue.
- Public APIs, unstable ones included, have JSDoc for editor documentation: the behavior and, where a caller needs them, the parameters, the return value, the caveats and an example, in as few lines as that takes. It explains what a caller must know, not how the implementation works. The docs hold guides and edge cases.
- A symbol that no entry point exports gets comments, not JSDoc.

### Tests

- Reproduce a reported bug before calling it confirmed.
- A regression test fails when its fix is removed.
- Test observable behavior at the important boundaries, rather than a matrix that mirrors the implementation's branches.
- Don't change an existing assertion merely to make a new case fit.

Thank you for contributing! :heart:
