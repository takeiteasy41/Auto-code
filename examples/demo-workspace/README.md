# Demo Workspace

This workspace is the dedicated Demo-MVP target for real-model runs.

The workspace now ships in a passing state by default. The canonical demo bug
is still available through a reset script so you can reproducibly ask AutoCode
to fix it again.

Use these commands from this directory:

```powershell
npm.cmd test
```

```powershell
npm.cmd run demo
```

```powershell
npm.cmd run seed-bug
```

```powershell
npm.cmd run seed-fix
```

Default current behavior:

- `npm.cmd test` passes.
- `npm.cmd run demo` prints the correct checkout summary.

Reproducible repair-demo behavior:

- Run `npm.cmd run seed-bug` to restore the old subtotal bug in `src/pricing.js`.
- After seeding the bug, `npm.cmd test` fails with an assertion on the checkout total.
- The seeded failure gives AutoCode a concrete, fixable task without exposing the main repository to an external model provider.

Project-rule additions:

- `AUTO_CODE.md` defines the workspace-specific demo rules and default verification expectation.
