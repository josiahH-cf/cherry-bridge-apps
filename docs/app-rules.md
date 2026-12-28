# Rules for every app

Names, addresses, file formats and workflows that all our apps share. Change one of
them here first, and then in every app that uses it.

**Names.** App IDs are `cherry-meter` and `cherry-bridge-apps`. Bundle IDs are
`ai.cherrybridge.meter` and `ai.cherrybridge.apps`. They never change after the
first public release. `testapp` (`ai.cherrybridge.testapp`) only tries installing,
updating and removing. It is never published.

**Addresses.** Apps ask `https://cherrybridge.ai/apps/`. The site sends each
request on to GitHub with a temporary redirect (302), so storage can move without
breaking installed apps. There is one exception: `/apps/apps.json` answers with the
list itself. The site's own page reads it too, and a browser can't read a file that
was forwarded to a GitHub release. An app follows it only to `github.com` and GitHub's own
download hosts. Installers are files of a GitHub release and come from the same
hosts.

| Address | Holds |
|---|---|
| `/apps/apps.json` | The app list |
| `/apps/prices.json` | The price list |
| `/apps/<app>/update.json` | The newest version of one app, in [Tauri's update format](https://v2.tauri.app/plugin/updater/) |

Each file has a signature beside it with `.sig` at the end, which our own code
checks. Tauri checks the installer's signature, which stands inside `update.json`.
One key signs all of them, and every app carries its public half. A file with a
wrong or missing signature is ignored, and the last good copy stays in use.

An update file also says in `app` which app it is for. One key signs for every app,
so an app ignores the file of another one. Its `notes` say what is new in one or two
plain sentences. An app looks for an update when it opens and when the person presses
"Check for updates". It installs nothing before the person presses "Update".

The files are stored in one fixed GitHub release named `lists`. A workflow in the
protected environment replaces them there. No extra commit is needed. There an
update file has the app's ID in its name, such as `cherry-meter-update.json`.

**Published and launched.** Published means that a direct link works. Launched
means that the app list, the website button and the Store show it. Publishing never
launches an app. That is a separate step, `lists.yml` with `launch`.

**Guides that Meter links**

- `/resources/is-your-ai-subscription-worth-it`
- `/resources/when-an-ai-project-costs-too-much`
- `/resources/smaller-model-for-small-jobs`

**App list.**

```json
{"format": 1, "updated": "2027-01-15", "apps": [{"id": "cherry-meter", "name": "Cherry Meter", "line": "See what your AI projects cost, and if they were worth it.", "version": "1.0.0", "released": "2027-01-15", "new": ["First version"], "page": "https://cherrybridge.ai/apps/cherry-meter", "store": "ms-windows-store://pdp/?productid=...", "files": {"windows-x64": {"url": "...", "size": 0, "sha256": "..."}, "macos": {"url": "...", "size": 0, "sha256": "..."}}, "previous": "https://..."}], "guides": [{"name": "...", "line": "...", "page": "..."}]}
```

An entry can also have `earlier`: the versions that were public before this one,
oldest first. `take-back` reads it.

**Price list.** US dollars for a million tokens. Each model has its prices with
the day they began, and usage takes the price of its own day.

```json
{"format": 1, "checked": "2027-01-15", "models": {"claude-opus-5-5": {"maker": "anthropic", "source": "https://platform.claude.com/docs/en/about-claude/pricing", "prices": [{"from": "2026-10-20", "input": 4.0, "output": 20.0, "cache_read": 0.2, "cache_write_5m": 5.0, "cache_write_1h": 8.0}]}}}
```

Usage from before a model's first known day takes that first price. A model without
`current` is one that its maker still recommends. `"current": false` says that the
maker sends people to a newer one, and then no app suggests it. A price can also
carry:

| Field | Holds |
|---|---|
| `cache_write_30m` | The price of writing to the cache where the maker has only one usual time. OpenAI's is 30 minutes |
| `long_context` | `over`, `input_times` and `output_times`: a question with more tokens than `over` costs that much more as a whole |
| `speeds` | A name such as `fast`, with all prices of that speed, and with its own `long_context` where it has one |
| `regions` | A name such as `us`, with the number that multiplies every price there |

A field that is missing has no price, and an app says so instead of guessing. Every
name of a model stands in the list on its own, also the long one with a date. An app
ignores fields it doesn't know and keeps working. A higher `format` asks the person
to update. Cherry Meter carries the first list, `apps/meter/prices.json`.

**Versions.** `X.Y.Z` for each app. Tags are `<app>-vX.Y.Z`. A published file is
never replaced. A fix gets a new number.

**What Cherry Meter reads.** It opens the `*.jsonl` files of Claude Code and Codex
only after "Read these", and never changes, moves or deletes one. Its database holds
the tool, the time, the model, the counts, the folder of the project and a one-way
code of each answer. No text of a conversation, no address of a repository and no key
goes in. In a Linux system inside Windows it runs a small helper that hands back only
counts and leaves nothing behind. `cherry-meter-helper --check-format` shows whether
the tools changed their files. It prints counts and unknown field names, nothing else.

**Data and removal.** Each app keeps its data in the system's normal place for
that person. A newer version reads all older data and keeps one copy before it
changes the format. "Remove this app" in the settings asks "keep or delete", and
so does the Windows uninstaller. The Mac's Trash keeps the data. Windows itself
[deletes a Store copy's data](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)
with the app. The settings say which of these applies.

"Delete" removes the app, its data, its caches, its shortcuts and the installers of
earlier updates. The installer that the person downloaded stays, and so do the
system's own records. Windows keeps one copy of the uninstaller in the folder for
temporary files until it cleans that folder.

**The app's window.** It opens whole, above the taskbar, also on a small screen.
Its settings have `center` and `preventOverflow` for that. Windows would otherwise
put the lower edge behind the taskbar, where nobody sees a message.

**Words on screen.** Plain English, short sentences, no jargon. Estimates always
say "estimate".

**Everybody can use it.** Every screen works by keyboard alone, with text at twice the
size, in light and in dark. `shared/ui/look.css` has the colors for both.

**Public repository.** No internal names, run numbers or descriptions of how we
work in code, commits, tests or release notes. Test data is made up.

## The workflows

They live in `.github/workflows/`. A release goes wrong when one of these points
is missing, so keep all of them.

| Workflow | Started by | Does |
|---|---|---|
| `check.yml` | a push to a branch `try/<code>` | Builds, installs and tries every app of the commit on each system |
| `release.yml` | `workflow_dispatch` on `main` with `app` and `version` | Builds and signs that version, tries it, and makes the GitHub pre-release `<app>-v<version>` |
| `lists.yml` | `workflow_dispatch` on `main` with `app` and `action` (`launch` or `take-back`) | Changes that app's entry in `apps.json` and its update file in the fixed release `lists`. One run at a time |

**Machines.** Use GitHub's standard ones, such as `windows-latest`, `macos-26` and
`macos-26-intel`. None with `large` in its name, because those cost money. A
workflow has to end within three hours, and `lists.yml` within 20 minutes.

**The result.** `check.yml` and `release.yml` leave one artifact named `result`,
also when a step fails. It holds PNG pictures and `result.json`:

```json
{"commit": "...", "systems": [{"name": "Windows Server 2025", "passed": true, "steps": [{"name": "install", "passed": true, "picture": "install.png"}]}], "files": [{"name": "...", "size": 0, "sha256": "..."}]}
```

- `commit` is the full SHA of the commit that was built.
- `name` is the real system, and it starts with "Windows" or "macOS". A Linux
  machine never counts as one of them.
- A missing system, step, picture or file counts as not tried. That includes a step
  that names a picture which isn't there. Each system needs at least one picture.
- Both systems have to pass, or nothing lands on `main`.
- With several apps there is still one entry for each system. Each step then has the
  name of its app behind it, such as `install (Cherry Meter)`.
- A step can also have `says`, one sentence about what happened. `not_tried` lists
  everything that nobody tried, with the computers that only a person can try.
- The page of the run shows the same, with links to the pictures and the installers.

**`release.yml`**

- It has a step `install` on each system.
- The tag `<app>-v<version>` is on the commit of `main` that was built.
- The release is a pre-release, never a draft or the latest release.
- `files` names every file of the pre-release and no other, with one installer for
  Windows (`.exe`, `.msi`, `.msix`) and one for the Mac (`.dmg`, `.pkg`).
- The pre-release also holds the signed `<app>-update.json` of that version. A launch
  copies it, so it needs no second signature.
- Nothing unsigned is published. Without the certificates and the key it stops.
- It never changes the app list or an update file.
- A version that is already published is refused.

**`lists.yml`**

- `launch` puts the newest published version of that app in the list. `take-back`
  brings back the version that was public before it, or hides the app when there was
  none. The files stay.
- It works also after other apps have changed since, and leaves their entries and
  update files as they are.
- `apps.json` holds `apps`, a list whose entries have an `id` and a `version`.
- An update file has the app's `id` in its name and ends with `update.json`.

**`signing-test.yml`** signs one throwaway file with each certificate and key and
reads the signature again. Start it by hand after the setup below. It publishes
nothing.

**The environment `release`.** Only `main` may use it. It holds these names:

| Kind | Name | Holds |
|---|---|---|
| Secret | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | The connection to Microsoft signing. It needs no password |
| Variable | `SIGNING_ENDPOINT`, `SIGNING_ACCOUNT`, `SIGNING_PROFILE` | Which Microsoft certificate signs |
| Secret | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | The Mac certificate as base64 of a `.p12` file, and its password |
| Variable | `APPLE_SIGNING_IDENTITY` | The certificate's name, `Developer ID Application: ...` |
| Secret | `APPLE_API_PRIVATE_KEY` | The text of the `.p8` key for Apple's check |
| Variable | `APPLE_API_KEY`, `APPLE_API_ISSUER` | The ID of that key and of its issuer |
| Secret | `UPDATE_KEY`, `UPDATE_KEY_PASSWORD` | The private half of the key for updates and lists |

The public half of the update key goes into the project as `shared/update-key.pub`.
Both halves come from `npx tauri signer generate`.

**What gets read before it is public.** All text in a commit, a release and its notes
is scanned for secrets and private names. Pictures in the repository are PNG only,
because others can't be read. Installers skip the text scan.
