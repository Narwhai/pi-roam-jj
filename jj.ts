// jj on a machine: the program itself, never a shell, with nothing that waits on a person (no editor, no pager).
// Reading the graph lets jj record the files on disk, as `jj log` does; a commit's files and patches are read by exact
// commit id and record nothing. An operation first resolves the commit the reader saw, and names it by its change id:
// a file saved meanwhile rewrites the commit, and naming the old one would leave two versions of it.

import { type Context, type EpochMs, invalid, withCancel } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type {
	ChangedFile,
	Commit,
	Graph,
	GraphRow,
	Operation,
	Outcome,
	Target,
	Trunk,
	Undo,
	Unpushed,
} from "./contract.ts";
import { messages } from "./messages.ts";

/** What jj runs through: a machine's environment, or a test's own. */
export type Runs = Pick<ExecutionEnv, "exec">;

const TIMEOUT_MS = 30_000;
/** For a fetch or a push: a slow network, or a key that waits for a touch. */
const NETWORK_MS = 180_000;
const COMMITS_MAX = 200;
const FILES_MAX = 2000;
const PATCH_MAX = 512 * 1024;
const OUTPUT_MAX = 8 * 1024 * 1024;

const NODE = 'if(!self, "~", if(current_working_copy, "@", if(immutable, "◆", if(conflict, "×", "○"))))';

const GLOBAL = [
	"--color=never",
	"--no-pager",
	"--config=ui.log-word-wrap=false",
	'--config=ui.graph.style="curved"',
	'--config=ui.editor="false"',
	'--config=ui.diff-editor="false"',
	`--config=templates.log_node='${NODE}'`,
];

/** Reads the state jj recorded last, without looking at the files on disk. */
const RECORDED = "--ignore-working-copy";

type Output = { readonly exitCode: number; readonly stdout: string; readonly stderr: string; readonly cut: boolean };

type Bounds = { readonly limit?: number; readonly timeout?: number };

async function capture(
	env: Runs,
	cwd: string,
	args: readonly string[],
	context: Context,
	{ limit = OUTPUT_MAX, timeout = TIMEOUT_MS }: Bounds = {},
): Promise<Output> {
	const run = withCancel(context);
	let stdout = "";
	let stderr = "";
	let cut = false;
	const result = await env.exec(
		["jj", ...GLOBAL, ...args],
		{
			cwd,
			timeout,
			// Git asks for no name and password here: nobody would see it.
			env: { GIT_TERMINAL_PROMPT: "0" },
			onOutput: (text, _context, info) => {
				if (info.stream === "stderr") {
					if (stderr.length < 4096) stderr += text;
					return;
				}
				if (cut) return;
				stdout += text;
				if (stdout.length > limit) {
					stdout = stdout.slice(0, limit);
					cut = true;
					run.cancel(new Error("jj: output bound reached"));
				}
			},
		},
		run.context,
	);
	if (cut) return { exitCode: 0, stdout, stderr: "", cut };
	if (result.ok) return { exitCode: result.value.exitCode, stdout, stderr, cut };
	context.abortSignal?.throwIfAborted();
	const { code, message } = result.error;
	throw invalid("args", `jj: ${message}`, {
		message:
			code === "timeout"
				? messages.message("tooLong")
				: code === "spawn_error"
					? messages.message("notInstalled")
					: messages.message("failed", message),
	});
}

async function must(
	env: Runs,
	cwd: string,
	args: readonly string[],
	context: Context,
	bounds?: Bounds,
): Promise<Output> {
	const out = await capture(env, cwd, args, context, bounds);
	if (out.exitCode !== 0) throw refused(out.stderr);
	return out;
}

/** The refusal in jj's own words. */
function refused(stderr: string) {
	const words = stderr
		.trim()
		.replace(/^Error: /, "")
		.slice(0, 1500);
	return invalid("args", `jj: ${words}`, { message: messages.message("failed", words) });
}

/** The root of the repository holding `folder`; none outside any. */
export async function rootOf(env: Runs, folder: string, context: Context): Promise<string | undefined> {
	const out = await capture(env, folder, ["root", RECORDED], context);
	if (out.exitCode === 0) return out.stdout.replace(/\r?\n$/, "");
	if (out.stderr.includes("There is no jj repo")) return undefined;
	throw refused(out.stderr);
}

/** The template of a JSON list: `items`, a template list. */
const list = (items: string) => `"[" ++ ${items}.join(",") ++ "]"`;
const row = (...values: readonly string[]) => `"[" ++ ${values.join(' ++ "," ++ ')} ++ "]"`;

/** A commit's line starts with \x01, the line jj draws under it with \x02: what stands before is the graph. */
const COMMIT = `"\\x01" ++ ${row(
	"json(self)",
	"json(change_id.shortest(8).prefix())",
	"json(change_id.shortest(8).rest())",
	"json(immutable)",
	"json(conflict)",
	"json(divergent)",
	"json(empty)",
	"json(current_working_copy)",
	list("working_copies.map(|w| json(w.name()))"),
	list(`local_bookmarks.map(|b| ${row("json(b.name())", "json(b.conflict())", "json(b.synced())")})`),
	list(`remote_bookmarks.map(|b| ${row("json(b.name())", "json(b.remote())")})`),
)} ++ "\\n\\x02\\n"`;

type CommitLine = [
	{
		commit_id: string;
		change_id: string;
		parents: string[];
		description: string;
		author: { name: string; email: string; timestamp: string };
	},
	string,
	string,
	boolean,
	boolean,
	boolean,
	boolean,
	boolean,
	string[],
	[string, boolean, boolean][],
	[string, string][],
];

function commitOf(text: string): Commit {
	const [self, prefix, rest, immutable, conflict, divergent, empty, current, workspaces, local, remote] = JSON.parse(
		text,
	) as CommitLine;
	const bookmarks = local.map(([name, conflict, synced]) => ({ name, conflict, synced }));
	return {
		commit: self.commit_id,
		change: self.change_id,
		prefix,
		rest,
		parents: self.parents,
		description: self.description,
		author: self.author.name || self.author.email,
		at: Math.max(0, Date.parse(self.author.timestamp) || 0) as EpochMs,
		immutable,
		conflict,
		divergent,
		empty,
		current,
		workspaces,
		bookmarks,
		// The colocated git repository's own refs, and a remote's bookmark standing where the local one does, say nothing.
		remotes: remote
			.map(([name, remote]) => ({ name, remote }))
			.filter((each) => each.remote !== "git" && !bookmarks.some((own) => own.name === each.name && own.synced)),
	};
}

/** Reads `jj log` drawn with `COMMIT` into rows. */
export function graphRows(text: string): GraphRow[] {
	const rows: GraphRow[] = [];
	let node: { graph: string; commit: Commit } | undefined;
	for (const line of text.split("\n")) {
		const starts = line.indexOf("\x01");
		if (starts >= 0) {
			node = { graph: line.slice(0, starts).trimEnd(), commit: commitOf(line.slice(starts + 1)) };
			continue;
		}
		const under = line.indexOf("\x02");
		if (under >= 0 && node !== undefined) {
			rows.push({ kind: "commit", ...node, below: line.slice(0, under).trimEnd() });
			node = undefined;
			continue;
		}
		if (line.trim() === "") continue;
		const graph = /^[^\p{L}\p{N}(]*/u.exec(line)?.[0] ?? "";
		rows.push({ kind: "edges", graph: graph.trimEnd(), text: line.slice(graph.length) });
	}
	return rows;
}

type OperationLine = {
	readonly id: string;
	readonly parents: readonly string[];
	readonly description: string;
	readonly is_snapshot: boolean;
	readonly workspace_name?: string;
};

/** Operations that reach past the repository's own history, or start it: Undo leaves them to the command line. */
const KEPT =
	/^(push|fetch|import|export|initialize|clone|add workspace|create(?! bookmark)|reconcile|forget workspace)\b/;

/**
 * The operation Undo reverts, `operations` newest first: the last one not reverted yet. Reverting one from before the
 * files on disk were recorded would leave two versions of the working copy, so a record since then blocks it.
 */
export function undoOf(operations: readonly OperationLine[]): Undo {
	const reverted = new Set<string>();
	for (const each of operations) {
		// jj's own bookkeeping, as another workspace of a git repository is updated.
		if (reverted.has(each.id) || each.description === "reset git head") continue;
		const undone = /^revert operation ([0-9a-f]+)$/.exec(each.description)?.[1];
		if (undone !== undefined) {
			reverted.add(undone);
			continue;
		}
		if (each.is_snapshot) return { kind: "blocked", reason: "files" };
		if (each.parents.length !== 1 || KEPT.test(each.description)) return { kind: "blocked", reason: "operation" };
		return {
			kind: "ready",
			operation: each.id,
			description: each.description.replace(/\b([0-9a-f]{8})[0-9a-f]{12,}\b/g, "$1"),
			workspace: each.workspace_name === undefined || each.workspace_name === "default" ? "" : each.workspace_name,
		};
	}
	return { kind: "blocked", reason: "nothing" };
}

async function undoNow(env: Runs, root: string, context: Context): Promise<Undo> {
	const out = await must(
		env,
		root,
		["op", "log", "--no-graph", "--limit=60", RECORDED, "-T", 'json(self) ++ "\\n"'],
		context,
	);
	return undoOf(jsonLines(out.stdout) as OperationLine[]);
}

const jsonLines = (text: string): unknown[] =>
	text
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => JSON.parse(line));

/** A bookmark's line: here (`remote` null) or as last seen on a remote. */
type BookmarkLine = {
	readonly name: string;
	readonly remote: string | null;
	readonly present: boolean;
	readonly conflict: boolean;
	readonly tracked: boolean;
	readonly synced: boolean;
	readonly commit: string | null;
	/** Of a tracked remote's: how many commits it has that the local one lacks, and the other way. */
	readonly ahead: number;
	readonly behind: number;
};

async function readBookmarks(env: Runs, root: string, context: Context): Promise<BookmarkLine[]> {
	const count = (way: string) => `if(self.tracked(), json(self.tracking_${way}_count().lower()), "0")`;
	const template = `${row(
		"json(self.name())",
		"json(self.remote())",
		"json(self.present())",
		"json(self.conflict())",
		"json(self.tracked())",
		"json(self.synced())",
		'if(self.present() && !self.conflict(), json(self.normal_target().commit_id()), "null")',
		count("ahead"),
		count("behind"),
	)} ++ "\\n"`;
	const out = await must(env, root, ["bookmark", "list", "--all-remotes", RECORDED, "-T", template], context);
	type Line = [string, string | null, boolean, boolean, boolean, boolean, string | null, number, number];
	return (jsonLines(out.stdout) as Line[])
		.map(([name, remote, present, conflict, tracked, synced, commit, ahead, behind]) => {
			return { name, remote, present, conflict, tracked, synced, commit, ahead, behind };
		})
		.filter((each) => each.remote !== "git");
}

/** What a push of each local bookmark would change on each of `remotes`, those standing alike left out. */
export function unpushedOf(lines: readonly BookmarkLine[], remotes: readonly string[]): Unpushed[] {
	const names = [...new Set(lines.map((each) => each.name))];
	return remotes.flatMap((remote) =>
		names.flatMap((name): Unpushed[] => {
			const here = lines.find((each) => each.name === name && each.remote === null && each.present);
			const there = lines.find((each) => each.name === name && each.remote === remote && each.present);
			const base = { name, remote, commit: here?.commit ?? null, added: 0, lost: 0 };
			if (here === undefined) return there?.tracked ? [{ ...base, change: "delete" }] : [];
			if (here.conflict) return [{ ...base, change: "conflict" }];
			if (there === undefined) return [{ ...base, change: "add" }];
			if (there.commit === here.commit) return [];
			if (!there.tracked) return [{ ...base, change: "untracked" }];
			const change = there.ahead === 0 ? "forward" : there.behind === 0 ? "backward" : "sideways";
			return [{ ...base, change, added: there.behind, lost: there.ahead }];
		}),
	);
}

async function readTrunk(env: Runs, root: string, context: Context): Promise<Trunk | null> {
	const read = (revset: string, template: string) =>
		must(env, root, ["log", "--no-graph", RECORDED, "--limit=1000", "-r", revset, "-T", template], context);
	const named = list(`remote_bookmarks.map(|b| ${row("json(b.name())", "json(b.remote())")})`);
	const [trunk, missing, own] = await Promise.all([
		read("trunk()", `${row("json(root)", "json(commit_id)", named)} ++ "\\n"`),
		read("@..trunk()", '"x"'),
		read("trunk()..@", '"x"'),
	]);
	const [found] = jsonLines(trunk.stdout) as [boolean, string, [string, string][]][];
	// Without a remote's main line jj answers the root commit.
	if (found === undefined || found[0]) return null;
	const [name, remote] = found[2].find(([, remote]) => remote !== "git") ?? ["trunk()", ""];
	return {
		commit: found[1],
		name: remote === "" ? name : `${name}@${remote}`,
		missing: missing.stdout.length,
		own: own.stdout.length,
	};
}

async function readRemotes(env: Runs, root: string, context: Context): Promise<string[]> {
	const out = await must(env, root, ["git", "remote", "list", RECORDED], context);
	return out.stdout.split("\n").flatMap((line) => (line === "" ? [] : [line.split(" ")[0]!]));
}

export async function readGraph(env: Runs, root: string, context: Context): Promise<Graph> {
	// First and alone: it records the files on disk, which the others then see.
	const log = await must(env, root, ["log", `--limit=${COMMITS_MAX}`, "-T", COMMIT], context);
	const [undo, bookmarks, remotes, trunk] = await Promise.all([
		undoNow(env, root, context),
		readBookmarks(env, root, context),
		readRemotes(env, root, context),
		readTrunk(env, root, context),
	]);
	const rows = graphRows(log.stdout);
	return {
		root,
		rows,
		remotes,
		unpushed: unpushedOf(bookmarks, remotes),
		trunk,
		bookmarks: bookmarks.filter((each) => each.remote === null && each.present).map((each) => each.name),
		undo,
		cut: rows.filter((each) => each.kind === "commit").length >= COMMITS_MAX,
	};
}

export async function readFiles(
	env: Runs,
	root: string,
	commit: string,
	context: Context,
): Promise<{ files: ChangedFile[]; cut: boolean }> {
	const template = `${list(
		`self.diff().files().map(|f| ${row("json(f.path())", "json(f.source().path())", "json(f.status_char())")})`,
	)} ++ "\\n" ++ ${list(
		`self.diff().stat().files().map(|f| ${row("json(f.path())", "f.lines_added()", "f.lines_removed()")})`,
	)}`;
	const out = await must(env, root, ["log", "--no-graph", RECORDED, "-r", commit, "-T", template], context);
	const [files = "[]", stats = "[]"] = out.stdout.split("\n");
	const lines = new Map(
		(JSON.parse(stats) as [string, number, number][]).map(([path, added, removed]) => [path, { added, removed }]),
	);
	const all = (JSON.parse(files) as [string, string, ChangedFile["status"]][]).map(
		([path, previous, status]): ChangedFile => ({
			path,
			...(previous !== path && (status === "R" || status === "C") ? { previous } : {}),
			status,
			...(lines.get(path) ?? { added: 0, removed: 0 }),
		}),
	);
	return { files: all.slice(0, FILES_MAX), cut: all.length > FILES_MAX };
}

/** One file, whatever its name holds: a fileset naming it from the root. */
function fileset(path: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: jj's strings escape these otherwise than JSON's.
	const escaped = path.replace(/[\\"]/g, "\\$&").replace(/[\x00-\x1f]/g, (each) => {
		return `\\x${each.charCodeAt(0).toString(16).padStart(2, "0")}`;
	});
	return `root-file:"${escaped}"`;
}

export async function readPatch(
	env: Runs,
	root: string,
	commit: string,
	file: { readonly path: string; readonly previous?: string | undefined },
	context: Context,
): Promise<{ text: string; cut: boolean }> {
	const paths = [file.path, ...(file.previous === undefined ? [] : [file.previous])].map(fileset);
	const out = await must(env, root, ["diff", "--git", RECORDED, "-r", commit, "--", ...paths], context, {
		limit: PATCH_MAX,
	});
	return out.cut
		? { text: out.stdout.slice(0, out.stdout.lastIndexOf("\n") + 1), cut: true }
		: { text: out.stdout, cut: false };
}

/** A commit as it is now, by the revset that names it alone. */
type Now = { readonly revset: string; readonly same: boolean; readonly description: string };

/** Records the files on disk, then finds the reader's commit: itself, or the one version its change has now. */
async function now(env: Runs, root: string, target: Target, context: Context): Promise<Now> {
	const out = await must(
		env,
		root,
		[
			"log",
			"--no-graph",
			"-r",
			`change_id(${target.change})`,
			"-T",
			`${row("json(commit_id)", "json(description)")} ++ "\\n"`,
		],
		context,
	);
	const versions = jsonLines(out.stdout) as [string, string][];
	const same = versions.find(([commit]) => commit === target.commit);
	const found = same ?? (versions.length === 1 ? versions[0] : undefined);
	if (found === undefined) {
		const key = versions.length === 0 ? "gone" : "changed";
		throw invalid("args", `jj: ${target.change} is ${key}`, { message: messages.message(key) });
	}
	return {
		revset: versions.length > 1 ? `commit_id(${found[0]})` : `exactly(change_id(${target.change}), 1)`,
		same: same !== undefined,
		description: found[1],
	};
}

const changed = () => invalid("args", "jj: the commit changed", { message: messages.message("changed") });

/** A bookmark's name as jj's command line reads any: quoted. */
function symbol(name: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: git refuses them in a ref's name.
	if (/^-|[\s\x00-\x1f\x7f~^:?*[\\"]/.test(name))
		throw invalid("args", `jj: ${name} names no bookmark`, { message: messages.message("badName") });
	return `"${name}"`;
}

/** Any other text as jj reads it in a pattern. */
const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;

type Workspace = { readonly name: string; readonly root: string; readonly commit: string };

/** The repository's workspaces that jj knows the folder of, at `operation` (none: now); `other`: but this one. */
export async function workspacesOf(
	env: Runs,
	root: string,
	context: Context,
	{ operation, other = false }: { readonly operation?: string | undefined; readonly other?: boolean } = {},
): Promise<Workspace[]> {
	const template = `if(${other ? "!current_workspace && " : ""}root, ${row("json(name)", "json(stringify(root))", "json(target.commit_id())")} ++ "\\n")`;
	const at = operation === undefined ? [] : [`--at-operation=${operation}`];
	const out = await must(env, root, ["workspace", "list", RECORDED, ...at, "-T", template], context);
	return (jsonLines(out.stdout) as [string, string, string][]).map(([name, root, commit]) => ({ name, root, commit }));
}

const others = (env: Runs, root: string, context: Context, operation?: string) =>
	workspacesOf(env, root, context, { operation, other: true });

/** The workspaces whose working copy `operation` rewrites: on a commit it changes, or on one standing on it. */
async function rewritten(env: Runs, root: string, operation: Operation, context: Context): Promise<Workspace[]> {
	const all = await others(env, root, context);
	if (all.length === 0) return [];
	if (operation.kind === "undo") {
		const before = await others(env, root, context, `${operation.operation}-`);
		const after = await others(env, root, context, operation.operation);
		const commitIn = (list: readonly Workspace[], name: string) => list.find((each) => each.name === name)?.commit;
		return all.filter((each) => commitIn(before, each.name) !== commitIn(after, each.name));
	}
	const changes = [];
	if (operation.kind === "describe" || operation.kind === "abandon") changes.push(operation.target);
	if (operation.kind === "squash") changes.push(operation.target, operation.into);
	if (operation.kind === "move") changes.push(operation.target, operation.to);
	// What a remote changed is known only afterwards.
	if (operation.kind === "fetch") return all;
	if (changes.length === 0 && operation.kind !== "restack") return [];
	// A branch's own root may stand below the commit moved: every mutable commit it stands on counts.
	const roots = changes.map((each) => `change_id(${each.change})`).join("|") || "@";
	const from = operation.kind === "move" || operation.kind === "restack" ? `(mutable() & ::(${roots}))` : `(${roots})`;
	const out = await must(
		env,
		root,
		["log", "--no-graph", RECORDED, "-r", `(${from}):: & working_copies()`, "-T", 'commit_id ++ "\\n"'],
		context,
	);
	const commits = new Set(out.stdout.split("\n"));
	return all.filter((each) => commits.has(each.commit));
}

/**
 * Runs one operation, bringing along the other workspaces it rewrites. Their files are recorded first: jj run here
 * doesn't look at them, and edits it learns of only later would leave two versions of the commit. Afterwards their
 * files follow the rewritten commit, as this workspace's do.
 */
export async function operate(env: Runs, root: string, operation: Operation, context: Context): Promise<Outcome> {
	const recorded = new Set<string>();
	/** Whether jj ran there: a workspace's folder may be gone, or its files behind already. */
	const ranIn = async (workspace: Workspace, ...args: string[]) => {
		const out = await capture(env, workspace.root, args, context).catch(() => {
			context.abortSignal?.throwIfAborted();
			return undefined;
		});
		return out?.exitCode === 0;
	};
	for (const each of await rewritten(env, root, operation, context))
		if (await ranIn(each, "util", "snapshot")) recorded.add(each.name);
	const before = await others(env, root, context);
	const done = await perform(env, root, operation, context);
	const behind: string[] = [];
	if (before.length > 0)
		for (const each of await others(env, root, context)) {
			if (before.find((was) => was.name === each.name)?.commit === each.commit) continue;
			if (!recorded.has(each.name) || !(await ranIn(each, "workspace", "update-stale"))) behind.push(each.name);
		}
	return { ...done, behind };
}

/**
 * After a restack: a main line both sides had moved stands in two places, the remote's commit and the local one now on
 * top of it. The top one has both sides' work, so the bookmark goes there; left alone where neither has.
 */
async function settle(env: Runs, root: string, trunk: Trunk, context: Context): Promise<void> {
	const lines = await readBookmarks(env, root, context);
	for (const here of lines) {
		if (here.remote !== null || !here.conflict) continue;
		const onTrunk = lines.some((each) => each.name === here.name && each.commit === trunk.commit);
		if (!onTrunk) continue;
		const tops = await must(
			env,
			root,
			[
				"log",
				"--no-graph",
				RECORDED,
				"-r",
				`heads(bookmarks(exact:${symbol(here.name)}))`,
				"-T",
				'commit_id ++ "\\n"',
			],
			context,
		);
		const [top, ...more] = tops.stdout.trim().split("\n");
		if (top !== undefined && top !== "" && more.length === 0)
			await must(env, root, ["bookmark", "set", symbol(here.name), "--revision", `commit_id(${top})`], context);
	}
}

/** The operation itself; refused, nothing done, when a commit it squashes or drops isn't as the reader saw it. */
async function perform(
	env: Runs,
	root: string,
	operation: Operation,
	context: Context,
): Promise<Omit<Outcome, "behind">> {
	let said = "";
	/** Runs a command that talks to a remote, and keeps what came back. */
	const talk = async (...args: string[]) => {
		const out = await must(env, root, args, context, { timeout: NETWORK_MS });
		said = `${out.stdout}${out.stderr}`
			.split("\n")
			.filter((line) => line.trim() !== "" && !/^(Hint|Fetching from)/.test(line))
			.join("\n")
			.slice(0, 4000);
	};
	const find = (target: Target) => now(env, root, target, context);
	/** As `find`, for an operation on the commit's own changes. */
	const seen = async (target: Target) => {
		const found = await find(target);
		if (!found.same) throw changed();
		return found.revset;
	};
	const run = (...args: string[]) => must(env, root, args, context);
	switch (operation.kind) {
		case "describe": {
			const found = await find(operation.target);
			// Saved files change the commit too: only another description is worth stopping for.
			if (found.description !== operation.was) throw changed();
			await run("describe", "-r", found.revset, `--message=${operation.message}`);
			break;
		}
		case "new":
			await run("new", (await find(operation.target)).revset);
			break;
		case "edit":
			await run("edit", (await find(operation.target)).revset);
			break;
		case "abandon":
			await run("abandon", await seen(operation.target));
			break;
		case "squash": {
			const from = await seen(operation.target);
			const into = await seen(operation.into);
			await run("squash", "--from", from, "--into", into, `--message=${operation.message}`);
			break;
		}
		case "move": {
			// A commit moves with whatever its files hold now: nothing is lost by its having changed.
			const what = { one: "--revision", descendants: "--source", branch: "--branch" }[operation.what];
			const place = { onto: "--onto", after: "--insert-after", before: "--insert-before" }[operation.place];
			const [target, to] = [await find(operation.target), await find(operation.to)];
			await run("rebase", what, target.revset, place, to.revset);
			break;
		}
		case "bookmark-create":
			await run("bookmark", "create", "-r", (await find(operation.target)).revset, symbol(operation.name));
			break;
		case "bookmark-move": {
			const name = symbol(operation.name);
			const { revset } = await find(operation.target);
			if (!operation.backwards) {
				const ahead = await run(
					"log",
					"--no-graph",
					RECORDED,
					"-r",
					`bookmarks(exact:${name}) ~ ::(${revset})`,
					"-T",
					'"x"',
				);
				if (ahead.stdout !== "") return { kind: "backwards", said };
			}
			await run("bookmark", "move", `exact:${name}`, "--to", revset);
			break;
		}
		case "bookmark-rename":
			await run("bookmark", "rename", symbol(operation.name), symbol(operation.to));
			break;
		case "bookmark-delete":
			await run("bookmark", "delete", `exact:${symbol(operation.name)}`);
			break;
		case "fetch":
			await talk("git", "fetch");
			break;
		case "restack": {
			await run("util", "snapshot");
			const trunk = await readTrunk(env, root, context);
			if (trunk?.commit !== operation.onto) throw changed();
			await run("rebase", "--branch", "@", "--onto", `commit_id(${trunk.commit})`);
			await settle(env, root, trunk, context);
			break;
		}
		case "push": {
			// Files saved since may have moved a bookmark on the working copy: what is pushed is what the reader saw.
			await run("util", "snapshot");
			const lines = await readBookmarks(env, root, context);
			for (const { name, commit } of operation.bookmarks) {
				const here = lines.find((each) => each.name === name && each.remote === null && each.present);
				if (here?.conflict || (here?.commit ?? null) !== commit)
					throw invalid("args", `jj: ${name} moved`, { message: messages.message("bookmarkMoved", name) });
			}
			await talk(
				"git",
				"push",
				"--remote",
				`exact:${quoted(operation.remote)}`,
				...operation.bookmarks.flatMap(({ name }) => ["--bookmark", `exact:${symbol(name)}`]),
			);
			break;
		}
		case "undo": {
			await run("util", "snapshot");
			const undo = await undoNow(env, root, context);
			if (undo.kind !== "ready" || undo.operation !== operation.operation)
				throw invalid("args", "jj: not the last operation", { message: messages.message("undoMoved") });
			await run("op", "revert", undo.operation);
			break;
		}
	}
	return { kind: "done", said };
}
