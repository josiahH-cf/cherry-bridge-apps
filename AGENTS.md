# AGENTS.md

This repository holds the apps that people install from Cherry Bridge, and the
parts those apps share. Read [docs/app-rules.md](docs/app-rules.md) before you
change anything. Its names, addresses and file formats count for every app.

## Where things go

| Place | Holds |
|---|---|
| `apps/<app>/` | One app each |
| `shared/` | What every app uses: the look, updates, signature checks, data and removal |
| `.github/workflows/` | `check.yml`, `release.yml` and `lists.yml` |
| `docs/specs/` | What gets built next |

The repository is new, so a place appears with the first change that needs it.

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
