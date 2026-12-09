import {$state, $update, $watch, debugSymbol, unconscious} from "unconscious";
import {inputText} from "/src/states.js";
import {getToolParameters} from "/src/toolset.js";
import {markMessageDirty} from "/src/database.js";
import {renderMarkdownToElement} from "../../src/markdown/markdown.js";

const USER_PREFIX = "User choice:\n";
const STATE = debugSymbol("state");
const getContent = response => response.content?.slice(response.content.startsWith(USER_PREFIX) ? USER_PREFIX.length : 0);

const userDidNotAnswer = 'User did not answer';
/**
 *
 * @type {AiChat.FunctionTool<{data: {title: string, options: string[]}}>}
 * @private
 */
export const AskUser = {
	name: "AskUser",
	description: "Ask the user to choose from suggested options or provide a custom answer."
		+" Use when the next step requires user decision, clarification, or interactive branching."
		+" Call this tool in parallel to ask multiple questions."
	,
	requireUI: true,
	parameters: {
		type: "object",
		properties: {
			question: { type: "string", description: "Short question shown to the user.", },
			options: {
				type: "array",
				description: "Suggest choices that user can pick from.",
				minItems: 1,
				maxItems: 6,
				items: {
					type: "string",
					description: "A concise label or explanation (allow markdown)."
				}
			},
			placeholder: { type: "string", default: 'Input your choice' },
			multiple: { type: "boolean", default: false, description: 'Allow the user to select multiple options.' }
		},
		required: ["question", "options"]
	},

	interactive: true,
	title(tc, ctx) {
		const par = getToolParameters(ctx, tc);
		return <div className={'rp-choice-label'}>✦ {par.question}</div>;
	},
	script() {
		return userDidNotAnswer;
	},
	keyFunc(keys, response, frozen) {
		const state = response[STATE];
		if (state) state.value = getContent(response);
		keys.push(frozen);
	},
	renderer(response, frozen, tc, message) {
		const content = $state(getContent(response));
		if (frozen) {
			if (!unconscious(content)) return;
			return <div className={"rp-choice"}>
				{renderMarkdownToElement(<button className="selected" style={"white-space:pre-line"} title={"已选择"} disabled></button>, content)}
			</div>;
		}
		response[STATE] = content;

		$watch(content, () => {
			const value = unconscious(content).trim();
			response.success = true;
			response.content = value ? USER_PREFIX + value : userDidNotAnswer;
			markMessageDirty(message);
			$update(inputText);
		}, false);
		let ta;

		const arg = getToolParameters(response, tc);
		let isSelected, toggle;
		if (arg.multiple) {
			const selection = $state([]);
			$watch(content, () => {
				const value = unconscious(content) || '';
				selection.value = value.trimStart().split('\n');
			});
			$watch(selection, () => {
				content.value = selection.join('\n');
			}, false);

			isSelected = opt => unconscious(selection).includes(opt);
			toggle = opt => {
				const x = selection.indexOf(opt);
				if (x >= 0) selection.splice(x, 1);
				else selection.push(opt);
			}
		} else {
			isSelected = opt => unconscious(content) === opt;
			toggle = opt => content.value = opt;
		}

		return <div className={"rp-choice"}>
			{arg.options.map((opt, i) => (
				renderMarkdownToElement(<button class:selected={() => isSelected(opt)} onClick={() => toggle(opt)} />, opt)
			))}

			<div className="input">
				<textarea
					placeholder={arg.placeholder || "召唤邪神"}
					ref={ta}
					rows="8"
					onInput={() => content.value = ta.value}
					value={content}
				/>
			</div>
		</div>;
	}
};

