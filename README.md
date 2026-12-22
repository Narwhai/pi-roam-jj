# JJ

A session's [Jujutsu](https://docs.jj-vcs.dev) repository in a pane beside Chat: the commit graph, a commit's diff, and
the everyday operations on it.

## What it adds

- **The JJ pane** (a side entry of a session's view, `roman.jj.pane`): the repository the conversation works in, on the
  machine it works on. It needs `jj` there (written against 0.48).
- **`Repo { session }`** on the server: the graph, a commit's files and patches, and one operation at a time, for a
  person in the session with Use on the machine.

## For people

- **The graph** is `jj log`'s own: your `revsets.log`, jj's order and shape, at most 200 commits. Click a commit to see
  it; with none picked, the pane follows the working copy.
- **Describe**: edit the description and save it (Ctrl or Cmd with Enter). **New** starts a commit on the one shown,
  **Edit** makes it the working copy, **Squash** moves its changes into its parent or any mutable commit listed,
  **Abandon** drops it. **Bookmarks** creates, moves, renames and deletes them. jj's immutable commits stay so.
- **Undo** reverts the last operation, whoever made it, after showing which. It is off once files changed since then:
  undoing across them would leave two versions of the working copy. `jj op log` and `jj op restore` still can.
- The pane reads the repository as it opens, on Refresh, after each operation and as the agent's turns end. Reading it
  records the files on disk, as `jj log` and `jj status` do.

## Rules

- An operation names the commit you saw. If it was rewritten since: squash and abandon are refused, describe only when
  the description is another one, the rest act on its current version.
- jj runs without a shell, an editor or a pager, for at most 30 seconds. A refusal is in jj's words.
- A file's diff is cut at 512 KiB, a commit's list at 2000 files.

## Not here yet

Rebase by dragging, splitting and squashing by file or hunk, push and fetch, and jj in the Changes pane's reviews.

## Develop

`npm install --ignore-scripts`, then link the running Pi's packages:

```sh
mkdir -p node_modules/@earendil-works
for each in pi-roam elanor-react; do
	ln -sfn ~/.local/share/pi/install/current/node_modules/@earendil-works/$each node_modules/@earendil-works/$each
done
npm run format && npm run check && npm test
```

The tests make jj repositories in the temporary folder; the browser test also starts a Pi of its own there.
