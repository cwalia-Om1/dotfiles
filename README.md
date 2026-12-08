# dotfiles

cwalia's devenv dotfiles. Cloned to `~/dotfiles` and run via `./setup` during devenv instance provisioning; re-run `./setup` by hand any time, or `devenv rebuild` for a clean apply.

## What `setup` does

- Symlinks `zsh/` (zsh + antidote + powerlevel10k), `tmux/.tmux.conf`, `docker/config.json` (ECR credential helper) and `herdr/config.toml`.
- Writes a real `~/.gitconfig` that includes `git/gitconfig_template` (identity + shared settings).
- herdr: zsh completions, the herdr Claude skill, the `om1incubator/herdr-presets` plugin (`ha`, `prefix+a` picker) with presets from `herdr/agents.json`.
- Links `bin/sync-repos` into `~/.local/bin`. On the devenv, every new shell runs it in the background (at most every 4 h): it clones the repos in `repos.txt` into `~/code` (circus blob-less) and fast-forwards their `main`. It never resets, stashes or checks out; skipped repos show up as a one-line notice in your next shell. Run `sync-repos` to sync now.
- Best-effort installs of missing tools (uv, AWS CLI, SSM plugin, ECR helper); a no-op on a provisioned devenv.

Based on [pritam992/dotfiles](https://github.com/pritam992/dotfiles) and [jreslock/dotfiles](https://github.com/jreslock/dotfiles).

## Herdr.app panels, `jt`, `ghp` and `devstat`

- `bin/jt`: my Jira tickets and sub-tasks through `acli` (devenv). State in `~/tickets/`; `~/tickets/tickets.md` is the readable summary for agents. `setup` links it to `~/.local/bin/jt`.
- `bin/ghp`: my GitHub PRs through `gh` (devenv): open PRs with CI, review and conflict state, PRs waiting on my review (named, then team), and PRs merged in the last 7 days. Cache in `~/.cache/ghp/`. `setup` links it to `~/.local/bin/ghp`.
- `bin/devstat`: the devenv's CPU, load, memory and disks as text or `--json`; `--detail` adds processes grouped by name and Docker use per compose project. The meter in the lower-left corner of Herdr.app's sidebar polls it every 15 s; clicking it opens the Devenv panel with the detail. `setup` links it to `~/.local/bin/devstat`.
- `bin/dotfiles-sync`: pulls this repo when origin changes (and on the Mac re-runs `herdr-app/install`). `dotfiles-sync enable` runs it every 5 minutes in the background: launchd on the Mac, a systemd user timer on the devenv.
- `herdr-app/`: Herdr.app (Mac) mods `notepad`, `jira`, `github`, `devenv`, `devenv-meter`, `tabs-notepad` and layout `main-notepad`. Install or update with `git pull && herdr-app/install` (copies, because Herdr doesn't follow symlinks).
