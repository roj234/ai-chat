import {$derived, $state, $store, $update, $watch, debugSymbol, unconscious} from 'unconscious';
import {EventBus} from "./utils/EventBus.js";
import {LRUCache} from "@roj234/lru-cache";

export const PAGE_TITLE = document.title;

export const EVENT_BUS = new EventBus();

const createMediaState = (query, change) => {
	const mediaQuery = matchMedia(query);
	const cb = () => change(mediaQuery.matches);
	mediaQuery.onchange = cb;
	cb();
};

/**
 * @type {boolean}
 */
export let auxSmallScreen = IS_ANDROID_BUILD, auxMainlyTouch, auxKeyboardOnly;
if (!IS_ANDROID_BUILD) createMediaState('(max-width: 768px)', (v) => auxSmallScreen = v);
createMediaState('(pointer: coarse)', (v) => auxMainlyTouch = v);
createMediaState('(any-pointer: none)', (v) => auxKeyboardOnly = v);

/**
 *
 * @type {{
 * completionTemplate: function(OpenAI.Message[]): string,
 * }}
 */
export const state = {};


export const MessageCopyHandler = debugSymbol("MessageCopy");

/**
 * @type {Record<string, AiChat.DnD.CustomMessageRole>}
 */
export const MessageRoles = {};
export const EditableMessageRoles = new Set(["system", "user", "assistant"]);

/**
 * @param {string} role
 * @return {boolean}
 */
export const isUserMessage = ({role}) => role === 'user' || MessageRoles[role]?.role === 'user';
/**
 * @param {string} role
 * @return {boolean}
 */
export const isAssistantMessage = ({role}) => role === 'assistant' || MessageRoles[role]?.role === 'assistant';

export const inputText = $state("");


/**
 * @type {import("unconscious").Reactive<AiChat.Preset>}
 */
export const config = $store("config", {
	modalities: [],
	allowHTMLTags: ["basic"],
}, {persist: true});

/**
 * @type {import("unconscious").Reactive<AiChat.Message[]>}
 */
export const messages = $state([]);
/**
 * @type {import("unconscious").Reactive<AiChat.Conversation>}
 */
export const selectedConversation = $state(null);

const conversationLoadedCallbacks = [];
const conversationBeforeunloadCallbacks = [];

/**
 * @param {function(AiChat.Conversation, string[], AiChat.Message[]): void | Promise<void>} callback
 */
export const onConversationLoaded = callback => EVENT_BUS.on('convLoad', callback);

/**
 * @param {function(AiChat.Conversation, AiChat.Message[]): void} callback
 */
export const onConversationSwitchTo = callback => conversationLoadedCallbacks.push(callback);
/**
 * @param {function(AiChat.Conversation): void} callback
 */
export const onConversationSwitchOut = callback => conversationBeforeunloadCallbacks.push(callback);

let prevConversation;
$watch(selectedConversation, () => {
	if (selectedConversation.ready) {
		const conv = unconscious(selectedConversation);
		if (conv.id !== prevConversation?.id) {
			prevConversation = conv;
			const msg = unconscious(messages);
			for (const cb of conversationLoadedCallbacks) cb(conv, msg);
		}
	} else if (prevConversation) {
		for (const cb of conversationBeforeunloadCallbacks) cb(prevConversation);
		prevConversation = null;
	}
}, false);


/**
 * @type {import("unconscious").Reactive<AiChat.Conversation[]>}
 */
export const conversations = $state();

export const resetConversation = () => {
	selectedConversation.value = null;
	messages.value = [];
};

export const ensureConversation = async () => {
	if (null == unconscious(selectedConversation)) {
		// 创建新对话
		const conv = {
			title: "",
			time: Date.now(),
			ready: true
		};

		if (config.temporaryChat) {
			conv.id = "temporary-"+Date.now();
			conv.title = "临时对话";
			conv.temporary = true;
		}

		selectedConversation.value = conv;

		await EVENT_BUS.post(['convNew'], conv, unconscious(messages));
	}
};

export const switchToConversation = (conv) => {
	if (unconscious(selectedConversation) === conv) return;

	const state = runningConversations.get(conv.id);
	if (state) messages.value = unconscious(state.messages);
	conv.ready = !!state;
	selectedConversation.value = conv;
};

const fastLookup = new LRUCache(32);

EVENT_BUS.on('convDel', (data, path) => {
	fastLookup.delete(path[1]);
});

EVENT_BUS.on('syncBegin', () => fastLookup.clear());

/**
 * @param {number} id
 * @return {AiChat.Conversation | null}
 */
export const findConversation = (id) => {
	let conv = unconscious(selectedConversation);
	if (conv?.id !== id) {
		conv = fastLookup.get(id);
		if (conv == null) {
			conv = unconscious(conversations).find(item => item.id === id);
			if (conv != null) fastLookup.set(id, conv);
		}
	}
	return conv;
};

/**
 *
 * @type {import("unconscious").Reactive<boolean>}
 */
export const lastScrollDirectionIsUp = $state();

/**
 *
 * @type {import("unconscious").Reactive<AbortController>}
 */
export const abortCompletion = $state();

/**
 *
 * @type {Map<number, {
 *     abort: AbortController,
 *     conversation: AiChat.Conversation,
 *     messages: AiChat.Message[]
 * }>}
 */
export const runningConversations = new Map;

$watch(selectedConversation, () => {
	abortCompletion.value = unconscious(runningConversations.get(selectedConversation.id)?.abort);
});

let nativeTheme;
{
	const root = document.querySelector(":root");
	const colorSchemeQuery = matchMedia('(prefers-color-scheme: dark)');
	const cb = () => {
		nativeTheme = colorSchemeQuery.matches ? 'dark' : 'light';
		root.setAttribute("data-theme", config.theme || nativeTheme);
	};
	$watch($derived(config.theme), cb);
	colorSchemeQuery.onchange = cb;
}

/**
 * @return {'light' | 'dark'}
 */
export const getCurrentTheme = () => config.theme || nativeTheme;

export const PROGRESS_KIND = debugSymbol("ProgressType");
export const PROGRESS_VALUE = debugSymbol("ProgressValue");
export const LOG_CACHE = debugSymbol("BillingLog");

export const BRANCH_MANAGER = debugSymbol("BranchManager");
export const LOCKED = debugSymbol("ServerLocked");
export const CURRENT_EDITING = debugSymbol("EditingNow");

/** @param {AiChat.Conversation} conv */
export const updateMessageIf = (conv) => {
	if (unconscious(selectedConversation) === conv)
		$update(updateMessageUI);
};

export const updateConversationListUI = $state();
/** @deprecated */
export const updateConversationUI = $state();
export const updateMessageUI = $state();

export const CONFIG_VERSION = debugSymbol("ConfigVersion");

export const PP_UNATTENDED = 0, PP_AUTO = 1, PP_SUPERVISED = 2, PP_INTERACTIVE = 3;

export const VID_DATABASE_PROMISE = -2, VID_ASSISTANT_GENERATING = -3, VID_FAKE_LAST_USER = -4;

/**
 * @type {JSX.Element[]}
 */
export const CUSTOM_CONTROLS = [];