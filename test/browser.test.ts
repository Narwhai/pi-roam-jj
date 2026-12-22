// The pane in a real Pi of its own, beside a session working in a temporary jj repository. JJ_SHOT=<path> keeps pictures.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { chromium } from "playwright";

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

it("shows the graph and a diff, and works on commits", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-jj-web-")));
	const pi = (...args: string[]) => execFileSync("pi-roam", ["--dir", join(dir, "pi"), ...args], { encoding: "utf8" });
	const repo = join(dir, "example");
	mkdirSync(repo);
	const jj = (...args: string[]) =>
		execFileSync("jj", ["--quiet", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	jj("git", "init", ".");
	writeFileSync(
		join(repo, "app.ts"),
		"export const size = 1;\n\nexport function area(width: number) {\n\treturn width;\n}\n",
	);
	jj("commit", "-m", "Add the app");
	writeFileSync(join(repo, "notes.md"), "# Notes\n");
	jj("commit", "-m", "Add notes");
	jj("bookmark", "create", "notes", "-r", "@-");
	jj("new", 'description("Add the app*")', "-m", "Square the area");
	writeFileSync(
		join(repo, "app.ts"),
		"export const size = 2;\n\nexport function area(width: number) {\n\treturn width * width;\n}\n",
	);
	jj("new", 'description("Square*")', 'description("Add notes*")', "-m", "Merge both");
	const browser = await chromium.launch();
	try {
		const link = pi("start", "--port", "0").match(/https?:\/\/\S+/)?.[0];
		assert.ok(link);
		pi("plugin", "install", process.cwd(), "--yes");
		pi("plugin", "install", seed(dir, repo), "--yes");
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
			pane.locator('[data-jj-commit][aria-current="true"]', { hasText: title }).waitFor();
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

			await shown("Merge both");
			await pane.getByText("No changes in this commit.").waitFor();
			await commit("Square the area").click();
			await pane.locator('[data-jj-file="app.ts"] mark', { hasText: "2" }).waitFor();
			await pane.locator('[data-jj-file="app.ts"] [data-sign="+"] span[style]').first().waitFor();
			await shot("wide");

			const description = pane.getByRole("textbox", { name: "Description" });
			await description.fill("Square the area\n\nIt was a line.");
			await description.press("Control+Enter");
			await button("Save description").waitFor({ state: "detached" });
			assert.equal(
				jj("log", "--no-graph", "-r", 'description("Square*")', "-T", "description"),
				"Square the area\n\nIt was a line.\n",
			);

			await button("Bookmarks…").click();
			await pane.getByRole("textbox", { name: "New bookmark here" }).fill("square");
			await button("Create").click();
			await commit("Square the area").getByText("square", { exact: true }).waitFor();
			await button("Move here").click();
			await button("Move anyway").click();
			await commit("Square the area").getByText("notes", { exact: true }).waitFor();
			await shot("bookmarks");

			await button("Undo").click();
			await pane.getByText(/Undo “point bookmark/).waitFor();
			await button("Undo").click();
			await commit("Add notes").getByText("notes", { exact: true }).waitFor();

			await button("Bookmarks…").click();
			await button("Squash…").click();
			await shot("squash");
			await button("Squash").click();
			await shown("Add the app");
			await commit("Square the area").waitFor({ state: "detached" });
			assert.match(jj("file", "show", "-r", 'description("Add the app*")', "app.ts"), /width \* width/);

			await button("New").click();
			await shown("(no description set)");
			writeFileSync(join(repo, "late.txt"), "late\n");
			await button("Refresh").click();
			await pane.locator('[data-jj-file="late.txt"]').waitFor();
			assert.ok(await button("Undo").isDisabled());
			await button("Abandon…").click();
			await button("Abandon").click();
			await pane.locator('[data-jj-file="late.txt"]').waitFor({ state: "detached" });

			await page.setViewportSize({ width: 390, height: 800 });
			await commit("Add the app").click();
			await pane.locator('[data-jj-file="app.ts"]').waitFor();
			await shot("phone");
			assert.ok(await pane.evaluate((element) => element.scrollWidth <= element.clientWidth));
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
});
