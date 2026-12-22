// Which repository the pane shows: its name opens the others near by, each repository's workspaces under it, and Pi's
// folder picker for one anywhere else. It changes what is shown here, never where the conversation works.

import { Button, Menu, Text } from "@earendil-works/elanor-react";
import { nul, obj, type SessionId, str, union } from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	ExpandMoreIcon,
	FolderOpenIcon,
	plugin,
	useMessages,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { FolderPicker } from "@earendil-works/pi-roam/v1/web/files";
import { Fragment, type ReactNode, useState } from "react";
import type { Repository } from "./contract.ts";
import styles from "./jj.module.css";
import { type RepoAccess, useLoad } from "./load.ts";
import { messages } from "./messages.ts";

/** The folder a reader chose to see in a conversation's pane, and the machine it is on. */
export const ShownFolder = plugin("roman.jj").pageSlot<{ readonly machine: string; readonly folder: string } | null>(
	"shown-folder",
	{ initial: null, stored: { version: 1, schema: union([obj({ machine: str(), folder: str() }), nul()]) } },
);

type Props = {
	readonly session: SessionId;
	readonly repo: RepoAccess["repo"];
	readonly at: Location;
	readonly shown: string | undefined;
	/** Shows the repository in a folder; none: the conversation's own again. */
	readonly onShow: (folder: string | undefined) => void;
};

/** Pi's folder picker as a sheet, and what opens it. */
function useBrowse({ session, at, shown, onShow }: Props): readonly [() => void, ReactNode] {
	const sheet = useSheet();
	const picker = sheet.isOpen("folder") ? (
		<FolderPicker
			machine={at.machine}
			onClose={sheet.close}
			onPick={(folder) => {
				sheet.close();
				onShow(folder);
			}}
			start={shown ?? at.folder}
			workspace={session}
		/>
	) : null;
	return [() => sheet.open("folder"), picker];
}

export function RepositoryMenu(props: Props & { readonly root: string | undefined }) {
	const { root, shown, at, onShow } = props;
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const [browse, picker] = useBrowse(props);
	const name = (root ?? shown ?? at.folder).split(/[\\/]/).at(-1);
	return (
		<>
			<Menu.Root onOpenChange={setOpen} open={open}>
				<Menu.Trigger
					render={
						<Button
							aria-label={`${t("pickRepository")}: ${name}`}
							className={styles.root}
							density="compact"
							hierarchy="tertiary"
							iconEnd={<ExpandMoreIcon />}
							title={root ?? shown ?? at.folder}
						/>
					}
				>
					<span>{name}</span>
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner align="start" sideOffset={4}>
						<Menu.Popup className={styles.menu} data-jj-repositories="">
							{shown === undefined ? null : (
								<Menu.Item onClick={() => onShow(undefined)}>{t("ownFolder")}</Menu.Item>
							)}
							<Menu.Item icon={<FolderOpenIcon />} onClick={browse}>
								{t("browse")}
							</Menu.Item>
							{open ? <MenuRepositories {...props} /> : null}
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
			{picker}
		</>
	);
}

const useRepositories = ({ repo, at, shown }: Props) =>
	useLoad(`${at.folder}\n${shown ?? ""}`, (_key, ctx) =>
		repo.repositories({ at, ...(shown === undefined ? {} : { shown }) }, ctx),
	);

function MenuRepositories(props: Props & { readonly root: string | undefined }) {
	const { t } = useMessages(messages);
	const found = useRepositories(props);
	if (found.kind === "loading") return <Text className={styles.note}>{t("loading")}</Text>;
	if (found.kind === "failed") return <ErrorLine text={found.error} />;
	const item = ({ root, label }: Repository["places"][number]) => (
		<Menu.Item
			aria-current={root === props.root || undefined}
			className={styles.menuItem}
			key={root}
			onClick={() => props.onShow(root)}
			title={root}
		>
			{label}
		</Menu.Item>
	);
	// Alone, a repository is its own name; with workspaces they stand together under it.
	return found.value.map((each) => (
		<Fragment key={each.places[0]?.root}>
			<Menu.Separator />
			{each.places.length === 1 ? (
				each.places.map(item)
			) : (
				<Menu.Group>
					<Menu.GroupLabel>{each.name}</Menu.GroupLabel>
					{each.places.map(item)}
				</Menu.Group>
			)}
		</Fragment>
	));
}

/** The same choices in the pane itself, where the folder is in no repository. */
export function RepositoryChoices(props: Props) {
	const { t } = useMessages(messages);
	const found = useRepositories(props);
	const [browse, picker] = useBrowse(props);
	if (found.kind === "loading") return <Text className={styles.note}>{t("loading")}</Text>;
	if (found.kind === "failed") return <ErrorLine text={found.error} />;
	const places = found.value.flatMap((each) => each.places);
	return (
		<>
			<Text className={styles.note}>{t(places.length === 0 ? "noneHere" : "pickHere")}</Text>
			{places.map(({ root, label }) => (
				<button
					className={styles.choice}
					data-jj-choice={label}
					key={root}
					onClick={() => props.onShow(root)}
					type="button"
				>
					{label}
				</button>
			))}
			<div className={styles.note}>
				<Button density="compact" hierarchy="secondary" iconStart={<FolderOpenIcon />} onClick={browse}>
					{t("browse")}
				</Button>
			</div>
			{picker}
		</>
	);
}
