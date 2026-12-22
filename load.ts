// What the pane reads from the machine: asked again as its key changes, the answer before shown meanwhile (`stale`).

import { type Context, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { type Held, useAction } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Repo } from "./contract.ts";

/** The repository's methods, and where it is. */
export type RepoAccess = { readonly repo: Held<typeof Repo>["plain"]; readonly at: LocationInput };

export type Loaded<Key, T> =
	| { readonly kind: "loading" }
	| { readonly kind: "ready"; readonly key: Key; readonly value: T; readonly stale: boolean }
	| { readonly kind: "failed"; readonly error: string };

export function useLoad<Key extends string | number, T>(
	key: Key | undefined,
	load: (key: Key, ctx: Context) => Promise<T>,
): Loaded<Key, T> {
	const action = useAction();
	const [answer, setAnswer] = useState<{ key: Key; value: T } | { key: Key; error: string }>();
	const ask = useEffectEvent((asked: Key, signal: AbortSignal) =>
		action.overlap((ctx) => load(asked, withAbortSignal(signal, ctx))),
	);
	useEffect(() => {
		if (key === undefined) return;
		const left = new AbortController();
		void ask(key, left.signal).then((result) => {
			if (left.signal.aborted) return;
			if (result.kind === "done") setAnswer({ key, value: result.value });
			else setAnswer({ key, error: result.error });
		});
		return () => left.abort();
	}, [key]);
	if (answer === undefined) return { kind: "loading" };
	if ("value" in answer) return { kind: "ready", ...answer, stale: answer.key !== key };
	return answer.key === key ? { kind: "failed", error: answer.error } : { kind: "loading" };
}

/** Runs at most `most` loads at once, the rest in turn. */
export function useSlots(most: number): <T>(load: () => Promise<T>) => Promise<T> {
	const [run] = useState(() => {
		let running = 0;
		const waiting: (() => void)[] = [];
		return async <T>(load: () => Promise<T>): Promise<T> => {
			if (running >= most) await new Promise<void>((turn) => waiting.push(turn));
			else running++;
			try {
				return await load();
			} finally {
				const next = waiting.shift();
				if (next === undefined) running--;
				else next();
			}
		};
	});
	return run;
}

const CONVERSATIONS = ["conversations"] as const;

/** How many turns of the conversation ended since the pane opened: each may have changed the repository. */
export function useTurnEnds(session: SessionId, conversation: ConversationKey): number {
	const agent = useSessionAgent(session, CONVERSATIONS);
	const rows = agent.kind === "ready" ? agent.held.data.conversations.rows : undefined;
	const busy = rows?.find((row) => row.conversation === conversation)?.run.kind === "busy";
	const [ends, setEnds] = useState(0);
	const was = useRef(busy);
	useEffect(() => {
		if (was.current && !busy) setEnds((count) => count + 1);
		was.current = busy;
	}, [busy]);
	return ends;
}
