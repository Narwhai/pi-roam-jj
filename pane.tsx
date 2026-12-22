// The JJ pane beside Chat: the graph of the repository the conversation works in, the commit picked in it with what
// can be done to it, and its diff. Read as it opens, on Refresh, after each operation and as the agent's turns end.

import { Button, Chip, IconButton, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	NotAvailable,
	RefreshIcon,
	UndoIcon,
	useAction,
	useHeld,
	useMessages,
	useWarmCodeColors,
} from "@earendil-works/pi-roam/v1/web";
import { ConversationPicker, TimeAgo, useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useState } from "react";
import { Actions, type Run } from "./actions.tsx";
import { type Commit, type Graph, type Operation, Repo, type Undo } from "./contract.ts";
import { Files } from "./diff.tsx";
import { CommitLines, EdgeLines } from "./graph.tsx";
import styles from "./jj.module.css";
import { type RepoAccess, useLoad, useTurnEnds } from "./load.ts";
import { messages } from "./messages.ts";

export function JjPane({ session, conversation: own, route }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const conversation = route.value ?? own;
	const where = useConversationLocation(session, conversation);
	return (
		<div className={styles.pane} data-jj-pane="">
			<ConversationPicker onPick={route.go} session={session} value={conversation} />
			{where.kind === "loading" ? (
				<Text className={styles.note}>{t("loading")}</Text>
			) : where.kind === "unavailable" ? (
				<NotAvailable />
			) : where.kind === "failed" ? (
				<ErrorLine text={where.error} />
			) : where.chosen === null ? (
				<Text className={styles.note}>{t("nowhere")}</Text>
			) : (
				<Repository
					at={where.chosen}
					conversation={where.key}
					key={`${session}\n${where.key}\n${where.chosen.machine}\n${where.chosen.folder}`}
					session={session}
				/>
			)}
		</div>
	);
}

const NOTHING = [] as const;

function Repository({
	session,
	conversation,
	at,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly at: Location;
}) {
	const { t } = useMessages(messages);
	useWarmCodeColors();
	const hold = useHeld(Repo, { session }, NOTHING);
	const repo = hold.kind === "ready" ? hold.held.plain : undefined;
	const access = useMemo(() => (repo === undefined ? undefined : { repo, at }), [repo, at]);
	const turns = useTurnEnds(session, conversation);
	const [reads, setReads] = useState(0);
	const graph = useLoad(access === undefined ? undefined : turns + reads, (_key, ctx) =>
		access!.repo.graph({ at }, ctx),
	);
	const refresh = () => setReads((count) => count + 1);
	if (hold.kind === "unavailable") return <NotAvailable />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (graph.kind === "failed")
		return (
			<div className={styles.note}>
				<ErrorLine text={graph.error} />
				<Button hierarchy="secondary" onClick={refresh}>
					{t("refresh")}
				</Button>
			</div>
		);
	if (access === undefined || graph.kind === "loading") return <Text className={styles.note}>{t("loading")}</Text>;
	if (graph.value === null) return <Text className={styles.note}>{t("noRepository", at.folder)}</Text>;
	return <GraphView access={access} graph={graph.value} onRefresh={refresh} stale={graph.stale} />;
}

type Picked = { readonly change: string; readonly commit: string };

function GraphView({
	access,
	graph,
	stale,
	onRefresh,
}: {
	readonly access: RepoAccess;
	readonly graph: Graph;
	readonly stale: boolean;
	readonly onRefresh: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	// None picked: the working copy, wherever it goes.
	const [picked, setPicked] = useState<Picked>();
	const commits = useMemo(() => graph.rows.flatMap((row) => (row.kind === "commit" ? [row.commit] : [])), [graph]);
	const shown =
		commits.find((each) => each.commit === picked?.commit) ??
		commits.find((each) => each.change === picked?.change) ??
		commits.find((each) => each.current);
	const run: Run = async (operation: Operation, then?: Picked | "working-copy") => {
		const result = await action.run((ctx) => access.repo.run({ at: access.at, operation }, ctx));
		if (result.kind === "busy") return "failed";
		// After a refusal too: most say the graph shown is behind.
		onRefresh();
		if (result.kind === "failed") return "failed";
		if (result.value.kind === "done" && then !== undefined) setPicked(then === "working-copy" ? undefined : then);
		return result.value.kind;
	};
	const busy = action.pending || stale;
	return (
		<>
			<header className={styles.head}>
				<span className={styles.root} title={graph.root}>
					{graph.root.split(/[\\/]/).at(-1)}
				</span>
				<UndoButton busy={busy} run={run} undo={graph.undo} />
				<IconButton aria-label={t("refresh")} disabled={busy} hierarchy="tertiary" onClick={onRefresh}>
					<RefreshIcon />
				</IconButton>
			</header>
			{action.error === undefined ? null : (
				<div className={styles.error}>
					<ErrorLine text={action.error} />
				</div>
			)}
			<div className={styles.split}>
				<nav aria-label={t("graph")} className={styles.graph}>
					<Rows graph={graph} onPick={setPicked} shown={shown} />
					{graph.cut ? <Text className={styles.note}>{t("cut")}</Text> : null}
				</nav>
				<div className={styles.detail}>
					{shown === undefined ? null : (
						<>
							<Actions
								bookmarks={graph.bookmarks}
								busy={busy}
								commit={shown}
								commits={commits}
								// Another commit starts clean; the same one keeps what is being typed as it is rewritten.
								key={shown.divergent ? shown.commit : shown.change}
								run={run}
							/>
							<Files access={access} commit={shown.commit} key={`files ${shown.change}`} />
						</>
					)}
				</div>
			</div>
		</>
	);
}

function UndoButton({ undo, busy, run }: { readonly undo: Undo; readonly busy: boolean; readonly run: Run }) {
	const { t } = useMessages(messages);
	const [asking, setAsking] = useState<string>();
	const ready = undo.kind === "ready" ? undo : undefined;
	if (ready !== undefined && asking === ready.operation)
		return (
			<span className={styles.ask}>
				<span className={styles.askText}>
					{ready.workspace === ""
						? t("undoAsk", ready.description)
						: t("undoAskIn", ready.description, ready.workspace)}
				</span>
				<Button
					density="compact"
					disabled={busy}
					hierarchy="secondary"
					onClick={() => {
						setAsking(undefined);
						void run({ kind: "undo", operation: ready.operation });
					}}
				>
					{t("undo")}
				</Button>
				<Button density="compact" hierarchy="tertiary" onClick={() => setAsking(undefined)}>
					{t("cancel")}
				</Button>
			</span>
		);
	const why =
		undo.kind === "ready"
			? undo.description
			: t(undo.reason === "files" ? "undoFiles" : undo.reason === "operation" ? "undoOperation" : "undoNothing");
	return (
		<span className={styles.undo} title={why}>
			<Button
				aria-description={why}
				density="compact"
				disabled={busy || ready === undefined}
				hierarchy="tertiary"
				iconStart={<UndoIcon />}
				onClick={() => setAsking(ready?.operation)}
			>
				{t("undo")}
			</Button>
		</span>
	);
}

function Rows({
	graph,
	shown,
	onPick,
}: {
	readonly graph: Graph;
	readonly shown: Commit | undefined;
	readonly onPick: (picked: Picked) => void;
}) {
	const columns = Math.max(
		...graph.rows.map((row) => Math.max(row.graph.length, row.kind === "commit" ? row.below.length : 0)),
		1,
	);
	return graph.rows.map((row, index) => {
		if (row.kind === "edges")
			return (
				// biome-ignore lint/suspicious/noArrayIndexKey: a line of edges has no name but its place.
				<div className={styles.edges} key={index}>
					<EdgeLines columns={columns} graph={row.graph} />
					<span>{row.text}</span>
				</div>
			);
		const before = graph.rows[index - 1];
		const { commit } = row;
		return (
			<button
				aria-current={commit.commit === shown?.commit || undefined}
				className={styles.commit}
				data-jj-commit={commit.change}
				key={commit.commit}
				onClick={() => onPick({ change: commit.change, commit: commit.commit })}
				type="button"
			>
				<CommitLines
					above={before === undefined ? undefined : before.kind === "commit" ? before.below : before.graph}
					below={row.below}
					columns={columns}
					graph={row.graph}
				/>
				<CommitText commit={commit} />
			</button>
		);
	});
}

function CommitText({ commit }: { readonly commit: Commit }) {
	const { t } = useMessages(messages);
	const title = commit.description.split("\n")[0];
	return (
		<span className={styles.text}>
			<span className={styles.title} data-none={title === "" || undefined}>
				{title === "" ? t("noDescription") : title}
			</span>
			<span className={styles.facts}>
				<ChangeId commit={commit} />
				{commit.conflict ? <Badge semantic="negative">{t("conflict")}</Badge> : null}
				{commit.divergent ? <Badge semantic="warning">{t("divergent")}</Badge> : null}
				{commit.bookmarks.map((each) => (
					<Badge key={each.name} semantic="positive">
						{each.name}
						{each.conflict ? "??" : each.synced ? "" : "*"}
					</Badge>
				))}
				{commit.remotes.map((each) => (
					<Badge key={`${each.name}@${each.remote}`}>{`${each.name}@${each.remote}`}</Badge>
				))}
				{commit.workspaces.map((each) => (
					<Badge key={each}>{`${each}@`}</Badge>
				))}
				{commit.empty ? <span>{t("empty")}</span> : null}
				{commit.at === 0 ? null : <TimeAgo at={commit.at} />}
			</span>
		</span>
	);
}

/** A change id as jj writes it: its unique letters stand out. */
export function ChangeId({ commit }: { readonly commit: Commit }) {
	return (
		<span className={styles.change}>
			<b>{commit.prefix}</b>
			{commit.rest}
		</span>
	);
}

function Badge({
	semantic,
	children,
}: {
	readonly semantic?: "positive" | "warning" | "negative";
	readonly children: React.ReactNode;
}) {
	return (
		<Chip.Root density="compact" semantic={semantic} variant="soft">
			<Chip.Label>{children}</Chip.Label>
		</Chip.Root>
	);
}
