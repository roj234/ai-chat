import {CollapsedMarkdown, ThinkBlock} from "./ThinkBlock.jsx";
import {ToolCallCard} from "./ToolCallCard.jsx";
import {
	$cleanup,
	$computed,
	$foreach,
	$state,
	$unwatch,
	$update,
	$watch,
	AppendObserver,
	debugSymbol,
	hasListener,
	ref,
	unconscious
} from "unconscious";
import {formatDate, formatSize, prettyTime} from "unconscious/common/Utils.js";
import {copyCodeEventHandler, createMarkdownWidget, renderMarkdownToString} from "../markdown/markdown.js";
import {
	abortCompletion,
	auxKeyboardOnly,
	auxMainlyTouch,
	auxSmallScreen,
	config,
	CURRENT_EDITING,
	EditableMessageRoles,
	EVENT_BUS,
	finishReasonOf,
	lastScrollDirectionIsUp,
	LOG_CACHE,
	MessageCopyHandler,
	MessageRoles,
	messages,
	PP_UNATTENDED,
	PROGRESS_KIND,
	PROGRESS_VALUE,
	selectedConversation,
	STREAM_SIGNAL,
	updateMessageUI
} from "../states.js";
import {submitUserChatMessage} from "../api-request.js";
import {
	BlobImage,
	copyWithAnimation,
	downloadFile,
	errorBlock,
	getRandomString,
	getTextContent,
	onReuse_Callback,
	ReuseDelegator
} from "../utils/utils.js";
import {callCreateAudioPlayer, callPreviewImage} from "../utils/preview-bridge.js";
import {describeMessageError, ERROR_ACTION_RETRY} from "./message-error.js";
import "./MessageList.css";
import "./TimelineDivider.css";
import {
	createToolNameLookup,
	getToolName,
	getToolParameters,
	TOOL_IS_RUNNING,
	toolScriptRegistry,
	undoToolCalls
} from "../toolset.js";
import {getImmediateMessages, markMessageDirty} from "../database.js";
import {NestedMap} from "unconscious/common/NestedMap.js";
import {cloneMessage, enableBranches, switchBranch} from "../utils/BranchManager.js";
import {PINNED, VirtualList} from "unconscious/common/VirtualList.js";
import {EditWidget} from "./EditWidget.jsx";

import {openMenu, openModal, showToast} from "./Layer.js";
import {ToolCallEditor} from "./ToolCallEditor.jsx";
import {StatusPill} from "./StatusPill.jsx";
import {UsageBlock} from "./UsageBlock.jsx";
import {decodeObjects, encodeObjects} from "../utils/serialization.js";
import {inspect} from "@roj234/util-inspect";
import {formatDuration} from "/common/pure-utils.js";
import {AUDIO_MIMES, IMAGE_MIMES, TEXT_MIMES} from "./UserInputComposer.jsx";
import {openJsonEditor} from "./JsonEditor.jsx";
import {createWaveNav} from "./WaveNav.jsx";

const isEditing = message => (selectedConversation[CURRENT_EDITING] === message);

/** 组合工具调用：某一组的展开状态，存放在该组第一条消息上 */
const CTC_GROUP_OPEN = debugSymbol("ToolGroupOpen");
/** 状态行/分组行当前绑定的 chunk（用于定时刷新） */
const LATEST_OBJ = debugSymbol("ChunkData");

/**
 * 把毫秒渲染成 “12 秒” / “01:20”
 * @param {number} ms
 * @return {string}
 */
const formatElapsed = ms => formatDuration(ms / 1000);

/**
 *
 * @param {File} blob
 * @param {string} className
 * @param {(File) => void} [changer]
 * @param {string} [kind]
 * @return {JSX.Element}
 */
const createBlobDisplay = (blob, className, changer, kind) => {
	const deleted = blob.size <= 0;
	return <div className={"text-attachment"+(deleted ? " deleted" : "")}>
		<div className="attach-header">
			<i className={className}></i>
			<span className="ellipsis">{() => blob.name || "文件"}</span>
			{!deleted && <span className="attach-meta ellipsis">{() => formatSize(blob.size)}, {() => prettyTime(blob.lastModified)}上传</span>}
		</div>
		{changer
			? <label className="btn" onClick={e => e.stopPropagation()}><i className="ri-edit-2-line"></i> 替换 <input type="file" hidden={true} accept={kind} onChange={e => {
				changer(e.target.files[0]);
			}}/></label>
			: <button className="btn" disabled={deleted} onClick={() => downloadFile(blob)}>
				<i className="ri-download-line"></i> 下载
			</button>
		}
	</div>
};
// region AiChat.ResponseContentPart[] 的生成和渲染函数
/**
 *
 * @param {AiChat.MessageListItem} m
 * @return {AppendObserver}
 */
const chunkRenderer = m => {
	const currentKeys = new NestedMap();
	m.k = new WeakRef(currentKeys);

	return $foreach(m.content, (item) => {
		switch (item.type) {
			default: {
				if (item.type !== 'error') return errorBlock(item, "未知的消息块");

				const {title, detail = '', action} = item;
				const block = errorBlock(detail, title);
				if (action) block.firstElementChild.append(
					<button className="btn -continue-btn"
							onClick.once={() => submitUserChatMessage(true, null, true)}
					>{action === ERROR_ACTION_RETRY ? '重试' : '继续'}</button>
				);
				return block;
			}
			case "html":
				let element = item.html;
				if (typeof element === "function") element = element();
				return typeof element === "string" ? <div dangerouslySetInnerHTML={item.html} /> : element;
			case "progress":return <StatusPill {...item} />;
			case "tools_header": {
				const icon = <i aria-hidden />;
				const label = <span />;
				const elapsed = <span className="text" />;
				const node = <div className="timeline-divider">
					<button onClick={() => {
						const data = node[LATEST_OBJ];
						data.openKey[CTC_GROUP_OPEN] ^= 1;
						$update(updateMessageUI);
					}}>{icon}{label}{elapsed}</button>
				</div>;

				const paint = () => {
					const data = node[LATEST_OBJ];
					elapsed.textContent = formatElapsed((data.end || Date.now()) - data.start);
				};
				let timer;
				$cleanup(node, () => clearInterval(timer));

				(node[onReuse_Callback] = (node, item) => {
					node[LATEST_OBJ] = item;
					const done = !!item.end;
					if (!done) {
						if (!timer) timer = setInterval(paint, 1000);
					} else {
						if (timer) clearInterval(timer);
						timer = 0;
						paint();
					}
					icon.className = (done ? "ri-checkbox-circle-fill" : "spinner");
					label.textContent = done ? "已完成" : "处理中";
					node.classList.toggle("done", done);

					const open = !!item.openKey[CTC_GROUP_OPEN];
					node.firstElementChild.title = open ? '收起执行过程' : '展开执行过程';
					paint();
				})(node, item);
				return node;
			}
			case "tool_group": {
				const rounds = <span className="text" />;
				const elapsed = <span className="text" />;
				const node = <div className="timeline-divider tool-group">
					<button onClick={() => {
						const data = node[LATEST_OBJ];
						if (data) data.openKey[CTC_GROUP_OPEN] ^= 1;
						$update(updateMessageUI);
					}}>
						<span className="chevron ri-play-large-fill" />用时{elapsed} · {rounds}步
					</button>
				</div>;
				(node[onReuse_Callback] = (node, item) => {
					node[LATEST_OBJ] = item;
					const open = !!item.openKey[CTC_GROUP_OPEN];
					node.classList.toggle("open", open);
					node.firstElementChild.title = open ? '收起执行过程' : '展开执行过程';
					rounds.textContent = item.rounds;
					elapsed.textContent = formatElapsed(item.time);
				})(node, item);
				return node;
			}
			case "input_audio": {
				const src = item.input_audio.data;

				if (isEditing(m.key)) {
					const state = $state(src);
					return createBlobDisplay(state, "ri-file-music-line", blob => {
						state.value = blob;
						item.input_audio.data = blob;

						let name = blob.name;
						name = name.slice(name.lastIndexOf('.')+1);
						item.input_audio.format = name;
					}, AUDIO_MIMES);
				}

				if (src.size < 0) return createBlobDisplay(src, "ri-file-music-line");
				return callCreateAudioPlayer(src);
			}
			case "text": {
				let text = item.text;

				ineditable:
				if (isEditing(m.key)) {
					let assistantKey = item.key;
					if (assistantKey) {
						if (Array.isArray(assistantKey)) {
							text = assistantKey[0].content[assistantKey[1]].text;
						} else if (typeof assistantKey.content === 'string') {
							text = assistantKey.content;
						} else {
							break ineditable;
						}
					}

					const onChange = value => {
						if (Array.isArray(assistantKey)) {
							assistantKey[0].content[assistantKey[1]].text = value;
						} else {
							assistantKey.content = value;
						}
					};
					if (typeof text !== 'string') {
						const state = $state(text);
						return createBlobDisplay(state, "ri-file-text-line", blob => {
							state.value = blob;
							onChange(blob);
						}, TEXT_MIMES);
					}
					return <EditWidget value={text} placeholder={"消息正文 content"} onChange={onChange} />;
				}

				let assistantKey = item.key;
				if (Array.isArray(assistantKey)) assistantKey = assistantKey[0];
				if (typeof text !== 'string') return createBlobDisplay(text, "ri-file-text-line");

				// FIXME List chunks are snapshots; subscribe to the actual part, not its spread copy.
				const source = item.sourcePart ?? item;
				if (assistantKey.partial) source[STREAM_SIGNAL] ??= $state(1);

				const conversation = unconscious(selectedConversation);
				const options = { conversation, signal: source[STREAM_SIGNAL], DSL: conversation?.callback };

				const getText = () => source.text;
				if (config.pausePolicy === PP_UNATTENDED) {
					return <details onToggle.once={e => {
						const self = e.currentTarget;
						if (self.childElementCount === 1)
							self.append(createMarkdownWidget(getText, options));
					}}><summary>已折叠 Markdown</summary></details>;
				}
				return createMarkdownWidget(getText, options);
			}
			case "images":
				if (isEditing(m.key)) {
					return <div>{item.images.map((part, i) => {
						const file = part.image_url.url;

						const state = $state(file);
						const el = createBlobDisplay(state, "ri-file-image-line", blob => {
							state.value = blob;
							part.image_url.url = blob;
						}, IMAGE_MIMES);

						el.addEventListener("click", () => callPreviewImage(file));

						return el;
					})}</div>
				}

				return <div className="gallery">{item.images.map(part => <BlobImage src={part.image_url.url} />)}</div>;
			case "think":
				return <ThinkBlock {...item} edit={isEditing(m.key)}/>;
			case "md":
				return item.show ? createMarkdownWidget(() => item.text, item.options ?? {}) : <CollapsedMarkdown {...item} />;
			case "tool":
				return isEditing(item.message) ? <ToolCallEditor {...item} /> : <ToolCallCard {...item} />;
			case "tool_ui":
				const message = item.message;
				try {
					return toolScriptRegistry[item.name].renderer(item.result, message !== messages.at(-1), item.tool, message);
				} catch (e) {
					return errorBlock(e, "工具UI渲染失败");
				}
			case "usage":
				return UsageBlock(m);
			case "branch":
				return (
					<div className="branch-selector" onClick.delegate{'button'}={({delegateTarget}) => {
						const branchIndex = item.current + parseInt(delegateTarget.dataset.step);
						if (item.callback) item.callback(branchIndex);
						else {
							const conv = unconscious(selectedConversation);
							const bm = getImmediateMessages(conv);
							const old = [...bm];
							bm.switchBranch(bm.parentOf(m.key), branchIndex);
							switchBranch(old, bm, conv);
							$update(messages);
						}
					}}>
						<button data-step="-1" className="ri-play-reverse-fill" title="上一版本" disabled={() => item.current === 0 || unconscious(abortCompletion)}></button>
						<span className="-count">{item.current+1} / {item.total}</span>
						<button data-step="1" className="ri-play-fill" title="下一版本" disabled={() => item.current === item.total - 1 || unconscious(abortCompletion)}></button>
					</div>);
		}
	}, chunkKeyFunc.bind(null,m), {
		onReuse: ReuseDelegator,
		currentKeys
	});
};

/**
 *
 * @param {string} content
 * @param {AiChat.ResponseContentPart[]} chunks
 * @param {AiChat.Message} message
 */
const defaultRenderContent = (message, chunks, content) => {
	const tools = message.tool_calls;
	let toolCount = 0;

	if (Array.isArray(content)) {
		let images = [];

		for (let i = 0; i < content.length; i++) {
			const chunk = content[i];
			if (chunk.type === "image_url") {
				images.push(chunk);
			} else {
				if (images.length) {
					chunks.push({type: "images", images});
					images = [];
				}

				if (chunk.type === 'tools') {
					collectToolChunks(tools, chunks, message, toolCount, toolCount += chunk.count);
				} else if (chunk.type === 'think') {
					chunks.push({ type: "think", think: chunk.think, message: chunk });
				} else {
					chunks.push({
						...chunk,
						sourcePart: chunk,
						key: [message, i]
					});
				}
			}
		}

		if (images.length) chunks.push({type: "images", images});
	} else if (typeof content === 'string' && (content || isEditing(message))) {
		chunks.push({
			type: "text",
			key: message,
			text: content
		});
	}

	if (tools) collectToolChunks(tools, chunks, message, toolCount);
};

const NOT_COLLAPSE = debugSymbol("DontCollapse");

const collectToolChunks = (tools, chunks, message, j = 0, end = tools.length) => {
	for (; j < end; j++) {
		const tool = tools[j];
		const result = tool.result;
		const name = getToolName(result, tool);
		const fn = toolScriptRegistry[name];
		const artifact = fn?.artifact ?? '';

		const mustKeep = result?.success == null || result[TOOL_IS_RUNNING];

		chunks.push({
			type: "tool",
			delegated: !message,
			tools,
			idx: j,
			message,
			[NOT_COLLAPSE]: mustKeep || artifact.includes('i')
		});
		if (fn?.renderer && result && (null != fn.interactive || result.time) && getToolParameters(result, tool, true)) {
			chunks.push({
				type: "tool_ui",
				name,
				tool,
				result,
				message,
				[NOT_COLLAPSE]: mustKeep || artifact.includes('o')
			});
		}

		const scriptTools = result?.delegatedCalls;
		if (scriptTools) collectToolChunks(scriptTools, chunks);
	}
};

/**
 * @param {AiChat.Message} message
 * @param {AiChat.ResponseContentPart[]} chunks
 * @param {number} index
 * @param {AiChat.Message[]} messages
 */
const chunkGather = (message, chunks, index, messages) => {
	const {think, content} = message;

	if (think) chunks.push({ type: "think", think, message });

	const role = message.role;
	const renderContent = MessageRoles[role]?.renderContent;
	if (renderContent) {
		renderContent(message, chunks, index, isEditing, messages, defaultRenderContent);
	} else {
		if (typeof content !== 'string' && !EditableMessageRoles.has(role)) {
			chunks.push({
				type: "error",
				title: "未知的消息类型",
				detail: message
			});
		} else {
			defaultRenderContent(message, chunks, content);
		}
	}

	const problem = describeMessageError(message);
	if (problem) {
		if (index !== messages.length - 1) problem.action = 0;
		chunks.push(problem);
	}
};

/**
 * @param {AiChat.AssistantMessage} message
 * @param {AiChat.ResponseContentPart} chunk
 */
const chunkKeyFunc = (message, chunk) => {
	const {key, type} = chunk;

	const keys = [];

	let kf;
	if ((kf = MessageRoles[key?.role]?.keyFunc)) {
		const kfKeys = kf(chunk, keys);
		if (kfKeys) return kfKeys;
	}

	const add = (el) => {
		if (el) {
			if (Array.isArray(el)) keys.push(...el);
			else keys.push(el);
		}
	};

	add(key);

	switch (type) {
		default: keys.push(type); break;
		case "progress": keys.push(chunk.data); break;
		case "error": keys.push(type, chunk.detail, chunk.title); add(chunk.action); break;
		case "text": keys.push(chunk.text); break;
		case "think": add(chunk.think); break;
		case "md": add([chunk.title, chunk.text]); break;
		case "tool": keys.push(chunk.tools[chunk.idx]); break;
		case "tool_group": keys.push(type, chunk.openKey); break;
		case "tool_ui": {
			// 这里到底需要哪些字段，重构的我都忘了
			const {result, name, message} = chunk;
			keys.push(result);
			keys.push(result.time);

			let kf;
			if ((kf = toolScriptRegistry[name]?.keyFunc)) {
				kf(keys, result, message !== messages.at(-1), message);
				return keys;
			} else {
				keys.push(result.success);
			}
		}
		break;
		case "images": keys.push(chunk.images); break;
		case "html": add(chunk.keys); break;
	}

	if (type === "text" || type === "think" || type === 'tool') {
		if (isEditing(message.key)) keys.push(1);
	}

	return keys;
};
//endregion
//region 悬浮按钮处理

const copyBtn = <button data-action="copy" title="复制" className="ri-file-copy-line ghost" />;
const exitMultiSelBtn = <button data-action='desel' title="折叠为单条消息" className="ri-collapse-vertical-line ghost" />;
const editBtn = <button data-action="edit" title="编辑" className="ri-edit-2-fill ghost" />;
const saveBtn = <button data-action="save" title="保存" className="ri-check-line ghost" />;
const insertThinkBtn = <button data-action="think" title="插入思考" className="ri-ai-generate-text ghost" />;
const insertToolBtn = <button data-action="tool" title="插入工具调用" className="ri-tools-line ghost" />;
const menuBtn = <button data-action='extra' title="更多" className="ri-menu-line ghost" />;

const buttonOrder = [exitMultiSelBtn, editBtn, copyBtn, saveBtn, insertThinkBtn, insertToolBtn, menuBtn];

const BRANCH_TEMP_ID = -3;


/**
 * 删除消息并撤销他们对上下文的修改
 * @param {number} start
 * @param {number} end
 */
function deleteMessage(start, end) {
	const removed = messages.splice(start, end - start);
	const conv = unconscious(selectedConversation);
	undoToolCalls(conv, removed, 0);
	EVENT_BUS.post(['undo'], conv, removed, 0, false);
}
//endregion

function getBranchChunk(messages, message, chunks) {
	const info = messages.getBranchInfo?.(message);
	if (info && info[1] > 1 && message.id !== BRANCH_TEMP_ID) {
		chunks.push({
			type: "branch",
			current: info[0],
			total: info[1]
		});
	}
}

const TRAILER_TYPES = new Set(['branch', 'usage', 'progress']);

class MessageListItem {
	#list;
	/** @type {import("unconscious").Reactive<AiChat.ResponseContentPart[]>} */
	#content = $state([]);
	#dirty = true;
	/** @type {number} */
	index;
	/** @type {number} */
	//end_index;
	/** @type {WeakRef<NestedMap>} */
	k;

	/**
	 * @param {AiChat.Message} message
	 */
	constructor(message) {
		this.key = message;
	}

	get content() {
		if (this.#dirty) {
			this.#updateContent();
		}
		return this.#content;
	}

	//get messages() {return this.#list;}

	/**
	 *
	 * @param {AiChat.Message[]} messages
	 * @param {number} startIndex
	 * @param {number} endIndex
	 */
	markDirty(messages, startIndex, endIndex) {
		this.#list = messages;
		this.index = startIndex;
		this.end_index = endIndex;

		if (hasListener(this.#content)) {
			this.#updateContent();
		} else {
			this.#dirty = true;
		}
	}

	syncLast() {
		this.end_index = this.#list.length;

		if (hasListener(this.#content)) {
			this.#updateContent();
		} else {
			this.#dirty = true;
		}
	}

	#updateContent() {
		const messages = this.#list;
		const ref = this;
		let message = ref.key;
		let i = ref.index;
		const end_index = ref.end_index;
		let lastGroup = 0;

		let chunks = [];

		/** @type {boolean} */
		let generationEnded;

		if (message.role === "assistant") {
			if (end_index > i+1) {
				const header = {
					type: "tools_header",
					start: message.time ?? Date.now(),
					openKey: message
				};
				chunks.push(header);

				let lastTextPos = 1;
				let lastMarkerPos = 1;
				let lastContentfulMessage = message;
				let lastCollapseGroup = message.content.length ? header : {type: "tool_group", [NOT_COLLAPSE]: true };
				let prevI = i;
				if (lastCollapseGroup !== header) chunks.push(lastCollapseGroup);
				let openAll = message[CTC_GROUP_OPEN] ??= finishReasonOf(messages[end_index - 1]) != null && finishReasonOf(messages[end_index - 1]) !== 'stop';

				for (;;) {
					lastGroup = chunks.length;

					let selfBegin = chunks.length;
					chunkGather(message, chunks, i, messages);

					let {content, think} = message;
					if (
						message.role === 'assistant'
						&& (content.length || (i + 1 === end_index && end_index < messages.length))
					) {
						if (think) selfBegin++;
						const self = chunks.splice(selfBegin);

						lastCollapseGroup.rounds = i - prevI;
						lastCollapseGroup.time = Math.max(0, message.time - lastContentfulMessage.time);
						if (lastCollapseGroup !== header)
							lastCollapseGroup.openKey = message;

						if (!message[CTC_GROUP_OPEN] || !openAll) {
							const arr = chunks.splice(openAll ? lastMarkerPos : lastTextPos);
							if (openAll) chunks.push(...arr.filter(c => c[NOT_COLLAPSE]));
						}

						selfBegin = chunks.length;
						chunks.push(...self);
						lastTextPos = selfBegin;
						lastContentfulMessage = message;
						prevI = i;

						let pos = chunks.length;
						for (let j = selfBegin; j < chunks.length; j++) {
							const s = chunks[j];
							if (s.type === 'tool' || s.type === 'tool_ui') {
								pos = j;
								break;
							}
						}
						chunks.splice(pos, 0, lastCollapseGroup = {type: "tool_group", [NOT_COLLAPSE]: true});
						lastMarkerPos = pos;
					}

					if (++i === end_index) {
						if (null == lastCollapseGroup.openKey) {
							chunks.splice(chunks.lastIndexOf(lastCollapseGroup), 1);
						}
						break;
					}

					message = messages[i];
				}

				/**
				 * 消息的结束时间（开始 + 生成耗时），未完成返回 0
				 * @param {AiChat.AssistantMessage} msg
				 */
				const endTimeOf = msg => {
					if ('' === finishReasonOf(msg)) return 0;
					const start = msg.time ?? Date.now();
					return start + (msg[LOG_CACHE]?.duration ?? 0);
				};

				header.end = endTimeOf(message);
			} else {
				chunkGather(message, chunks, i++, messages);
			}

			ref.model = message.model;
			ref.end_index = i;

			generationEnded = finishReasonOf(message) !== '';
			ref[PINNED] = !generationEnded || isEditing(message);
			if (!generationEnded) chunks.push({ type: "progress", kind: message[PROGRESS_KIND], data: message[PROGRESS_VALUE] });
			// show token usage & billing
			else {
				getBranchChunk(messages, messages[ref.index], chunks);
				// 手动添加的消息不显示usage
				if (finishReasonOf(message)) chunks.push({type: "usage"});
			}
		} else {
			chunkGather(message, chunks, i, messages);
			getBranchChunk(messages, message, chunks);
			// 自定义消息角色
			if (finishReasonOf(message)) chunks.push({type: "usage"});

			ref[PINNED] = isEditing(message);
		}

		const prevChunks = this.#content;

		// 如果markdown已经渲染好了，那么跳过本次key变化
		// 隐式条件：最后一条不是usage代表上次更新时还在生成
		if (i === messages.length) {
			const lastType = prevChunks.at(-1)?.type;
			if (lastType && lastType !== 'usage') {
				let j = prevChunks.length - 1;
				if (TRAILER_TYPES.has(prevChunks[j].type)) j--;

				let k = chunks.length - 1;
				if (TRAILER_TYPES.has(chunks[k].type)) k--;

				let prev = prevChunks[j], curr = chunks[k];
				if (prev && curr) {
					do {
						const type = curr.type;
						if (type === prev.type) {
							if (type !== 'tool') {
								// “我知道这里不用更新，请听我的！”
								const map = this.k.deref();
								const oldKey = chunkKeyFunc(this, prev);
								const node = map.get(oldKey);
								if (node) {
									map.delete(oldKey);
									map.set(chunkKeyFunc(this, curr), node);
								}
							}
							break;
						}

						curr = chunks[--k];
					} while (k >= lastGroup);
				}
			}
		}
		prevChunks.value = chunks;

		this.#dirty = false;
	}
}

/**
 *
 * @param {AiChat.MessageListItem} m
 * @return {string}
 */
function roleName(m) {
	const msg = m.key;
	const label = msg.label;
	if (label) return label;
	const role = msg.role;
	if (role === "user") return "你";
	if (role === "system") return "系统";
	if (role === "fold") return "上下文摘要";
	return MessageRoles[role]?.name || msg.model || "AI";
}

const modelIcons = [
	[/^chatgpt|gpt/i, 'ri-openai-fill'],
	[/^claude/i, 'ri-claude-fill'],
	[/^gemini/i, 'ri-gemini-fill'],
	[/^deepseek/i, 'ri-deepseek-fill'],
	[/^qwen/i, 'ri-qwen-ai-fill'],
	[/^grok/i, 'ri-grok-ai-fill'],
	[/^glm/i, 'ri-zhipu-ai-fill'],
	[/^llama/i, 'ri-meta-fill'],
	// 别打我
	[/^kimi/i, 'ri-moon-fill'],
	[/^minimax/i, 'ri-voiceprint-fill'],
];

function modelIcon(model) {
	if (model) {
		const name = model.slice(model.lastIndexOf('/') + 1);
		for (const [pattern, icon] of modelIcons) {
			if (pattern.test(name)) return icon;
		}
	}
	return 'ri-sparkling-2-fill';
}

function roleIcon(msg) {
	if (msg.label != null) return 'ri-price-tag-3-line';
	switch (msg.role) {
		case 'user': return 'ri-user-3-line';
		case 'assistant': return modelIcon(msg.model);
		case 'system': return 'ri-settings-3-line';
		case 'fold': return 'ri-file-list-3-line';
		default: return 'ri-notification-3-line';
	}
}

function updateRoleTime(node, stamp) {
	const full = stamp ? formatDate('Y-m-d H:i:s', stamp) : '';
	const today = formatDate('Y-m-d');
	const start = full.startsWith(today) ? 11 : full.startsWith(today.slice(0, 4)) ? 5 : 0;
	const short = full.slice(start, 16);
	if (node.title !== full) node.title = full;
	if (node.textContent !== short) node.textContent = short;
}

const roleSelection = ["system", "user", "assistant"];

/**
 *
 * @param {import("unconscious").Reactive<AiChat.Message[]>} messages
 * @param {boolean} [navBar]
 * @return {AppendObserver}
 * @constructor
 */
export function MessageList({messages, navBar }) {
	const reactiveConv = selectedConversation;

	let hoverElement;

	function findButtonContainer(node) {
		for (let child of node.children) {
			if (child.matches(".btn-line")) {
				return child.children[0];
			}
		}
	}

	$watch([messages, updateMessageUI, abortCompletion], () => {
		if (auxMainlyTouch || auxKeyboardOnly) {
			for (let node of vl.dom.children) {
				updateButtons(node._identity, findButtonContainer(node), messages);
			}
		} else {
			if (!hoverElement?.isConnected) {
				hoverElement = null;
				return;
			}
			updateButtons(hoverElement._identity, findButtonContainer(hoverElement), messages);
		}
	}, false);

	function renderRole(item, allowEditRole) {
		const msg = item.key;
		const time = <button className="time stroke" onClick.once={({target}) => (target.textContent = target.title)} />;
		updateRoleTime(time, msg.time);
		return <div className="role">
			<i className={roleIcon(msg)} aria-hidden="true" />
			{allowEditRole && isEditing(msg) && roleSelection.includes(msg.role) ? <select onChange={e => {
				const role = msg.role = e.target.selectedOptions[0].value;
				const isAssistant = role === 'assistant';
				if (!isAssistant) {
					delete msg.think;
					delete msg.tool_calls;
				}
				vl.setItem(vl.findIndex(item), item);
				$update(updateMessageUI);
			}}>
				{roleSelection.map(name => <option selected={msg.role === name} value={name}>{name}</option>)}
			</select> : <b className="stroke ellipsis" title={roleName(item)}>{roleName(item)}</b>}
			{time}
			<span className='spacer' />
		</div>;
	}

	const editHandle = $state();

	const canOperate = () => !unconscious(abortCompletion) && !reactiveConv[CURRENT_EDITING];

	const backBtn = <button className="ghost" onClick={ev => {
		const bm = unconscious(messages);
		const children = bm.childrenOf?.();
		const select = index => {
			if (!canOperate() || bm !== unconscious(messages) || bm.childrenOf()[index] !== children[index]) return;
			const old = [...bm];
			bm.switchBranch(undefined, index);
			switchBranch(old, bm, unconscious(reactiveConv));
			$update(messages);
		};
		if (children.length === 1) return select(0);
		openMenu(ev, branchAnchor.closest('.chat'), children.map((child, index) => {
			const text = getTextContent(child)?.trim() || child.tool_calls?.[0]?.function?.name || roleName({key: child});
			return {
				label: (index + 1) + '. ' + text.slice(0, 30).replace(/\s+/g, ' ') + (text.length > 30 ? '…' : ''),
				icon: roleIcon(child),
				act: () => select(index)
			};
		}), true);
	}} />;

	const branchAnchor = <div className="-anchor" hidden>{backBtn}</div>;
	$watch([messages, /*updateMessageUI, */abortCompletion], () => {
		const bm = unconscious(messages);
		const count = bm.childrenOf?.().length;
		if ((branchAnchor.hidden = !count || !canOperate())) return;
		backBtn.textContent = count === 1 ? '返回' : '返回下游（'+count+'）▾';
	});

	//region 悬浮按钮处理
	/**
	 * 更新悬浮按钮
	 * @param {AiChat.MessageListItem} m
	 * @param {HTMLSpanElement} container
	 */
	function updateButtons(m, container) {
		const {index, end_index, content, key} = m;
		const role = key.role;

		const buttons = [];
		const notGenerating = !unconscious(abortCompletion);
		const isLast = (end_index ? end_index === messages.length : index === messages.length-1);
		const mayChange = (!reactiveConv[CURRENT_EDITING]) && (!isLast || notGenerating) && EditableMessageRoles.has(role);

		const mayModification = notGenerating && mayChange && null == key.label;
		if (mayModification) {
			buttons.push(editBtn);
			if (unconscious(editHandle)) buttons.push(exitMultiSelBtn);
		}

		if (!isEditing(key)) {
			// 有内容才能复制
			if ((!isLast || notGenerating) && (key[MessageCopyHandler] || unconscious(content).some(item => item.type === 'text' || (item.type === 'md' && item.show)))) buttons.push(copyBtn);
			if (notGenerating && mayChange) buttons.push(menuBtn);
		} else {
			buttons.push(saveBtn);
			if (role === "assistant") {
				if (!key.think) {
					buttons.push(insertThinkBtn);
				}
				if (config.modalities.includes("tool") || key.tool_calls) {
					buttons.push(insertToolBtn);
				}
			}
		}

		const children = [...container.children];
		let j = 0;

		outer:
		for (let i = 0; i < buttonOrder.length; i++){
			const element = buttonOrder[i];
			if (!buttons.includes(element)) continue;

			while (j < children.length) {
				const el = children[j++];
				if (element.dataset.action === el.dataset.action) continue outer;
				el.remove();
			}

			container.append(element.cloneNode(true));
		}

		while (j < children.length) children[j++].remove();

		container.style.display = buttons.length ? '' : 'none';
	}

	/**
	 * @param {PointerEvent} ev
	 * @param {string} [overrideAction]
	 */
	const buttonOnLeft = (ev, overrideAction) => {
		const btn = ev.target.closest(".btn-line button[data-action]");
		if (!btn) return;

		/**
		 * @type {AiChat.Message & {
		 *     index: number,
		 *     end_index: number,
		 *     key: AiChat.Message
		 * }}
		 */
		let self = ev.target.closest(".msg")._identity;
		const vl = ev.target.closest("._vl")._vl;

		const conv = unconscious(reactiveConv);
		const message = messages[self.end_index - 1] ?? self.key;
		let msgs = unconscious(messages);

		switch (overrideAction ?? btn.dataset.action) {
			case "copy": {
				const m = message[MessageCopyHandler]?.() || getTextContent(self);
				if (window.ClipboardItem) {
					copyWithAnimation([new ClipboardItem({
						'text/html': new Blob([renderMarkdownToString(m)], {type: 'text/html'}),
						'text/plain': new Blob([m], {type: 'text/plain'})
					})], btn);
				} else {
					// FUCK Secure Context
					copyWithAnimation(m, btn);
				}
			}
			break;
			case "fork":
			case "regen": {
				if (!canOperate()) return;
				if (reactiveConv.bm_leaf == null) {
					messages.value = msgs = enableBranches(reactiveConv);
				}

				/** @type {AiChat.BranchManager} */
				const old = [...msgs];
				const fork = overrideAction === 'fork';
				msgs.setLeaf(fork ? message : msgs.parentOf(self.key));
				switchBranch(old, msgs, conv);
				if (!fork) submitUserChatMessage(true);
				$update(messages);
			}
			break;
			case "undo": {
				const end = self.end_index;
				deleteMessage(end - 1, end);
			}
			break;
			case "del": {
				const end = self.end_index || (self.index + 1);
				if (end !== msgs.length) {
					if (messages.slice(self.index, end).some(m => {
						const resp = m.tool_calls;
						if (resp) {
							for (let i = 0; i < resp.length; i++) {
								try {
									if (resp[i].result?.time && toolScriptRegistry[createToolNameLookup(conv).get(m.tool_calls[i].function.name)]?.undo) {
										return true;
									}
								} catch {
									return true;
								}
							}
						}
					})) {
						openModal({
							title: `正在删除对话中间的工具调用`,
							message: `部分工具的变更仅支持从末尾依次撤销，直接从中间删除可能引发状态错乱。
建议改用【编辑并重发】或【重新生成】，
也可选择【删除后续】所有消息来安全回退。`,

							confirmMessage: "强制删除",
							accent: "danger",
							onConfirm() {
								deleteMessage(self.index, end);
							}
						});
						return;
					}
				}

				deleteMessage(self.index, end);
			}
			break;
			case "think": {
				const obj = {
					title: "手动插入的思考",
					content: "",
					format: "rc"
				};
				if (!message.think) {
					message.think = obj;
				}/* else {
					convertToParts(message).push({
						type: 'think',
						think: obj
					});
				}*/
				$update(updateMessageUI);
			}
			break;
			case "tool": {
				(message.tool_calls ??= []).push({
					id: "tc_"+getRandomString(8),
					type: "function",
					function: {}
				});
				$update(updateMessageUI);
			}
			break;
			case "branch": {
				if (reactiveConv.bm_leaf == null) {
					messages.value = msgs = enableBranches(reactiveConv);
				}

				const clonedMessages = [...msgs];
				const clonedMessage = cloneMessage(message);
				clonedMessage.id = BRANCH_TEMP_ID;
				clonedMessage.time = Date.now();
				clonedMessage[PINNED] = true;
				reactiveConv[CURRENT_EDITING] = clonedMessages[self.index] = clonedMessage;
				messages.value = clonedMessages;
			}
			break;
			case "desel": {
				editHandle.value = null;
			}
			break;
			case "edit": {
				if (self.end_index !== self.index + 1) {
					editHandle.value = message;
					showToast('已展开合并消息，并将最后一条切入编辑模式\n您可以选择需要编辑的消息或重新合并');
				}

				delete message.error;
				delete message.partial;

				reactiveConv[CURRENT_EDITING] = message;
				branchAnchor.hidden = true;
				self[PINNED] = true;

				// 爷不管了，直接更新HTML
				vl.setItem(vl.findIndex(self), self);
			}
			break;
			case "save": {
				markMessageDirty(message);
				reactiveConv[CURRENT_EDITING] = null;
				self[PINNED] = false;
				vl.setItem(vl.findIndex(self), self);

				if (message.id === BRANCH_TEMP_ID) {
					messages.value = msgs = getImmediateMessages(unconscious(reactiveConv));
					const old = [...msgs];
					const parent = msgs.parentOf(message);
					// cloned message
					delete message.id;
					delete message.parent;
					msgs.branchAt(parent, message);
					switchBranch(old, msgs, conv);
				} else {
					$update(messages);
				}
			}
			break;
			case "edit2": {
				openJsonEditor(`conv/${reactiveConv.id}/${message.id}`, (w) => {
					let skipNext;
					const data = $state();
					const setValue = async (obj) => {
						const changedMessage = await decodeObjects(obj);

						const id = message.id;

						Object.keys(message).forEach(item => { delete message[item]; });
						Object.assign(message, changedMessage);

						message.id = id;
						markMessageDirty(message);
						$update(messages);
						skipNext = true;
					}

					const syncToEditor = () => {
						if (skipNext) skipNext = false;
						else {
							const mapping = new Map;
							encodeObjects(message, mapping).then(() => {
								data.value = inspect(message, mapping.size ? (_, value) => mapping.get(value) ?? value : null);
							});
						}
					}

					$watch(messages, syncToEditor);
					$cleanup(w, () => $unwatch(messages, syncToEditor));

					return [data, setValue];
				});
			}
			break;
			case "extra": {
				const {index, end_index, content, key} = self;
				const role = key.role;

				const isLast = (end_index ? end_index === messages.length : index === messages.length-1);
				const isComposite = end_index > index + 1;

				const items = [];

				const editRaw = [
					{label: '编辑 JSON', icon: "ri-braces-line", act() {
						buttonOnLeft(ev, 'edit2');
					}},
					{ sep: true },
				];

				if (!isLast) editRaw.unshift({
					label: '从此处分支', icon: 'ri-git-pull-request-fill',
					act: () => buttonOnLeft(ev, 'fork')
				});

				if (end_index && role === 'assistant') {
					items.push(
						{label: '重新生成', icon: "ri-loop-right-line", act() {
							buttonOnLeft(ev, 'regen');
						}},
						{ sep: true },
						...editRaw,
					);
					if (isComposite) {
						items.push(
							{label: '撤销最后一步', icon: "ri-arrow-go-back-line", disabled: !isLast, danger: true, act() {
								buttonOnLeft(ev, 'undo');
							}},
						);
					}
				} else {
					if (role === 'user' && !isLast) {
						items.push(
							{label: '编辑并重发', icon: "ri-git-merge-fill", act: () => {
								buttonOnLeft(ev, 'branch');
							}},
							{ sep: true },
						)
					}
					items.push(...editRaw);
				}

				items.push({label: '删除', icon: "ri-delete-bin-line", danger: true, act: () => {
					buttonOnLeft(ev, 'del');
				}});

				if (!isLast) items.push({label: '从此处删除', icon: "ri-scissors-line", danger: true, act: (ev) => {
					openModal({
						title: "删除后续所有消息？",
						message: `共 ${msgs.length - self.index} 条`,
						onConfirm() {
							deleteMessage(self.index, msgs.length);
						},
						accent: 'danger',
						confirmMessage: '删除'
					})
				}});

				openMenu(ev, vl.dom.parentElement.parentElement, items, true);
			}
		}
	};
	//endregion

	/**
	 * @param {AiChat.MessageListItem} item
	 * @return {JSX.Element}
	 */
	const renderBlock = (item) => {
		let buttons = ref();
		const msg = item.key;

		const buttonDiv = <div className="btn-line"><span className="buttons" style="display:none" ref={buttons}></span></div>;
		const div = <div onMouseEnter={() => {
			if (hoverElement === div) return;
			if (hoverElement) {
				const buttonContainer = findButtonContainer(hoverElement);
				buttonContainer.style.display = "none";
				// 删除所有子元素，这样右键菜单才能正确关闭
				buttonContainer.replaceChildren();
			}
			hoverElement = div;
			updateButtons(item, buttons);
		}} className={`msg ${msg.role}`} class:labeled={msg.label != null} _identity={item}>
			{renderRole(item, true)}
			{auxSmallScreen ? null : buttonDiv}
			<div className="body">{chunkRenderer(item)}</div>
			{!auxSmallScreen ? null : buttonDiv}
		</div>;
		return div;
	};

	const vl = new VirtualList({
		itemHeight: 1000,
		overscan: 500,
		//noEager: true,
		keyFunc: (item) => item.key,
		onReuse(node, item) {
			const msg = item.key;
			if (msg.role === "assistant" && msg === messages.at(-1) && finishReasonOf(msg) === '') {
				const nodes = node.firstElementChild.children;
				nodes[1].textContent = roleName(item);
				updateRoleTime(nodes[2], msg.time);
			}

			if ((auxKeyboardOnly|auxMainlyTouch) || hoverElement?._identity === item) {
				const buttons = node.querySelector(':scope > .btn-line').children[0];
				updateButtons(item, buttons);
			}
		},
		renderer: renderBlock
	});

	vl.dom.addEventListener("click", buttonOnLeft);
	vl.dom.addEventListener("click", copyCodeEventHandler);

	const blocks = $computed((oldBlocks) => {
		const out = [];

		let pos = 0;
		const lim = oldBlocks?.length ?? 0;

		const arr = unconscious(messages);
		for (let i = 0; i < arr.length;) {
			const start = i;

			let message = arr[i++];
			if (message.hidden) continue;

			/** @type {MessageListItem} */
			let item;
			while (pos < lim && oldBlocks[pos].key !== message) pos++;
			item = pos < lim ? oldBlocks[pos++] : new MessageListItem(message);

			if (message.role === 'assistant') {
				const ce = unconscious(editHandle);
				let hasEdit = ce === message;
				for (; i < arr.length; i++) {
					const next = arr[i];
					// 1. 如果不是工具调用也不允许合并就直接停
					// 2. 下一条消息的combine也必须为真
					if ((message.role === 'assistant' ? !message.tool_calls : !MessageRoles[message.role]?.combine)
						|| (next.role !== 'assistant' && !MessageRoles[next.role]?.combine)) break;

					hasEdit |= ce === next;
					message = next;
				}

				if (hasEdit) {
					item.markDirty(arr, start, start+1);
					out.push(item);
					for (let j = start+1; j < i; j++) {
						let message = arr[j];
						while (pos < lim && oldBlocks[pos].key !== message) pos++;
						item = pos < lim ? oldBlocks[pos++] : new MessageListItem(message);
						item.markDirty(arr, j, j+1);
						out.push(item);
					}
					continue;
				}
			}

			item.markDirty(arr, start, i);
			out.push(item);
		}

		vl.itemHeight = out.length > 10000 ? 17800000 / out.length : innerHeight;
		return out;
	}, [messages, updateMessageUI, editHandle]);
	$watch(blocks, () => {vl.setItems(unconscious(blocks));});

	return new AppendObserver(self => {
		const wrapper = self.closest(".chat");
		vl.attach(wrapper);
		followStreamingMessages(wrapper, vl.dom);
		self.replaceWith(vl.dom, branchAnchor);
		if (navBar) createWaveNav(blocks, vl, wrapper);

		wrapper.scrollToBottom = () => {
			vl._visible = false;
			requestAnimationFrame(() => {
				vl._visible = true;
				vl.scrollToBottom();
			});
		};
		wrapper.vl = vl;
		wrapper.syncLast = () => blocks.at(-1).syncLast();
	});
}

/** @param {HTMLElement} wrapper
 * @param {HTMLElement} list
 */
function followStreamingMessages(wrapper, list) {
	// 在滚动时记录是否贴底，不能等内容增高后再测距离（一次可能追加整屏）。
	const getDistance = () => wrapper.scrollHeight - wrapper.clientHeight - wrapper.scrollTop;
	let distance = getDistance();
	const onScroll = () => { distance = getDistance(); };
	wrapper.addEventListener('scroll', onScroll);

	const observer = new ResizeObserver(() => {
		if (!unconscious(abortCompletion)) return;
		if (distance <= (unconscious(lastScrollDirectionIsUp) ? 1 : 80)) wrapper.scrollTop = 1e9;
	});
	observer.observe(list, {box: 'border-box'});

	$cleanup(list, () => {
		observer.disconnect();
		wrapper.removeEventListener('scroll', onScroll);
	});
}
