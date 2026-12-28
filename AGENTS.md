# AGENTS.md

This repository holds the apps that people install from Cherry Bridge, and the
parts those apps share. Read [docs/app-rules.md](docs/app-rules.md) before you
change anything. Its names, addresses and file formats count for every app.

## Where things go

| Place | Holds |
|---|---|
| `apps/<app>/` | One app each. `check.mjs` in it says what the install check does with this app |
| `apps/meter/` | Cherry Meter. `reader/` finds and counts what the tools write down, `core/` keeps it and decides, `ui/` is the window, `check/` has the made-up history and the tests |
| `shared/core/` | What every app decides without a window: updates, signatures, saved data, removal. Rust, tested on any computer |
| `shared/desktop/` | The commands that every app's window can use. Rust with Tauri |
| `shared/ui/` | The look, the update question and the settings. TypeScript |
| `shared/windows/` | The uninstaller's question and the Store package |
| `shared/build/`, `shared/release/` | Scripts that build, sign, publish and launch |
| `shared/check/` | The install check that uses the apps like a person, and its page |
| `.github/workflows/` | `check.yml`, `release.yml`, `lists.yml` and `signing-test.yml` |
| `docs/specs/` | What gets built next |

`apps/testapp` is the smallest complete app. A new one starts as a copy of it: its
`app.json` has the ID, the names and what is new in each version, and its
`tauri.conf.json` has the version. Commands take the ID, also when the folder has a
shorter name: `cherry-meter` is in `apps/meter`.

## Build and test

You need Node 24 and Rust.

```bash
npm ci
npm run check
```

`npm run check` runs everything that needs neither Windows nor a Mac. It has to
pass on a plain Linux computer without extra system packages and without an
administrator password. So keep the logic apart from the code that opens a
window. `check.yml` builds, installs and tries the apps on real Windows and Mac
machines.

You can build an app on your own Windows computer or Mac:

```bash
node shared/build/build.mjs --app testapp --for check --out out/testapp
```

The installers are then in `out/testapp/files`. Cherry Meter for Windows also carries a
small helper for Linux, so it needs `rustup target add x86_64-unknown-linux-musl` once.

Leave `shared/check/try.mjs` to the test machines. It changes security settings, trusts
a test certificate, adds a user and deletes the app's data.

Cherry Meter's tests open its real screens on its real logic, without the window
around them. They use the made-up history in `apps/meter/check/made-up.mjs`. One test
needs a Chrome or Chromium and is skipped without one. Two more things take longer
and aren't in `npm run check`:

```bash
node apps/meter/check/speed.mjs      # the helper alone reads 5 GB
NEEDS_BROWSER=1 node --test apps/meter/check/access.test.mjs
```

A step of the install check is in `shared/check/steps.mjs`, in `windows.mjs` or
`mac.mjs` when only one system has it, or in the app's own `check.mjs`. Each step leaves a picture that really shows
something. The check itself is tested on a made-up machine that can be told to do one
thing wrong, so give a new step a wrong example there too.

## Keep these true

- A person installs, updates and removes an app without a terminal or an account.
- An app's data stays on the person's computer, unless the app says otherwise first.
- A system that nobody tried is called "not tried". It never counts as working.
- No keys, certificates or passwords in this repository, in logs or in results.
- Test data is made up. Never use a real person's files.
- Pictures are PNG. The build makes other icon formats from them.
- Commit messages, release notes and code hold no internal names, run numbers or
  descriptions of how we work.

## Going live

A change lands on `main` only after `check.yml` passed on Windows and on a Mac for
exactly that commit. A published file is never replaced. A fix gets a new number.
