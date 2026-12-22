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

/**
 * What pushing a local bookmark to a remote would do there: create it (`add`), move it (`forward`: only new commits;
 * `backward` and `sideways`: `lost` commits leave it), delete it. `conflict` and `untracked` can't be pushed as they are.
 */
export const Unpushed = obj({
	name: str(),
	remote: str(),
	change: oneOf("add", "forward", "backward", "sideways", "delete", "conflict", "untracked"),
	/** Where it stands here; `null`: deleted, or in several places. */
	commit: union([CommitId, nul()]),
	added: int({ min: 0 }),
	lost: int({ min: 0 }),
});
export type Unpushed = Static<typeof Unpushed>;

/** The remote's main line (jj's `trunk()`): how many of its commits the working copy lacks, and how many it adds. */
export const Trunk = obj({ commit: CommitId, name: str(), missing: int({ min: 0 }), own: int({ min: 0 }) });
export type Trunk = Static<typeof Trunk>;

export const Graph = obj({
	root: str(),
	rows: arr(GraphRow),
	remotes: arr(str()),
	unpushed: arr(Unpushed),
	trunk: union([Trunk, nul()]),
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
	/**
	 * Moves the commit (`one`), it and what stands on it (`descendants`), or all of its branch that `to` doesn't have
	 * (`branch`): on top of `to`, or between `to` and its children (`after`) or its parents (`before`).
	 */
	obj({
		kind: lit("move"),
		target: Target,
		what: oneOf("one", "descendants", "branch"),
		place: oneOf("onto", "after", "before"),
		to: Target,
	}),
	obj({ kind: lit("bookmark-create"), target: Target, name: Bookmark }),
	obj({ kind: lit("bookmark-move"), target: Target, name: Bookmark, backwards: bool() }),
	obj({ kind: lit("bookmark-rename"), name: Bookmark, to: Bookmark }),
	obj({ kind: lit("bookmark-delete"), name: Bookmark }),
	/** Gets what is new on the default remote; local commits stay where they are. */
	obj({ kind: lit("fetch") }),
	/** Moves the working copy's branch onto the remote's main line, as the reader saw it (`onto`). */
	obj({ kind: lit("restack"), onto: CommitId }),
	/** Pushes bookmarks, each refused once it stands elsewhere than the reader saw (`commit`; `null`: deleted). */
	obj({
		kind: lit("push"),
		remote: str({ min: 1, max: 200 }),
		bookmarks: arr(obj({ name: Bookmark, commit: union([CommitId, nul()]) }), { min: 1, max: 200 }),
	}),
	obj({ kind: lit("undo"), operation: str({ pattern: "^[0-9a-f]{16,128}$" }) }),
]);
export type Operation = Static<typeof Operation>;

/**
 * `backwards`: nothing was done, the bookmark would leave commits behind; ask, then send `backwards: true`.
 * `behind`: other workspaces whose working copy was rewritten and whose files couldn't be brought along.
 * `said`: what jj and the remote answered to a fetch or a push.
 */
export const Outcome = obj({ kind: oneOf("done", "backwards"), behind: arr(str()), said: str() });
export type Outcome = Static<typeof Outcome>;

/** A repository's working copies: its main folder's name, and the folder of each workspace found. */
export const Repository = obj({ name: str(), places: arr(obj({ root: str(), label: str() })) });
export type Repository = Static<typeof Repository>;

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
		/** The repositories right inside the folder, and the workspaces of the ones holding it and `shown`. */
		repositories: method(obj({ ...At, shown: opt(str({ min: 1, max: 4096 })) }), arr(Repository)),
		files: method(obj({ ...At, commit: CommitId }), obj({ files: arr(ChangedFile), cut: bool() })),
		patch: method(
			obj({ ...At, commit: CommitId, path: RepoPath, previous: opt(RepoPath) }),
			obj({ text: str(), cut: bool() }),
		),
		run: method(obj({ ...At, operation: Operation }), Outcome),
	},
});
