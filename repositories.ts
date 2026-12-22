// The repositories a reader may want to see from a session: those right inside its folder, and every workspace of the
// one it works in and of the one shown. A folder is told by its `.jj` alone, so finding fifty of them runs no jj.

import { type Context, isFullPath, lastName, parentPath } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { Repository } from "./contract.ts";
import { rootOf, workspacesOf } from "./jj.ts";

export type Looks = Pick<ExecutionEnv, "exec" | "listDir" | "fileInfo" | "readTextFile" | "joinPath" | "canonicalPath">;

const FOLDERS_MAX = 1000;
const AT_ONCE = 32;

/**
 * Where the workspace in `folder` keeps its repository: its own `.jj/repo`, or the main workspace's, which a file of
 * that name points to. None for any other folder, and for a workspace whose repository is gone.
 */
async function storeOf(env: Looks, folder: string, context: Context): Promise<string | undefined> {
	const jj = await env.joinPath([folder, ".jj"], context);
	if (!jj.ok) return undefined;
	const repo = await env.joinPath([jj.value, "repo"], context);
	if (!repo.ok) return undefined;
	const info = await env.fileInfo(repo.value, context);
	if (!info.ok) return undefined;
	let store = repo.value;
	if (info.value.kind === "file") {
		const text = await env.readTextFile(repo.value, context);
		if (!text.ok) return undefined;
		const to = text.value.trim();
		const joined = isFullPath(to) ? { ok: true as const, value: to } : await env.joinPath([jj.value, to], context);
		if (!joined.ok) return undefined;
		store = joined.value;
	}
	const found = await env.canonicalPath(store, context);
	return found.ok ? found.value : undefined;
}

export async function repositories(
	env: Looks,
	folder: string | undefined,
	shown: string | undefined,
	context: Context,
): Promise<Repository[]> {
	/** By where the repository is kept: its main folder, and each workspace's folder with its label. */
	const found = new Map<string, { main: string; places: Map<string, string> }>();
	const add = (store: string, root: string, label: string) => {
		// `<main>/.jj/repo`.
		const main = parentPath(parentPath(store) ?? store) ?? store;
		const entry = found.get(store) ?? { main, places: new Map<string, string>() };
		found.set(store, entry);
		entry.places.set(root, label);
	};
	const listed = folder === undefined ? undefined : await env.listDir(folder, context);
	const inside = listed?.ok ? listed.value.filter((each) => each.kind === "directory").slice(0, FOLDERS_MAX) : [];
	for (let from = 0; from < inside.length; from += AT_ONCE)
		await Promise.all(
			inside.slice(from, from + AT_ONCE).map(async ({ path, name }) => {
				const store = await storeOf(env, path, context);
				if (store !== undefined) add(store, path, name);
			}),
		);
	for (const each of new Set([folder, shown])) {
		if (each === undefined) continue;
		const root = await rootOf(env, each, context).catch(() => {
			context.abortSignal?.throwIfAborted();
			return undefined;
		});
		if (root === undefined) continue;
		for (const workspace of await workspacesOf(env, root, context)) {
			const store = await storeOf(env, workspace.root, context);
			if (store !== undefined) add(store, workspace.root, lastName(workspace.root));
		}
	}
	const byName = (a: string, b: string) => a.localeCompare(b);
	return [...found.values()]
		.map(({ main, places }) => ({
			name: lastName(main),
			places: [...places]
				.map(([root, label]) => ({ root, label }))
				.sort((a, b) => Number(b.root === main) - Number(a.root === main) || byName(a.label, b.label)),
		}))
		.sort((a, b) => byName(a.name, b.name));
}
