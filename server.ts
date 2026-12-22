// The repository on the server, for a person present in the session who may use the machine. Read alone isn't enough:
// even the graph records the files on disk in the repository.

import { type Admission, allow, defineFacet, deny, forbidden, invalid } from "@earendil-works/pi-roam/v1";
import type { LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, givesTo, placedFolder, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { placeReachNow } from "@earendil-works/pi-roam/v1/server/files";
import { Repo } from "./contract.ts";
import { operate, readFiles, readGraph, readPatch, rootOf } from "./jj.ts";
import { messages } from "./messages.ts";
import { repositories } from "./repositories.ts";

const PRESENT: Admission<Record<string, never>> = allow({});
const NOT_HERE: Admission<never> = deny("jj: not present in this session", messages.message("notPresent"));
const NOT_A_PERSON: Admission<never> = deny("jj: people only", messages.message("peopleOnly"));

export default defineFacet((host) => {
	host.serve(
		Repo,
		({ session }, principal, _admitted, self) => {
			const caller = callerOfPrincipal(principal);
			const things = self.get(Things, {});
			const keep = self.registry(MachineConnections);
			type Ctx = Parameters<typeof placeReachNow>[3];
			/** The machine and the folder there, the caller's reach read anew at each call; no folder where there is none. */
			const reached = async (at: LocationInput, ctx: Ctx) => {
				const reach = await placeReachNow(things, { workspace: session, machine: at.machine }, caller, ctx);
				if (reach.kind === "none") throw forbidden(reach.denial.text, { message: reach.denial.message });
				if (reach.kind !== "use") throw forbidden("jj: needs Use", { message: messages.message("needsUse") });
				const unreachable = (why: unknown) =>
					invalid("args", `jj: machine ${at.machine}: ${String(why)}`, {
						message: messages.message("unreachable"),
					});
				const on = await reachMachine(things, keep.value, session, at.machine, ctx).catch((error: unknown) => {
					ctx.abortSignal?.throwIfAborted();
					throw unreachable(error);
				});
				if (on === undefined) throw unreachable("unknown");
				const folder = await placedFolder(on.env, at.folder, ctx);
				return { env: on.env, folder: folder.ok ? folder.value : undefined };
			};
			/** As `reached`, with the root of the repository holding the folder; none outside any. */
			const find = async (at: LocationInput, ctx: Ctx) => {
				const { env, folder } = await reached(at, ctx);
				if (folder === undefined) return undefined;
				const root = await rootOf(env, folder, ctx);
				return root === undefined ? undefined : { env, root };
			};
			const must = async (at: LocationInput, ctx: Ctx) => {
				const found = await find(at, ctx);
				if (found === undefined)
					throw invalid("args", `jj: ${at.folder} is in no repository`, {
						message: messages.message("noRepository", at.folder),
					});
				return found;
			};
			return {
				graph: async ({ at }, ctx) => {
					const found = await find(at, ctx);
					return found === undefined ? null : readGraph(found.env, found.root, ctx);
				},
				repositories: async ({ at, shown }, ctx) => {
					const { env, folder } = await reached(at, ctx);
					return repositories(env, folder, shown, ctx);
				},
				files: async ({ at, commit }, ctx) => {
					const { env, root } = await must(at, ctx);
					return readFiles(env, root, commit, ctx);
				},
				patch: async ({ at, commit, path, previous }, ctx) => {
					const { env, root } = await must(at, ctx);
					return readPatch(env, root, commit, { path, previous }, ctx);
				},
				run: async ({ at, operation }, ctx) => {
					const { env, root } = await must(at, ctx);
					return operate(env, root, operation, ctx);
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				const answers = givesTo(self, session, callerOfPrincipal(principal));
				return self.derive([answers], ([given]) =>
					principal.kind !== "person" ? NOT_A_PERSON : Object.hasOwn(given, session) ? PRESENT : NOT_HERE,
				);
			},
		},
	);
});
