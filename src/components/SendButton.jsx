import {
	abortCompletion,
	finishReasonOf,
	inputText,
	isAssistantMessage,
	MessageRoles,
	messages,
	selectedConversation,
	updateConversationUI,
	updateMessageUI
} from "../states.js";
import {$computed, $derived, $state, $watch, $watchWithCleanup, unconscious} from "unconscious";
import {getToolInteractiveLevel, TOOL_IS_RUNNING} from "../toolset.js";

import "./ContextUsage.css";
import {getContextStrokeColor} from "./contextColor.ts";
import {DI, DID_SEND_BUTTON} from "../hooks.js";
import {deniesAppend} from "../inject-message.js";
import {currentCombinedConfig} from "../presets.js";
import {immutableObjectMap} from "@roj234/shared/objects";

const x = ["发送", "中止", "继续", "重试", "执行工具", "取消中"];
const y = ["ri-send-plane-fill", "ri-square-fill", "ri-play-large-fill", "ri-loop-right-line", "ri-function-ai-line", "ri-square-fill spin"];
const stateMap = immutableObjectMap({
	//stop: 0,
	interrupt: 2,
	length: 2,
	error: 3,
	tool_calls: 4
});

export function ContextRing(sendBtn) {
	const SIZE = 30 + 4 + 4;
	const RADIUS = 15 + 2;
	const CIRCUMFERENCE = 2 * Math.PI * RADIUS; // ≈ 502.65
	let bar, tooltipDiv;
	const usageText = $state("");
	const root = <div className="ring-progress" style="width:30px;height:30px">
		{sendBtn}
		<span className="tooltip" ref={tooltipDiv}>上下文: {usageText}</span>
		<svg width={SIZE} height={SIZE}>
			<circle className="-track" cx={SIZE / 2} cy={SIZE / 2} r={RADIUS}/>
			<circle className="-bar" cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} ref={bar}/>
		</svg>
	</div>;

	bar.style.strokeDasharray = CIRCUMFERENCE;
	const max = $derived(currentCombinedConfig.maxContext);
	const used = $computed(() => selectedConversation.contextUsage, [updateConversationUI, selectedConversation]);
	$watchWithCleanup([used, max], () => {
		let pct = unconscious(used) / unconscious(max);
		const b = isFinite(pct);

		tooltipDiv.style.display = !pct ? 'none' : '';
		usageText.value = (b ? (pct * 100).toFixed(2) + "%\n" : "") + `${unconscious(used)} / ${unconscious(max)}`;

		if (!b) pct = 0;
		if (pct > 1) pct = 1;

		bar.style.strokeDashoffset = CIRCUMFERENCE * (1 - (pct || 0));
		bar.style.stroke = getContextStrokeColor(pct);
	});
	return root;
}

/**
 * @param {import("unconscious").Reactive<OpenAI.ContentPart[]>} attachments
 * @param {function(Event): void} submitInput
 * @return {JSX.Element}
 */
export const createSendButton = (attachments, submitInput) => {
	const sendBtn = DI[DID_SEND_BUTTON] = <button onClick={submitInput} />;

	/** @param {number} state */
	const setIcon = state => {
		sendBtn.className = y[state]+" btn primary";
		sendBtn.title = x[state];
	};

	const checkAuxActions = () => {
		const last = messages.at(-1);

		const text = unconscious(inputText);
		if (text) return deniesAppend(last) ? null : setIcon(0);

		const value = unconscious(abortCompletion);
		setIcon(value ? value.signal.aborted ? 5 : 1 : 0);
		if (value) return !value.signal.aborted;

		if (!last) return false;

		if (selectedConversation.resumeId) {
			setIcon(2);
			return true;
		}

		if (isAssistantMessage(last)) {
			let state = stateMap[finishReasonOf(last)];

			const internalErrorId = last.error?.name;
			if (internalErrorId?.endsWith('_limit')) {
				setIcon(3);
				return false;
			}

			const tc = last.tool_calls;
			if (state == null) {
				// 手动构造消息
				if (tc?.length) state = 4;
			}
			if (!state) return false;
			setIcon(state);

			if (state === 4) {
				const conv = unconscious(selectedConversation);
				for (let i = 0; i < tc.length; i++) {
					const response = tc[i].result;
					if (!response) return 0;
					if (getToolInteractiveLevel(response, tc[i], conv) && !response.content && !response[TOOL_IS_RUNNING])
						return response.content == null ? null : false;
				}
			}

			return true;
		}

		return last.role === "user" || MessageRoles[last.role]?.role === 'user';
	};

	$watch([messages, abortCompletion, attachments, inputText, updateMessageUI], () => {
		const action = checkAuxActions();
		sendBtn.disabled = action === null || (!action && !inputText.trim() && !attachments.length);
	});
	return ContextRing(sendBtn);
};