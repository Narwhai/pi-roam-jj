// jj on a machine: the program itself, never a shell, with nothing that waits on a person (no editor, no pager).
// Reading the graph lets jj record the files on disk, as `jj log` does; a commit's files and patches are read by exact
// commit id and record nothing. An operation first resolves the commit the reader saw, and names it by its change id:
// a file saved meanwhile rewrites the commit, and naming the old one would leave two versions of it.

import { type Context, type EpochMs, invalid, withCancel } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { ChangedFile, Commit, Graph, GraphRow, Operation, Outcome, Target, Undo } from "./contract.ts";
import { messages } from "./messages.ts";

/** What jj runs through: a machine's environment, or a test's own. */
export type Runs = Pick<ExecutionEnv, "exec">;

const TIMEOUT_MS = 30_000;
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

async function capture(
	env: Runs,
	cwd: string,
	args: readonly string[],
	context: Context,
	limit = OUTPUT_MAX,
): Promise<Output> {
	const run = withCancel(context);
	let stdout = "";
	let stderr = "";
	let cut = false;
	const result = await env.exec(
		["jj", ...GLOBAL, ...args],
		{
			cwd,
			timeout: TIMEOUT_MS,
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
	limit?: number,
): Promise<Output> {
	const out = await capture(env, cwd, args, context, limit);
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
	/^(push|fetch|import|export|initialize|clone|add workspace|create|reconcile|forget workspace)\b(?! bookmark)/;

/**
 * The operation Undo reverts, `operations` newest first: the last one not reverted yet. Reverting one from before the
 * files on disk were recorded would leave two versions of the working copy, so a record since then blocks it.
 */
export function undoOf(operations: readonly OperationLine[]): Undo {
	const reverted = new Set<string>();
	for (const each of operations) {
		if (reverted.has(each.id)) continue;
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

export async function readGraph(env: Runs, root: string, context: Context): Promise<Graph> {
	// First and alone: it records the files on disk, which the others then see.
	const log = await must(env, root, ["log", `--limit=${COMMITS_MAX}`, "-T", COMMIT], context);
	const [undo, names] = await Promise.all([
		undoNow(env, root, context),
		must(
			env,
			root,
			["bookmark", "list", RECORDED, "-T", 'if(!self.remote() && self.present(), json(self.name()) ++ "\\n")'],
			context,
		),
	]);
	const rows = graphRows(log.stdout);
	return {
		root,
		rows,
		bookmarks: jsonLines(names.stdout) as string[],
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
	const out = await must(env, root, ["diff", "--git", RECORDED, "-r", commit, "--", ...paths], context, PATCH_MAX);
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

/** Runs one operation; refused, nothing done, when a commit it moves or drops isn't as the reader saw it. */
export async function operate(env: Runs, root: string, operation: Operation, context: Context): Promise<Outcome> {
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
				if (ahead.stdout !== "") return { kind: "backwards" };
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
		case "undo": {
			await run("util", "snapshot");
			const undo = await undoNow(env, root, context);
			if (undo.kind !== "ready" || undo.operation !== operation.operation)
				throw invalid("args", "jj: not the last operation", { message: messages.message("undoMoved") });
			await run("op", "revert", undo.operation);
			break;
		}
	}
	return { kind: "done" };
}
