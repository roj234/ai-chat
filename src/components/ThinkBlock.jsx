import {$cleanup, $computed, $state, $update, unconscious} from "unconscious";
import {createMarkdownWidget} from "../markdown/markdown.js";
import {EditWidget} from "./EditWidget.jsx";
import {config, STREAM_SIGNAL, updateMessageUI} from "../states.js";
import {JsonEditor} from "./JsonEditor.jsx";
import {extractReasoningTextFromDetails} from "../protocols/common.js";
import './ThinkBlock.css';

const reasoningFormatNames = {
	r: "reason",
	rc: "reasoning_content",
	mthink: "纯文本<think>",
	mthinking: "纯文本<thinking>",
};

/**
 *
 * @param {AiChat.Thinking} props.think
 * @param {AiChat.AssistantMessage} props.message
 * @param {boolean} props.edit
 * @return {JSX.Element|null}
 */
export function ThinkBlock(props) {
	const {think, message, edit} = props;

	const setup = () => {
		if (edit) {
			const arr = [];
			const details = message?.reasoning_details;
			if (details) {
				if (details.length === 1 && details[0].type === "reasoning.text" && details[0].format === "unknown") {
					arr.push(<EditWidget value={details[0].text} onChange={(value) => details[0].text = value}/>);
				} else {
					arr.push(<JsonEditor value={details} onChange={(text, obj, err) => {
						!err && (message.reasoning_details = obj);
					}}/>);
				}
			} else {
				const {content, format} = think;
				arr.push(message.type ? <div style="font-size:14px">仅能通过编辑 JSON 删除或排序</div> : <div style={"font-size:14px"}>格式&nbsp;&nbsp;<select onChange={({target}) => {
					const fmt = target.selectedOptions[0].value;
					if (!fmt) {
						delete message.think;
						$update(updateMessageUI);
						return;
					}
					think.format = fmt;
				}}>
					{Object.entries(reasoningFormatNames).map(([k, v]) => <option value={k} selected={format === k}>{v}</option>)}
					<option value="">[删除思考块]</option>
				</select></div>);
				arr.push(<EditWidget value={content} onChange={(value) => think.content = value}/>);
			}

			dom.append(<div className="row -edit">{arr}</div>);
		} else {
			dom.append(createMarkdownWidget(() => {
				let content = think.content;
				if (!content) {
					const details = message?.reasoning_details;
					if (!details) content = '*无文本，也许是API格式问题？*';
					else content = extractReasoningTextFromDetails(details) || '*无可见文本，但存在加密数据块，点击编辑以查看*';
				}
				return content;
			}, {
				allowedTags: [],
				noFrame: true,
				signal: think[STREAM_SIGNAL]
			}));
		}

		dom.append(<CollapseButton/>);
	}

	const dep = message && message.partial && !message.content?.length ? [think[STREAM_SIGNAL] ??= $state(1)] : [];
	const dom = (
		<details className='think' class:shimmer={$computed(() => !!think.start, dep)} onToggle.once={setup}>
			<summary className="-h" title='展开思考过程'>
				<span className="-status">{edit ? "编辑思维链" + (message.reasoning_details ? " [结构化，可能加密]" : '') : think.title || $computed(() => {
					let duration = think.duration;
					if (null == duration) return "已完成思考";

					if ("start" in think) duration += Date.now() - think.start;
					return "已思考 " + Math.round(duration / 1000) + " 秒";
				}, dep)}</span>
				{!edit && config.showThinkingPreview ? <span className="-preview" aria-hidden="true">{$computed(() => (
					think.content && unconscious(think.content).slice(-200).replace(/\s+/g, ' ')
				), dep)}</span> : null}
			</summary>
		</details>
	);

	return dom;
}

/**
 *
 * @param {import("unconscious").Renderable} props.title
 * @param {string} props.text
 * @param {Partial<AiChat.MarkdownRendererOptions>} props.options
 * @return {JSX.Element|null}
 */
export function CollapsedMarkdown(props) {
	const {title, options = {}} = props;
	const content = props.content;
	const setup = () => {
		dom.append(content ?? createMarkdownWidget(() => props.text, options));
		dom.append(<CollapseButton/>);
	}
	const dom = <details className='think' onToggle.once={setup}>
		<summary className="-h" title={title}><span className="-status">{title}</span></summary>
	</details>;
	if (content) $cleanup(dom, () => content.remove());
	return dom;
}

export const CollapseButton = () => <button className="collapse ri-collapse-vertical-line ghost" title="收起"
	onClick={({target}) => {target.closest("details").open = false;
}} />;