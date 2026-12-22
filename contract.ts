// What the pane asks the server for: the repository's graph, a commit's files and patches, and one operation at a time.

import {
	arr,
	bool,
	EpochMs,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { jjPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

const CommitId = str({ pattern: "^[0-9a-f]{40,128}$" });
const ChangeId = str({ pattern: "^[k-z]{32,128}$" });
const RepoPath = str({ min: 1, max: 4096 });
const Message = str({ max: 100_000 });

export const Commit = obj({
	commit: CommitId,
	change: ChangeId,
	/** The shortest unique prefix of the change id, and the rest up to eight letters. */
	prefix: str(),
	rest: str(),
	parents: arr(CommitId),
	description: str(),
	author: str(),
	at: EpochMs,
	immutable: bool(),
	conflict: bool(),
	divergent: bool(),
	empty: bool(),
	/** This workspace's working copy (`@`). */
	current: bool(),
	/** The workspaces whose working copy this is, when the repository has several. */
	workspaces: arr(str()),
	bookmarks: arr(obj({ name: str(), conflict: bool(), synced: bool() })),
	remotes: arr(obj({ name: str(), remote: str() })),
});
export type Commit = Static<typeof Commit>;

/** The graph as jj draws it: a commit's node line and the line under it, or a line of edges alone. */
export const GraphRow = union([
	obj({ kind: lit("commit"), graph: str(), below: str(), commit: Commit }),
	obj({ kind: lit("edges"), graph: str(), text: str() }),
]);
export type GraphRow = Static<typeof GraphRow>;

/** What Undo would revert now, or why it can't: files changed since, or an operation it doesn't revert (a push). */
export const Undo = union([
	obj({ kind: lit("ready"), operation: str(), description: str(), workspace: str() }),
	obj({ kind: lit("blocked"), reason: oneOf("files", "operation", "nothing") }),
]);
export type Undo = Static<typeof Undo>;

export const Graph = obj({
	root: str(),
	rows: arr(GraphRow),
	/** Every local bookmark, in the graph or not. */
	bookmarks: arr(str()),
	undo: Undo,
	cut: bool(),
});
export type Graph = Static<typeof Graph>;

export const ChangedFile = obj({
	path: RepoPath,
	previous: opt(RepoPath),
	status: oneOf("A", "M", "D", "R", "C"),
	added: int({ min: 0 }),
	removed: int({ min: 0 }),
});
export type ChangedFile = Static<typeof ChangedFile>;

/** A commit as the reader saw it: an operation is refused when it would act on something else by now. */
export const Target = obj({ change: ChangeId, commit: CommitId });
export type Target = Static<typeof Target>;

const Bookmark = str({ min: 1, max: 200 });

export const Operation = union([
	obj({ kind: lit("describe"), target: Target, was: Message, message: Message }),
	obj({ kind: lit("new"), target: Target }),
	obj({ kind: lit("edit"), target: Target }),
	obj({ kind: lit("abandon"), target: Target }),
	obj({ kind: lit("squash"), target: Target, into: Target, message: Message }),
	obj({ kind: lit("bookmark-create"), target: Target, name: Bookmark }),
	obj({ kind: lit("bookmark-move"), target: Target, name: Bookmark, backwards: bool() }),
	obj({ kind: lit("bookmark-rename"), name: Bookmark, to: Bookmark }),
	obj({ kind: lit("bookmark-delete"), name: Bookmark }),
	obj({ kind: lit("undo"), operation: str({ pattern: "^[0-9a-f]{16,128}$" }) }),
]);
export type Operation = Static<typeof Operation>;

/** `backwards`: nothing was done, the bookmark would leave commits behind; ask, then send `backwards: true`. */
export const Outcome = obj({ kind: oneOf("done", "backwards") });
export type Outcome = Static<typeof Outcome>;

const At = { at: LocationInput };

export const Repo = jjPlugin.remote("repo", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		/** The graph of the repository holding the folder; `null` outside any. Records the files on disk, as `jj log` does. */
		graph: method(obj(At), union([Graph, nul()])),
		files: method(obj({ ...At, commit: CommitId }), obj({ files: arr(ChangedFile), cut: bool() })),
		patch: method(
			obj({ ...At, commit: CommitId, path: RepoPath, previous: opt(RepoPath) }),
			obj({ text: str(), cut: bool() }),
		),
		run: method(obj({ ...At, operation: Operation }), Outcome),
	},
});
