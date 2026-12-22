// The pane in a real Pi of its own, beside a session working in a folder. JJ_SHOT=<path> keeps pictures.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";

/** An app with one button: makes a project on `folder` and a session in it, then says the session's address. */
function seed(dir: string, folder: string): string {
	const made = join(dir, "seed");
	mkdirSync(made);
	const manifest = { name: "test.seed", title: "Seed", description: "A session", version: "0.1.0" };
	writeFileSync(join(made, "plugin.json"), JSON.stringify({ ...manifest, requires: ["pi.coding", "pi.sessions"] }));
	writeFileSync(
		join(made, "web.tsx"),
		`
import { defineFacet, PI_WORKSPACE, Translations } from "@earendil-works/pi-roam/v1";
import { AppsIcon, appView, plugin, useAction, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useState } from "react";
const seed = plugin("test.seed"), messages = seed.messages({ en: { name: "Seed" } });
function Page() {
	const [place, setPlace] = useState(null);
	const [path, setPath] = useState([]);
	const hold = useWorkspace(place ?? PI_WORKSPACE, ["info"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const make = held?.can.make;
	const action = useAction(held);
	return <>
		<button disabled={!make} onClick={() => action.run(async (ctx) => {
			const here = held.data.info.workspace;
			const made = place === null
				? await make.makeWorkspace({ kind: Project.name, name: "Example", input: { folder: ${JSON.stringify(folder)} } }, ctx)
				: await make.makeWorkspace({ kind: SessionWorkspace.name, name: "Work", input: {} }, ctx);
			setPath([...path, here, ...(place === null ? [] : [made.workspace])]);
			setPlace(made.workspace);
		})}>Make</button>
		<output>{action.error ?? path.join("/")}</output>
	</>;
}
export default defineFacet((host, self) => {
	appView(self, { id: seed.app("app"), title: messages.message("name"), component: Page, icon: AppsIcon });
	self.contribute(Translations, messages.translations);
});
`,
	);
	return made;
}

export type Pane = {
	readonly page: Page;
	readonly pane: Locator;
	readonly button: (name: string) => Locator;
	readonly commit: (title: string) => Locator;
	/** Waits until the commit is the one picked. */
	readonly shown: (title: string) => Promise<void>;
	readonly shot: (name: string) => Promise<unknown> | undefined;
};

/** Runs `use` on the pane of a session working in `folder`; `dir`, a temporary folder, goes with its Pi afterwards. */
export async function withPane(dir: string, folder: string, use: (pane: Pane) => Promise<void>): Promise<void> {
	const pi = (...args: string[]) => execFileSync("pi-roam", ["--dir", join(dir, "pi"), ...args], { encoding: "utf8" });
	const browser = await chromium.launch();
	try {
		const link = pi("start", "--port", "0").match(/https?:\/\/\S+/)?.[0];
		assert.ok(link);
		pi("plugin", "install", process.cwd(), "--yes");
		pi("plugin", "install", seed(dir, folder), "--yes");
		const page = await browser.newPage({
			colorScheme: "dark",
			locale: "en-US",
			viewport: { width: 1500, height: 950 },
		});
		page.setDefaultTimeout(8000);
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		page.on("console", (said) => {
			if (said.type() === "error" && said.text().includes("Content Security Policy")) errors.push(said.text());
		});
		const pane = page.locator("[data-jj-pane]");
		const button = (name: string) => pane.getByRole("button", { name, exact: true });
		const commit = (title: string) => pane.locator("[data-jj-commit]").filter({ hasText: title });
		const shot = (name: string) =>
			process.env.JJ_SHOT ? page.screenshot({ path: `${process.env.JJ_SHOT}-${name}.png` }) : undefined;
		const shown = (title: string) =>
			pane.locator('[data-jj-commit][aria-selected="true"]', { hasText: title }).waitFor();
		try {
			await page.goto(link);
			await page.waitForFunction(() => !location.hash);
			await page.goto(new URL("/?app=test.seed.app", link).href);
			const make = page.getByRole("button", { name: "Make", exact: true });
			await make.click();
			await page.locator("output", { hasText: /^[^/]+$/ }).waitFor();
			await make.click();
			const place = await page.locator("output", { hasText: /\/.*\// }).innerText();
			await page.goto(new URL(`/w/${place}/-/~side/roman.jj.pane`, link).href);

			await use({ page, pane, button, commit, shown, shot });
			assert.deepEqual(errors, []);
		} catch (error) {
			await shot("failed");
			console.log((await page.locator("body").innerText()).slice(0, 2000), errors);
			throw error;
		}
	} finally {
		await browser.close();
		try {
			pi("stop");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
}
