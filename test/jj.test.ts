// Every operation against a real jj repository in a temporary folder.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { Commit, Graph, Operation } from "../contract.ts";
import { likely, likelyTo, moved } from "../family.ts";
import { operate, type Runs, readFiles, readGraph, readPatch, rootOf, undoOf } from "../jj.ts";

type Heard = { cwd: string; onOutput: (text: string, context: unknown, info: { stream: string }) => void };

/** Just enough of a machine's environment: runs the program and streams what it prints. */
const env = {
	exec: (argv: readonly string[], options: Heard) =>
		new Promise((resolve) => {
			const child = spawn(argv[0]!, argv.slice(1), { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
			for (const stream of ["stdout", "stderr"] as const)
				child[stream].setEncoding("utf8").on("data", (text: string) => options.onOutput(text, ctx, { stream }));
			child.on("error", (error) => resolve({ ok: false, error: { code: "spawn_error", message: error.message } }));
			child.on("close", (exitCode) => resolve({ ok: true, value: { exitCode } }));
		}),
} as unknown as Runs;

function repository(t: TestContext) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-jj-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const jj = (...args: string[]) =>
		execFileSync("jj", ["--quiet", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	const write = (path: string, text: string) => writeFileSync(join(root, path), text);
	jj("git", "init", ".");
	write("a.txt", "one\ntwo\nthree\n");
	jj("commit", "-m", "first");
	write("b.txt", "b\n");
	jj("commit", "-m", "second");
	write("c.txt", "c\n");
	return {
		root,
		jj,
		write,
		graph: () => readGraph(env, root, ctx),
		run: (operation: Operation) => operate(env, root, operation, ctx),
	};
}

const commits = (graph: Graph) => graph.rows.flatMap((row) => (row.kind === "commit" ? [row.commit] : []));
const titled = (graph: Graph, title: string): Commit => {
	const found = commits(graph).find((each) => each.description.split("\n")[0] === title);
	assert.ok(found, `no commit ${title}`);
	return found;
};
const at = (each: Commit) => ({ change: each.change, commit: each.commit });

it("reads the graph, a commit's files and their patches", async (t) => {
	const { root, jj, write, graph } = repository(t);
	assert.equal(await rootOf(env, root, ctx), root);
	assert.equal(await rootOf(env, tmpdir(), ctx), undefined);
	jj("new", 'description("first*")', "-m", "side");
	write('odd "name".txt', "x\n");
	jj("new", 'description("side*")', 'description("second*")', "-m", "merge\n\nbody");
	jj("bookmark", "create", "feat/x", "-r", 'description("side*")');
	const read = await graph();
	const merge = titled(read, "merge");
	assert.equal(merge.current, true);
	assert.equal(merge.description, "merge\n\nbody\n");
	assert.equal(merge.parents.length, 2);
	assert.deepEqual(
		titled(read, "side").bookmarks.map((each) => each.name),
		["feat/x"],
	);
	assert.deepEqual(read.bookmarks, ["feat/x"]);
	assert.equal(commits(read).at(-1)?.immutable, true);
	const { commit } = titled(read, "side");
	assert.deepEqual(await readFiles(env, root, commit, ctx), {
		files: [{ path: 'odd "name".txt', status: "A", added: 1, removed: 0 }],
		cut: false,
	});
	const patch = await readPatch(env, root, commit, { path: 'odd "name".txt' }, ctx);
	assert.match(patch.text, /^\+x$/m);
});

it("reports a rename with where it came from", async (t) => {
	const { root, jj, graph } = repository(t);
	renameSync(join(root, "a.txt"), join(root, "z.txt"));
	jj("describe", "-m", "moved");
	const { commit } = titled(await graph(), "moved");
	const moved = (await readFiles(env, root, commit, ctx)).files.find((each) => each.path === "z.txt");
	assert.equal(moved?.previous, "a.txt");
	assert.match((await readPatch(env, root, commit, moved, ctx)).text, /rename from a\.txt/);
});

it("describes, starts, edits, squashes and abandons", async (t) => {
	const { root, graph, run } = repository(t);
	const working = commits(await graph()).find((each) => each.current)!;
	await run({ kind: "describe", target: at(working), was: "", message: "-third\n\nmore" });
	let read = await graph();
	assert.equal(titled(read, "-third").description, "-third\n\nmore\n");
	await run({ kind: "new", target: at(titled(read, "-third")) });
	read = await graph();
	assert.equal(commits(read).find((each) => each.current)?.parents[0], titled(read, "-third").commit);
	await run({ kind: "edit", target: at(titled(read, "second")) });
	read = await graph();
	assert.equal(titled(read, "second").current, true);
	const [third, first] = [at(titled(read, "-third")), at(titled(read, "first"))];
	await run({ kind: "squash", target: third, into: first, message: "first and third" });
	read = await graph();
	const { files } = await readFiles(env, root, titled(read, "first and third").commit, ctx);
	assert.deepEqual(
		files.map((each) => each.path),
		["a.txt", "c.txt"],
	);
	await run({ kind: "abandon", target: at(titled(read, "second")) });
	assert.ok(!commits(await graph()).some((each) => each.description.startsWith("second")));
});

it("follows a commit whose files were saved meanwhile, and refuses to move what the reader didn't see", async (t) => {
	const { jj, write, graph, run } = repository(t);
	jj("describe", "-m", "third");
	let read = await graph();
	const seen = titled(read, "third");
	write("late.txt", "late\n");
	await assert.rejects(run({ kind: "abandon", target: at(seen) }), /changed/);
	const into = at(titled(read, "second"));
	await assert.rejects(run({ kind: "squash", target: at(seen), into, message: "both" }), /changed/);
	await run({ kind: "describe", target: at(seen), was: seen.description, message: "third, better" });
	read = await graph();
	assert.equal(titled(read, "third, better").divergent, false);
	await assert.rejects(run({ kind: "describe", target: at(seen), was: "third\n", message: "over" }), /changed/);
	jj("abandon", "@");
	await assert.rejects(run({ kind: "edit", target: at(seen) }), /gone/);
	const root = commits(await graph()).at(-1)!;
	await assert.rejects(run({ kind: "describe", target: at(root), was: "", message: "no" }), /immutable/);
});

it("creates, moves, renames and deletes bookmarks, asking before a move backwards", async (t) => {
	const { graph, run } = repository(t);
	let read = await graph();
	const first = at(titled(read, "first"));
	const second = at(titled(read, "second"));
	const move = (target: typeof first, backwards: boolean) =>
		run({ kind: "bookmark-move", target, name: "main-ish", backwards });
	await run({ kind: "bookmark-create", target: first, name: "main-ish" });
	assert.equal((await move(second, false)).kind, "done");
	assert.equal((await move(first, false)).kind, "backwards");
	read = await graph();
	assert.equal(titled(read, "second").bookmarks[0]?.name, "main-ish");
	await move(first, true);
	await run({ kind: "bookmark-rename", name: "main-ish", to: "trunk/2" });
	read = await graph();
	assert.equal(titled(read, "first").bookmarks[0]?.name, "trunk/2");
	await run({ kind: "bookmark-delete", name: "trunk/2" });
	assert.deepEqual((await graph()).bookmarks, []);
	await assert.rejects(run({ kind: "bookmark-create", target: first, name: "--help" }), /names no bookmark/);
});

it("undoes operations one after another, never across changed files", async (t) => {
	const { root, write, graph, run } = repository(t);
	let read = await graph();
	const before = commits(read).map((each) => each.commit);
	await run({ kind: "describe", target: at(titled(read, "first")), was: "first\n", message: "1st" });
	await run({ kind: "bookmark-create", target: at(titled(await graph(), "1st")), name: "keep" });
	for (let count = 0; count < 2; count++) {
		const { undo } = await graph();
		assert.equal(undo.kind, "ready");
		if (undo.kind === "ready") await run({ kind: "undo", operation: undo.operation });
	}
	read = await graph();
	assert.deepEqual(
		commits(read).map((each) => each.commit),
		before,
	);
	assert.deepEqual(read.bookmarks, []);
	await run({ kind: "describe", target: at(titled(read, "first")), was: "first\n", message: "again" });
	const { undo } = await graph();
	assert.ok(undo.kind === "ready");
	write("late.txt", "late\n");
	await assert.rejects(run({ kind: "undo", operation: undo.operation }), /not the last/);
	assert.deepEqual((await graph()).undo, { kind: "blocked", reason: "files" });
	assert.equal(readFileSync(join(root, "late.txt"), "utf8"), "late\n");
});

it("stacks a finished workspace's branch on main, bringing its unrecorded edits and its files along", async (t) => {
	const { root, jj, graph, run } = repository(t);
	const side = `${root}-side`;
	t.after(() => rmSync(side, { recursive: true, force: true }));
	const inSide = (...args: string[]) => execFileSync("jj", ["--quiet", ...args], { cwd: side, encoding: "utf8" });
	jj("workspace", "add", side, "--name", "side", "-r", 'description("first*")');
	writeFileSync(join(side, "s1.txt"), "s1\n");
	inSide("commit", "-m", "side one");
	writeFileSync(join(side, "s2.txt"), "s2\n");
	inSide("describe", "-m", "side two");
	jj("describe", "-m", "third");
	jj("bookmark", "create", "main", "-r", "@");
	let read = await graph();
	assert.deepEqual(titled(read, "side two").workspaces, ["side"]);
	// Saved in the other workspace, unknown to jj yet.
	writeFileSync(join(side, "late.txt"), "late\n");
	const [target, to] = [at(titled(read, "side two")), at(titled(read, "third"))];
	const outcome = await run({ kind: "move", target, what: "branch", place: "onto", to });
	assert.deepEqual(outcome, { kind: "done", behind: [], said: "" });
	read = await graph();
	assert.ok(!commits(read).some((each) => each.divergent));
	assert.deepEqual(titled(read, "side two").parents, [titled(read, "side one").commit]);
	assert.deepEqual(titled(read, "side one").parents, [titled(read, "third").commit]);
	const { files } = await readFiles(env, root, titled(read, "side two").commit, ctx);
	assert.deepEqual(
		files.map((each) => each.path),
		["late.txt", "s2.txt"],
	);
	// Its folder follows: it has main's files now, and jj works there.
	assert.equal(readFileSync(join(side, "c.txt"), "utf8"), "c\n");
	assert.match(inSide("log", "--no-graph", "-r", "@", "-T", "description"), /side two/);

	const { undo } = read;
	assert.ok(undo.kind === "ready" && undo.description.startsWith("rebase"), JSON.stringify(undo));
	assert.deepEqual((await run({ kind: "undo", operation: undo.operation })).behind, []);
	read = await graph();
	assert.ok(!commits(read).some((each) => each.divergent));
	assert.deepEqual(titled(read, "side one").parents, [titled(read, "first").commit]);
	assert.throws(() => readFileSync(join(side, "c.txt")));
	assert.equal(readFileSync(join(side, "late.txt"), "utf8"), "late\n");

	// A workspace whose folder is gone can't follow, and says so.
	// The same move again, a second later: git counts time in seconds, and jj makes no commit twice.
	await new Promise((resolve) => setTimeout(resolve, 1100));
	rmSync(side, { recursive: true, force: true });
	const again = { target: at(titled(read, "side two")), to: at(titled(read, "third")) };
	assert.deepEqual((await run({ kind: "move", ...again, what: "branch", place: "onto" })).behind, ["side"]);
});

it("reorders commits, and says what a move takes along as jj does", async (t) => {
	const { jj, graph, run } = repository(t);
	jj("describe", "-m", "third");
	let read = await graph();
	const id = (title: string) => titled(read, title).commit;
	assert.equal(likely(commits(read), id("third"), id("first")), "one");
	await run({
		kind: "move",
		target: at(titled(read, "third")),
		what: "one",
		place: "after",
		to: at(titled(read, "first")),
	});
	read = await graph();
	assert.deepEqual(titled(read, "second").parents, [id("third")]);
	assert.deepEqual(titled(read, "third").parents, [id("first")]);
	await run({
		kind: "move",
		target: at(titled(read, "second")),
		what: "one",
		place: "before",
		to: at(titled(read, "third")),
	});
	read = await graph();
	assert.deepEqual(titled(read, "third").parents, [id("second")]);
	jj("new", 'description("first*")', "-m", "side one");
	jj("new", "-m", "side two");
	jj("bookmark", "create", "main", "-r", 'description("third*")');
	read = await graph();
	assert.equal(likelyTo(commits(read), id("side two"))?.commit, id("third"));
	assert.equal(likely(commits(read), id("side two"), id("third")), "branch");
	assert.deepEqual(
		moved(commits(read), id("side two"), "branch", id("third")),
		new Set([id("side two"), id("side one")]),
	);
	assert.deepEqual(
		moved(commits(read), id("second"), "descendants", id("side two")),
		new Set([id("second"), id("third")]),
	);
	const loop = { target: at(titled(read, "second")), to: at(titled(read, "third")) };
	await assert.rejects(run({ kind: "move", ...loop, what: "descendants", place: "onto" }), /jj:/);
});

it("leaves pushes, imports and merged operations to the command line", () => {
	const operation = (description: string, parents = ["p"]) => [{ id: "a", parents, description, is_snapshot: false }];
	for (const each of [
		"push all tracked bookmarks to git remote origin",
		"push bookmark main to git remote origin",
		"import git refs",
		"fetch from git remote(s)",
	])
		assert.equal(undoOf(operation(each)).kind, "blocked", each);
	assert.equal(undoOf(operation("describe commit x", ["p", "q"])).kind, "blocked");
	assert.equal(undoOf(operation("create bookmark x pointing to commit y")).kind, "ready");
});
