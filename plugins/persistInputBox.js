import {conversations, EVENT_BUS, inputText, onConversationSwitchTo, selectedConversation} from "/src/states.js";
import {$store, $watch, unconscious} from "unconscious";

const inputTextObj = $store("inputText", {}, {persist: true});

$watch(inputText, () => {
	const conv = unconscious(selectedConversation);
	const id = conv?.id;
	if (typeof id === 'number') {
		const input = unconscious(inputText);
		if (input) inputTextObj[id] = input;
		else delete inputTextObj[id];
	}
}, false);

onConversationSwitchTo((conv) => {
	const id = conv.id;
	if (typeof id === 'number') {
		inputText.value = inputTextObj[id] || '';
	}
});

EVENT_BUS.on('loaded', () => {
	const ids = new Set(Object.keys(unconscious(inputTextObj)));
	conversations.forEach(c => ids.delete(String(c.id)));
	for (const id of ids) delete inputTextObj[id];
});