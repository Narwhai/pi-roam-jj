// Fetch, restack and push between two clones of a repository on disk, and finding repositories in a folder.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { Graph, Operation, Unpushed } from "../contract.ts";
import { operate, readGraph } from "../jj.ts";
import { type Looks, repositories } from "../repositories.ts";

type Heard = {
	cwd: string;
	env: Record<string, string>;
	onOutput: (text: string, context: unknown, info: { stream: string }) => void;
};

const tried = <T>(run: () => T) => {
	try {
		return { ok: true, value: run() };
	} catch (error) {
		return { ok: false, error };
	}
};
const env = {
	exec: (argv: readonly string[], options: Heard) =>
		new Promise((resolve) => {
			const child = spawn(argv[0]!, argv.slice(1), {
				cwd: options.cwd,
				env: { ...process.env, ...options.env },
				stdio: ["ignore", "pipe", "pipe"],
			});
			for (const stream of ["stdout", "stderr"] as const)
				child[stream].setEncoding("utf8").on("data", (text: string) => options.onOutput(text, ctx, { stream }));
			child.on("error", (error) => resolve({ ok: false, error: { code: "spawn_error", message: error.message } }));
			child.on("close", (exitCode) => resolve({ ok: true, value: { exitCode } }));
		}),
	listDir: async (path: string) =>
		tried(() =>
			readdirSync(path, { withFileTypes: true }).map((each) => ({
				name: each.name,
				path: join(path, each.name),
				kind: each.isDirectory() ? "directory" : "file",
			})),
		),
	fileInfo: async (path: string) => tried(() => ({ kind: statSync(path).isDirectory() ? "directory" : "file" })),
	readTextFile: async (path: string) => tried(() => readFileSync(path, "utf8")),
	joinPath: async (parts: string[]) => ({ ok: true, value: join(...parts) }),
	canonicalPath: async (path: string) => tried(() => realpathSync(path)),
} as unknown as Looks;

function folder(t: TestContext) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-jj-remote-")));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** A clone working on its own: `save` commits a file and moves main up to it. */
function clone(root: string) {
	const jj = (...args: string[]) =>
		execFileSync("jj", ["--quiet", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	return {
		root,
		jj,
		save: (name: string) => {
			writeFileSync(join(root, name), `${name}\n`);
			jj("commit", "-m", name);
			jj("bookmark", "set", "main", "-r", "@-");
		},
		graph: () => readGraph(env, root, ctx),
		run: (operation: Operation) => operate(env, root, operation, ctx),
	};
}

function clones(t: TestContext) {
	const dir = folder(t);
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")]);
	const [ours, theirs] = [clone(join(dir, "ours")), clone(join(dir, "theirs"))];
	mkdirSync(ours.root);
	ours.jj("git", "init", ".");
	ours.jj("git", "remote", "add", "origin", join(dir, "origin.git"));
	const join_ = () => {
		execFileSync("jj", ["--quiet", "git", "clone", join(dir, "origin.git"), theirs.root], { stdio: "ignore" });
		theirs.jj("bookmark", "track", "main", "--remote", "origin");
	};
	return { dir, ours, theirs, clone: join_ };
}

const changes = (graph: Graph) =>
	Object.fromEntries(graph.unpushed.map((each) => [each.name, [each.change, each.added, each.lost]]));
const push = (unpushed: readonly Unpushed[]): Operation => ({
	kind: "push",
	remote: "origin",
	bookmarks: unpushed.map(({ name, commit }) => ({ name, commit })),
});

it("says what a push changes, pushes just that, and refuses what moved since", async (t) => {
	const { ours, dir } = clones(t);
	const onRemote = () => execFileSync("git", ["-C", join(dir, "origin.git"), "branch"], { encoding: "utf8" });
	ours.save("one");
	ours.jj("bookmark", "create", "topic", "-r", "@-");
	let graph = await ours.graph();
	assert.deepEqual(graph.remotes, ["origin"]);
	assert.equal(graph.trunk, null);
	assert.deepEqual(changes(graph), { main: ["add", 0, 0], topic: ["add", 0, 0] });
	const pushed = await ours.run(push(graph.unpushed.filter((each) => each.name === "main")));
	assert.match(pushed.said, /main \[add to/);
	assert.doesNotMatch(onRemote(), /topic/);
	graph = await ours.graph();
	assert.deepEqual(changes(graph), { topic: ["add", 0, 0] });
	assert.equal(graph.trunk?.name, "main@origin");
	assert.deepEqual(graph.undo, { kind: "blocked", reason: "operation" });
	await ours.run(push(graph.unpushed));

	ours.save("two");
	ours.save("three");
	ours.jj("bookmark", "delete", "topic");
	graph = await ours.graph();
	assert.deepEqual(changes(graph), { main: ["forward", 2, 0], topic: ["delete", 0, 0] });
	ours.save("four");
	await assert.rejects(ours.run(push(graph.unpushed)), /main moved/);
	assert.match(onRemote(), /topic/);
	graph = await ours.graph();
	await ours.run(push(graph.unpushed));
	assert.doesNotMatch(onRemote(), /topic/);
	assert.deepEqual((await ours.graph()).unpushed, []);
	ours.jj("bookmark", "set", "main", "-r", "@--", "--allow-backwards");
	assert.deepEqual(changes(await ours.graph()), { main: ["backward", 0, 1] });
});

it("fetches, then puts the work of both sides in one line that can be pushed", async (t) => {
	const { ours, theirs, ...rest } = clones(t);
	ours.save("one");
	await ours.run(push((await ours.graph()).unpushed));
	rest.clone();
	theirs.jj("new", "main");
	theirs.save("theirs");
	await theirs.run(push((await theirs.graph()).unpushed));
	ours.save("ours");
	let graph = await ours.graph();
	assert.equal(graph.trunk?.missing, 0);
	// The remote moved, unseen here: git's own check stops the push.
	await assert.rejects(ours.run(push(graph.unpushed)), /stale info/);

	const fetched = await ours.run({ kind: "fetch" });
	assert.match(fetched.said, /main@origin \[updated\]/);
	graph = await ours.graph();
	assert.deepEqual(changes(graph), { main: ["conflict", 0, 0] });
	assert.deepEqual([graph.trunk?.missing, graph.trunk?.own], [1, 2]);
	await assert.rejects(ours.run({ kind: "restack", onto: "0".repeat(40) }), /changed/);
	await ours.run({ kind: "restack", onto: graph.trunk!.commit });
	graph = await ours.graph();
	assert.equal(graph.trunk?.missing, 0);
	assert.deepEqual(changes(graph), { main: ["forward", 1, 0] });
	assert.equal(readFileSync(join(ours.root, "theirs"), "utf8"), "theirs\n");
	await ours.run(push(graph.unpushed));
	theirs.jj("git", "fetch");
	assert.match(theirs.jj("log", "--no-graph", "-r", "main", "-T", "description"), /ours/);
	assert.match((await ours.run({ kind: "fetch" })).said, /Nothing changed/);
});

it("finds the repositories in a folder, workspaces under their own", async (t) => {
	const dir = folder(t);
	for (const name of ["beta", "alpha"]) {
		mkdirSync(join(dir, name));
		execFileSync("jj", ["--quiet", "git", "init", "."], { cwd: join(dir, name), stdio: "ignore" });
	}
	mkdirSync(join(dir, "plain"));
	const jj = (...args: string[]) =>
		execFileSync("jj", ["--quiet", ...args], { cwd: join(dir, "beta"), stdio: "ignore" });
	jj("workspace", "add", join(dir, "a-side"));
	jj("workspace", "add", join(dir, "plain", "away"));
	// A workspace whose repository is gone is no choice.
	mkdirSync(join(dir, "lost", ".jj"), { recursive: true });
	writeFileSync(join(dir, "lost", ".jj", "repo"), "../../nowhere/.jj/repo");
	const read = async (at: string, shown?: string) =>
		(await repositories(env, at, shown, ctx)).map((each) => [each.name, ...each.places.map(({ label }) => label)]);
	assert.deepEqual(await read(dir), [
		["alpha", "alpha"],
		["beta", "beta", "a-side"],
	]);
	assert.deepEqual(await read(dir, join(dir, "beta")), [
		["alpha", "alpha"],
		["beta", "beta", "a-side", "away"],
	]);
	assert.deepEqual(await read(join(dir, "a-side")), [["beta", "beta", "a-side", "away"]]);
	assert.deepEqual(await read(join(dir, "missing")), []);
});
