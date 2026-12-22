import { checkValue, defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CallSplitIcon, plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
import { JjPane } from "./pane.tsx";

const token = plugin("roman.jj").sidePart<ConversationKey | undefined>("pane");

/** The pane's piece of the address: the conversation whose repository it shows; none is the view's own. */
const route: RouteShape<ConversationKey | undefined> = {
	parse: ([conversation, ...inner]) => {
		if (conversation === undefined) return { value: undefined, inner: [] };
		if (checkValue(ConversationKey, conversation) !== undefined) return undefined;
		return { value: conversation as ConversationKey, inner };
	},
	format: (conversation) => (conversation === undefined ? [] : [conversation]),
};

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token,
			title: messages.message("title"),
			icon: CallSplitIcon,
			component: JjPane,
			route,
			keepMounted: true,
		}),
	]);
});
