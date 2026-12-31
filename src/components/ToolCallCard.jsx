import './ExecutionRow.css';
import './ToolCallCard.css';
import {getToolInteractiveLevel, getToolName, runTools, TOOL_IS_RUNNING, toolScriptRegistry} from "../toolset.js";
import {finishReasonOf, isAssistantMessage, LOCKED, messages, selectedConversation} from "../states.js";
import {$state, $update, $watch, appendChildren, debugSymbol, isReactive, ref, unconscious} from "unconscious";
import {BlobImage, createBlobDisplay, onReuse_Callback} from "../utils/utils.js";
import {highlight, highlightJsonLike} from "../markdown/highlight.js";
import {openModal} from "./Layer.js";
import {updateConversation} from "../database.js";
import {BorderSpinner} from "./BorderSpinner.jsx";
import {CollapseButton} from "./ThinkBlock.jsx";
import {HighlightBox} from "./TextDiff.jsx";
import {Icon_PTC} from "./Icons.jsx";
import {callCreateAudioPlayer} from "../utils/preview-bridge.js";

const RESP_SYMBOL = debugSymbol("ToolResponseUpdate");
const AUTO_EXPAND = debugSymbol("AutoExpandForApproval");
const OPENED = debugSymbol("OpenedDuringGeneration");

const formatDuration = ms => {
    if (ms == null) return '';
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

/**
 *
 * @param {AiChat.ToolPart} props
 * @return {JSX.Element}
 */
export function ToolCallCard(props) {
    const { tools, idx, delegated, message } = props;
    const tool = tools[idx];
    let toolResponse = tool.result;
    const name = getToolName(toolResponse, tool);
    const reactiveResponse = $state();

    const initializeHtml = () => {
        base[RESP_SYMBOL] = reactiveResponse;

        const input = <pre className="args" />, output = <pre className="args" />;

        let _response = ref();
        appendChildren(base, <>
            <div className="tool-body i">
                <div className="args-title">参数</div>
                {input}
            </div>
            <div className="tool-body o" ref={_response}>
                <div className="args-title">结果
                    {isReactive(tool) ? null : <button className={"rerun-btn"} onClick={({target}) => {
                        const runOperation = () => {
                            target.disabled = true;
                            runTools(message, unconscious(selectedConversation), idx, true, undefined, tools).then(() => {
                                $update(messages);
                            }).finally(() => {
                                target.disabled = false;
                            });
                        }

                        if (toolResponse?.[TOOL_IS_RUNNING] && null == toolResponse.content) {
                            openModal({
                                title: "并发警告",
                                message: "工具当前标记为【正在运行】，重复执行【可能】造成并发竞态，确认？",
                                onConfirm: runOperation
                            });
                        } else {
                            runOperation();
                        }
                    }}>
                        重新执行<span
                        className={"tooltip"}>{(toolScriptRegistry[name]?.undo ? `撤销工具的副作用并重新运行。` : `该工具不支持撤销副作用。
可能导致状态不一致或数据丢失。`)}</span></button>}
                </div>
                {output}
            </div>
            <CollapseButton/>
        </>);

        // 什么都ondemand，算了，反正【我觉得爽也是一种优秀】
        if (isReactive(tool)) {
            const sr = toolScriptRegistry[name]?.streamRenderer;
            if (sr) {
                const update = sr(input, message);
                $watch(tool, () => {
                    update(tool.function.arguments || "");
                });
            } else {
                $watch(tool, () => {
                    highlight(tool.function.arguments, "json", input);
                });
            }
            tool[OPENED] = true;
        } else {
            const renderInput = toolScriptRegistry[name]?.renderInput;
            const renderOutput = toolScriptRegistry[name]?.renderOutput;

            let inputRendered = false;

            $watch(reactiveResponse, () => {
                // 处理工具把自己给删了的情况
                if (tools[idx] !== tool) return;

                toolResponse = tool.result;
                const isRunning = !!toolResponse?.[TOOL_IS_RUNNING];

                if (renderInput && !inputRendered) {
                    try {
                        const result = renderInput(toolResponse || {}, input, tool, message);
                        // Diff 等渲染器会返回 false，等工具执行完成后再试。
                        if (result !== false) {
                            if (result != null && result !== input)
                                input.replaceWith(result);
                            inputRendered = true;
                        }
                    } catch (e) {
                        console.error("工具内容渲染失败", e);
                    }
                }

                if (toolResponse && renderOutput && !base.classList.contains("pending")) {
                    try {
                        const _elementAtOutput = _response.lastElementChild;
                        const result = renderOutput(toolResponse, output, isRunning, tool, message);
                        if (result !== false) {
                            _elementAtOutput.replaceWith(result);
                            return;
                        }

                        _elementAtOutput.replaceWith(output);
                    } catch (e) {
                        console.error("工具内容渲染失败", e);
                    }
                }

                const tmpContent = unconscious(toolResponse?.content) ?? (isRunning ? "/* 正在运行 */" : "/* 尚未运行 */");
                if (Array.isArray(tmpContent)) {
                    const elements = [];
                    for (let part of tmpContent) {
                        if (part.type === 'text') {
                            elements.push(part.text);
                        } else if (part.type === 'image_url') {
                            const src = part.image_url.url;
                            if (src.size < 0) return createBlobDisplay(src, "ri-file-image-line");
                            elements.push(<BlobImage src={src} />);
                        } else if (part.type === 'input_audio') {
                            const src = part.input_audio.data;
                            if (src.size < 0) return createBlobDisplay(src, "ri-file-music-line");
                            elements.push(callCreateAudioPlayer(src));
                        } else {
                            elements.push(<div dangerouslySetInnerHTML={highlightJsonLike(tmpContent)} />);
                        }
                    }
                    output.replaceChildren(<div className={"gallery"}>{elements}</div>);
                } else {
                    output.replaceChildren(<HighlightBox filename={".json"} start={1} code={tmpContent} />);
                }
            });

            // 这个函数自带JSON格式化，但是不应该在流式响应的时候使用它
            if (!inputRendered)
                input.innerHTML = highlightJsonLike(tool.function.arguments);
        }
    };

    const generating = isReactive(tool);

    let title;
    try {
        title = !generating && toolScriptRegistry[name]?.title?.(tool, tool.result || {});
    } catch (e) {
        console.error("工具标题渲染失败", e);
    }

    let titleElement = <div className="-title">{title || name}</div>;
    const isString = typeof title === 'string';
    if (isString) {
        titleElement.classList.add("ellipsis");
        titleElement.title = title;
    }

    const base = <details className={"tool-call" + (delegated ? " delegated" : "")} onToggle.once={initializeHtml}>
        <summary className="tool-header">
            {delegated && <Icon_PTC/>}
            {titleElement}
            <span className="-time"/>
        </summary>
    </details>;

    updateCard(base, props);
    base[onReuse_Callback] = updateCard;

    if (toolScriptRegistry[name]?.streamRenderer) {
        base.open = true;
    }

    if (!generating && tool[OPENED]) {
        base.open = true;
        delete tool[OPENED];
    }
    return base;
}

/**
 *
 * @param {HTMLDetailsElement} element
 * @param {AiChat.ToolCall[]} tools
 * @param {AiChat.AssistantMessage} message
 * @param {number} idx
 */
const updateCard = (element, {tools, message, idx}) => {
    const conv = unconscious(selectedConversation);
    const tool = tools[idx];
    const isFinished = !isAssistantMessage(message) || finishReasonOf(message);
    const resp = tool.result || {};
    const {success, content} = resp;

    const tool_name = getToolName(resp, tool);
    const is_readonly = !!conv[LOCKED];
    const is_running = !!resp[TOOL_IS_RUNNING];
    const is_errored = false === success;
    const is_success = true === success;

    const secure = getToolInteractiveLevel(resp, tool, conv);
    const pending = !is_readonly && isFinished && true !== secure && !is_running && null == success;
    const is_secure_pending = !!(pending && secure);

    // 清空状态类并打上当前唯一确定的状态 Class
    const classList = element.classList;

    classList.toggle("running", is_running);
    classList.toggle("t-error", is_errored);
    classList.toggle("secure", is_secure_pending);
    classList.toggle("pending", pending || (!isFinished && idx === tools.length-1));
    classList.toggle("generating", !isFinished);
    classList.toggle("t-success", is_success);

    const title = element.firstElementChild;
    const elapsed = title.lastElementChild;
    const duration = formatDuration(resp.duration);
    if (elapsed.textContent !== duration) elapsed.textContent = duration;

    const spinner = title.querySelector(".border-spinner");
    if (is_running) {
        if (!spinner) title.prepend(<BorderSpinner color={"#818cf8"} borderRadius={"4px"} />);
    } else {
        spinner?.remove();
    }

    const needApproval = "need-approval";
    if (pending && !classList.contains(needApproval)) {
        classList.add(needApproval);

        let rejectReasonText;
        const setAuditState = (target, allowUnsafe) => {
            delete element[AUTO_EXPAND];
            return runTools(message, conv, idx, allowUnsafe, rejectReasonText, tools).then(() => $update(messages));
        };
        const granted = conv.grantedTools?.has(tool_name);

        if (!element[RESP_SYMBOL]) {
            element[AUTO_EXPAND] = element.open = true;
            element.dispatchEvent(new Event('toggle'));
        }
        element.append(<div className={"tool-body c"+(secure?" audit":"")}>
            <div className="args-title">{secure ? "敏感操作需要批准" : "工具执行已暂停"}</div>
            <div className={"audit-box"}>
                <button className={"btn primary"} onClick={({target}) => {
                    setAuditState(target, true);
                }}>
                    {secure ? "本次允许" : "执行"}
                </button>
                {secure && <button className={"btn warning"} disabled={granted} onClick={({target}) => {
                    const grantedTools = conv.grantedTools;
                    if (!grantedTools) conv.grantedTools = new Set([tool_name]);
                    else grantedTools.add(tool_name);
                    updateConversation(conv);

                    target.previousElementSibling.click();
                }}>
                    总是允许
                    <div className={"tooltip"}>{granted ? "已在当前对话中允许该工具" : "当前对话中不再询问"}</div>
                </button>}
                <button className={"btn danger"} onClick={({target}) => {
                    setAuditState(target, false);
                }}>
                    拒绝
                </button>
                <div className={"input-warp"}>
                    <input className={"text-input"} placeholder={"拒绝理由 (可选)"}
                           onInput={({target}) => rejectReasonText = target.value}/>
                </div>
            </div>
        </div>)
        return;
    } else if (!pending && classList.contains(needApproval)) {
        classList.remove(needApproval);
        element.lastElementChild.remove();

        // 把自动展开收回
        if (element[AUTO_EXPAND]) {
            delete element[AUTO_EXPAND];
            element.open = false;
        }
    }

    const updateResponse = element[RESP_SYMBOL];
    if (updateResponse) {
        updateResponse.value = content ?? !is_running;
    } else {
        if (message === messages.at(-1) && is_errored) {
            element.open = true;
        }
    }
}