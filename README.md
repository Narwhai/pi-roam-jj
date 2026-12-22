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
- **Move**: puts a commit, it and those on top of it, or its whole branch on top of another commit, or just after or
  before it. **Move…** asks which; so does dragging a commit onto another (its upper edge: after, its lower edge:
  before). Bookmarks stay where they are: **Bookmarks → Move here** then brings up the one right below.
- **Which repository**: the name at the top opens the repositories right inside the conversation's folder, every
  workspace of the one shown, and **Browse…** for any other folder. It changes what this pane shows, not where the
  agent works, and is kept per conversation in this browser. In a folder of repositories the pane lists them.
- **Fetch** gets what is new on the default remote (jj's `git.fetch`, else `origin`). **Pull** does that, then offers to
  put the working copy's branch on top of the remote's main line (jj's `trunk()`). A main line both sides had moved is
  one again after that.
- **Push…** says for each bookmark what would change on the remote and pushes those ticked. Only bookmarks that merely
  gain commits are ticked unasked; new ones are yours to tick, and so, with a warning, are rewrites and deletions.
- **Undo** reverts the last operation, whoever made it, after showing which. It is off once files changed since then:
  undoing across them would leave two versions of the working copy. `jj op log` and `jj op restore` still can.
- The pane reads the repository as it opens, on Refresh, after each operation and as the agent's turns end. Reading it
  records the files on disk, as `jj log` and `jj status` do.

## Rules

- An operation names the commit you saw. If it was rewritten since: squash and abandon are refused, describe only when
  the description is another one, the rest act on its current version.
- Before an operation rewrites the commit another workspace works on, that workspace's files are recorded, and
  afterwards they follow the new commit, as `jj workspace update-stale` does. The pane names a workspace that couldn't.
- A push is refused when a bookmark moved since you saw it here, and by git when it moved on the remote since the last
  fetch. Undo never offers a fetch or a push.
- Signing in to a remote is SSH's or git's credential helper's, as the Pi's server runs them: nothing asks here.
- jj runs without a shell, an editor or a pager, for at most 30 seconds (a fetch or a push: 3 minutes). A refusal is in jj's words.
- A file's diff is cut at 512 KiB, a commit's list at 2000 files.

## Not here yet

Splitting and squashing by file or hunk, and jj in the Changes pane's reviews.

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
