// The JJ pane beside Chat: the graph of the repository the conversation works in, the commit picked in it with what
// can be done to it, and its diff. Read as it opens, on Refresh, after each operation and as the agent's turns end.

import { Button, Chip, IconButton, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import {
	CloseSmallIcon,
	ErrorLine,
	NotAvailable,
	RefreshIcon,
	UndoIcon,
	useAction,
	useHeld,
	useMessages,
	usePageSlot,
	useWarmCodeColors,
} from "@earendil-works/pi-roam/v1/web";
import { ConversationPicker, TimeAgo, useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type DragEvent, type ReactNode, useMemo, useState } from "react";
import { Actions, type Dropped, type Run } from "./actions.tsx";
import { type Commit, type Graph, type Operation, Repo, type Undo } from "./contract.ts";
import { Files } from "./diff.tsx";
import { CommitLines, EdgeLines } from "./graph.tsx";
import styles from "./jj.module.css";
import { type RepoAccess, useLoad, useTurnEnds } from "./load.ts";
import { messages } from "./messages.ts";
import { PushForm, RemoteButtons, Restack } from "./remote.tsx";
import { RepositoryChoices, RepositoryMenu, ShownFolder } from "./repository-menu.tsx";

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
	const turns = useTurnEnds(session, conversation);
	// The reader's own choice of a repository, kept in this browser; the conversation's folder without one.
	const [kept, keep] = usePageSlot(ShownFolder, `${session}\n${conversation}`);
	const shown = kept?.machine === at.machine ? kept.folder : undefined;
	if (hold.kind === "unavailable") return <NotAvailable />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (repo === undefined) return <Text className={styles.note}>{t("loading")}</Text>;
	return (
		<ShownRepository
			at={at}
			key={shown ?? ""}
			onShow={(folder) =>
				keep(folder === undefined || folder === at.folder ? null : { machine: at.machine, folder })
			}
			repo={repo}
			session={session}
			shown={shown}
			turns={turns}
		/>
	);
}

/** The repository holding `shown`, else the one holding the conversation's own folder (`at`). */
function ShownRepository(props: {
	readonly session: SessionId;
	readonly repo: RepoAccess["repo"];
	readonly at: Location;
	readonly shown: string | undefined;
	readonly turns: number;
	readonly onShow: (folder: string | undefined) => void;
}) {
	const { repo, at, shown, turns } = props;
	const { t } = useMessages(messages);
	const access = useMemo(() => ({ repo, at: shown === undefined ? at : { ...at, folder: shown } }), [repo, at, shown]);
	const [reads, setReads] = useState(0);
	const graph = useLoad(turns + reads, (_key, ctx) => access.repo.graph({ at: access.at }, ctx));
	const refresh = () => setReads((count) => count + 1);
	const root = graph.kind === "ready" ? graph.value?.root : undefined;
	const menu = <RepositoryMenu {...props} root={root} />;
	if (graph.kind === "ready" && graph.value !== null)
		return <GraphView access={access} graph={graph.value} menu={menu} onRefresh={refresh} stale={graph.stale} />;
	return (
		<>
			<header className={styles.head}>{menu}</header>
			{graph.kind === "loading" ? (
				<Text className={styles.note}>{t("loading")}</Text>
			) : graph.kind === "failed" ? (
				<div className={styles.note}>
					<ErrorLine text={graph.error} />
					<Button hierarchy="secondary" onClick={refresh}>
						{t("refresh")}
					</Button>
				</div>
			) : (
				<div className={styles.choices}>
					<Text className={styles.note}>{t("noRepository", access.at.folder)}</Text>
					<RepositoryChoices {...props} />
				</div>
			)}
		</>
	);
}

type Picked = { readonly change: string; readonly commit: string };

function GraphView({
	access,
	graph,
	stale,
	menu,
	onRefresh,
}: {
	readonly menu: ReactNode;
	readonly access: RepoAccess;
	readonly graph: Graph;
	readonly stale: boolean;
	readonly onRefresh: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	// None picked: the working copy, wherever it goes.
	const [picked, setPicked] = useState<Picked>();
	const [dropped, setDropped] = useState<Dropped & { readonly count: number }>();
	const [behind, setBehind] = useState<readonly string[]>([]);
	const [said, setSaid] = useState("");
	const [pushing, setPushing] = useState(false);
	// After a Pull: the offer to restack stands until it is taken or put off.
	const [pulled, setPulled] = useState(false);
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
		setSaid(result.kind === "done" ? result.value.said : "");
		if (result.kind === "failed") return "failed";
		setBehind(result.value.behind);
		if (result.value.kind === "done" && then !== undefined) setPicked(then === "working-copy" ? undefined : then);
		return result.value.kind;
	};
	const busy = action.pending || stale;
	const own = dropped !== undefined && dropped.commit === shown?.commit ? dropped : undefined;
	return (
		<>
			<header className={styles.head}>
				{menu}
				{graph.remotes.length === 0 ? null : (
					<RemoteButtons
						busy={busy}
						onPull={() => void run({ kind: "fetch" }).then((done) => setPulled(done === "done"))}
						onPush={() => setPushing(!pushing)}
						pushing={pushing}
						run={run}
						unpushed={graph.unpushed.length}
					/>
				)}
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
			{behind.length === 0 ? null : (
				<div className={styles.error}>
					<ErrorLine text={t("behind", behind.join(", "))} />
				</div>
			)}
			{said === "" ? null : (
				<div className={styles.said} data-jj-said="" data-notice="">
					<span>{said}</span>
					<IconButton aria-label={t("dismiss")} hierarchy="tertiary" onClick={() => setSaid("")}>
						<CloseSmallIcon />
					</IconButton>
				</div>
			)}
			{pulled && !stale && graph.trunk !== null ? (
				<Restack busy={busy} close={() => setPulled(false)} run={run} trunk={graph.trunk} />
			) : null}
			{pushing ? <PushForm busy={busy} close={() => setPushing(false)} graph={graph} run={run} /> : null}
			<div className={styles.split}>
				<nav aria-label={t("graph")} className={styles.graph}>
					<div aria-label={t("graph")} role="listbox" tabIndex={-1}>
						<Rows
							graph={graph}
							onDrop={(from, to, place) => {
								setPicked({ change: from.change, commit: from.commit });
								setDropped({ commit: from.commit, to: to.commit, place, count: (dropped?.count ?? 0) + 1 });
							}}
							onPick={setPicked}
							shown={shown}
						/>
					</div>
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
								key={`${shown.divergent ? shown.commit : shown.change} ${own?.count ?? ""}`}
								dropped={own}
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
	onDrop,
}: {
	readonly graph: Graph;
	readonly shown: Commit | undefined;
	readonly onPick: (picked: Picked) => void;
	readonly onDrop: (from: Commit, to: Commit, place: Dropped["place"]) => void;
}) {
	const [dragged, setDragged] = useState<Commit>();
	const [over, setOver] = useState<{ readonly commit: string; readonly place: Dropped["place"] }>();
	const end = () => {
		setDragged(undefined);
		setOver(undefined);
	};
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
			// No button: Firefox drags nothing from one.
			<div
				aria-selected={commit.commit === shown?.commit}
				className={styles.commit}
				data-drop={over?.commit === commit.commit ? over.place : undefined}
				data-jj-commit={commit.change}
				draggable={!commit.immutable}
				key={commit.commit}
				onClick={() => onPick({ change: commit.change, commit: commit.commit })}
				onDragEnd={end}
				onDragOver={(event) => {
					if (dragged === undefined || dragged.commit === commit.commit) return setOver(undefined);
					event.preventDefault();
					const place = placeAt(event);
					if (over?.commit !== commit.commit || over.place !== place) setOver({ commit: commit.commit, place });
				}}
				onDragStart={(event) => {
					event.dataTransfer.effectAllowed = "move";
					event.dataTransfer.setData("text/plain", commit.change);
					setDragged(commit);
				}}
				onDrop={(event) => {
					event.preventDefault();
					if (dragged !== undefined && dragged.commit !== commit.commit) onDrop(dragged, commit, placeAt(event));
					end();
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter" && event.key !== " ") return;
					event.preventDefault();
					onPick({ change: commit.change, commit: commit.commit });
				}}
				role="option"
				tabIndex={0}
			>
				<CommitLines
					above={before === undefined ? undefined : before.kind === "commit" ? before.below : before.graph}
					below={row.below}
					columns={columns}
					graph={row.graph}
				/>
				<CommitText commit={commit} />
			</div>
		);
	});
}

/** Where on a row the pointer is: its upper edge is after the commit (newer ones are above), its lower edge before. */
function placeAt(event: DragEvent<HTMLElement>): Dropped["place"] {
	const box = event.currentTarget.getBoundingClientRect();
	const part = (event.clientY - box.top) / box.height;
	return part < 0.25 ? "after" : part > 0.75 ? "before" : "onto";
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
