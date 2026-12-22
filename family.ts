// Who stands on whom among the commits shown, and what a move takes along.

import type { Commit, Operation } from "./contract.ts";

export type Move = Extract<Operation, { kind: "move" }>;

/** `commit` and what it stands on, as far as the graph shows. */
export function ancestors(commits: readonly Commit[], commit: string): Set<string> {
	const parents = new Map(commits.map((each) => [each.commit, each.parents]));
	const found = new Set<string>();
	const left = [commit];
	for (let next = left.pop(); next !== undefined; next = left.pop()) {
		if (found.has(next) || !parents.has(next)) continue;
		found.add(next);
		left.push(...(parents.get(next) ?? []));
	}
	return found;
}

/** `commit` and what stands on it. */
export function descendants(commits: readonly Commit[], commit: string): Set<string> {
	const found = new Set([commit]);
	// The graph lists children before their parents.
	for (const each of [...commits].reverse())
		if (each.parents.some((parent) => found.has(parent))) found.add(each.commit);
	return found;
}

/** The commits a move takes along, as jj picks them. */
export function moved(commits: readonly Commit[], commit: string, what: Move["what"], to: string): Set<string> {
	if (what === "one") return new Set([commit]);
	if (what === "descendants") return descendants(commits, commit);
	const kept = ancestors(commits, to);
	const own = [...ancestors(commits, commit)].filter((each) => !kept.has(each));
	return new Set(own.flatMap((each) => [...descendants(commits, each)]));
}

/** What most likely should move: a side branch whole, a commit within its own line alone. */
export function likely(commits: readonly Commit[], commit: string, to: string): Move["what"] {
	const related = ancestors(commits, commit).has(to) || descendants(commits, commit).has(to);
	return related ? "one" : "branch";
}

/** Where a commit most likely goes: the main line's bookmark, else the working copy, else the first one listed. */
export function likelyTo(commits: readonly Commit[], commit: string): Commit | undefined {
	const rest = commits.filter((each) => each.commit !== commit);
	const main = (each: Commit) => each.bookmarks.some(({ name }) => /^(main|master|trunk)$/.test(name));
	return rest.find(main) ?? rest.find((each) => each.current) ?? rest[0];
}
