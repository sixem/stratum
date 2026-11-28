# Repository guidance

Stratum is an open-source Windows application. Write code that contributors can understand, maintain and extend without prior context.

## Design and organization

- Prefer clear, reliable, idiomatic Windows solutions. Use native capabilities when they materially improve the app.
- Keep UI, state, domain logic and utilities separate, with explicit interfaces and data flow. Use descriptive names and avoid vague catch-all modules.
- Split large files into focused modules. Extract reusable logic and prefer composition over duplication.
- Keep changes consistent with existing patterns, testable by construction and easy to change. Avoid unnecessary dependencies, hidden state and side effects.
- Use explicit types and stable contracts at public boundaries. Make asynchronous behavior clear.

## Documentation and comments

- Never modify the root `README.md` unless the user explicitly asks.
- Keep documentation brief and close to the code it describes. Add standalone guides only when the user explicitly asks.
- Write short, current comments that orient unfamiliar readers and explain intent, including simple code when helpful. Add brief file-level comments and explain non-trivial flow.
- Use the appropriate comment syntax for the language and keep comments near the relevant code. Avoid jokes, sarcasm and clever wording.

## Performance and experience

- Prioritize responsive navigation, folder loading, selection and scrolling. Avoid unnecessary computation, allocations and retained resources; clean up subscriptions and listeners.
- Use incremental work and lazy loading where appropriate. Avoid noticeable delays without a strong reason.
- Keep long operations asynchronous and show progress or loading states when latency is visible.
- Handle errors at boundaries, surface failures clearly and recover gracefully. Use subtle transitions and avoid unnecessary animation.

## Refactoring and safety

- Improve touched code as part of the task: clarify names and structure, add missing comments, remove dead code or duplication, and split large files. Prefer small, localized refactors that preserve behavior unless a change is requested.
- Avoid legacy and deprecated features. If encountered, stop and alert the user rather than using them.
- Avoid hacks and shortcuts. If a sound solution is unclear, stop and discuss the options with the user.
- Ask the user when uncertainty or an unclear request could lead to an incorrect implementation. Request logs, test results or a small debugging script when useful.

## Command presets

When a message invokes one of these presets, follow its instructions.

### Commit Messages

For every uncommitted file, propose commit commands grouped by directory, combining similar directories under a common parent. Output a single `sh` code block with one command per line and no blank lines:

```sh
g add files/dirs && g commit -m "typeofcommit(subtype if any): details"
```

Use GitHub-compatible emojis sparingly where appropriate.

### Styling Cleanup

Review the SASS files for reusable patterns, clearer names, appropriate use of `:where()` and SASS features, and avoidable repaint costs. Report meaningful findings with severity and suggested improvements.

### Refactor Scan

Scan for code that would benefit from clearer structure, naming, comments, reusable helpers, performance or memory improvements. Report meaningful findings with severity and suggested improvements; leave code alone when it is already good enough.

## Tool rules

- Always use built-in file read/edit tools. Request needed files directly through file tools.
- If a command fails twice, stop and ask for guidance.
