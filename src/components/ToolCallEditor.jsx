import './ToolCallCard.css';
import {$computed, $foreach, $state, $update, $watch, appendChildren, isPureObject, unconscious} from "unconscious";
import {JsonEditor} from "./JsonEditor.jsx";
import {inferAudioFormatFromBlob, runTools, toolInfo, toolScriptRegistry} from "../toolset.js";
import {validateAndShowError} from "unconscious/common/json-schema-utils.js";
import {EVENT_BUS, selectedConversation, updateMessageUI} from "../states.js";
import {inspect} from "@roj234/util-inspect";
import {BlobImage, createBlobDisplay, errorBlock, getRandomString} from "../utils/utils.js";
import {callCreateAudioPlayer} from "../utils/preview-bridge.js";
import {AUDIO_MIMES, IMAGE_MIMES} from "./UserInputComposer.jsx";
import {EditWidget} from "./EditWidget.jsx";

/**
 *
 * @param {AiChat.ToolPart} props
 * @return {JSX.Element}
 */
export function ToolCallEditor({tools, idx, message}) {
    const tool = tools[idx];
    const fn = tool.function;

    const formatJson = (s) => {
        try {
            return inspect(typeof s === "string" ? JSON.parse(s) : s);
        } catch {
            return s;
        }
    }

    const index = () => tools.indexOf(tool);

    const toolName = $state(fn.name);
    const nameError = $state();

    const initializeHtml = () => {
        const initContent = tool.result?.content || "";
        const
            input = $state(formatJson(fn.arguments)),
            output = $state(),
            argSyntax = $state(),
            argStruct = $state(),
            toolCallId = $state(tool.id);
        const reset = () => {
            toolName.value = fn.name;
            toolCallId.value = tool.id;
            output.value = Array.isArray(initContent) ? [...initContent.map(s => ({...s}))] : initContent;
            $update(input);
        };

        reset();
        $watch(toolName, () => {
            nameError.value = !toolScriptRegistry[unconscious(toolName)];
        });

        const isMultimodal = $computed(() => Array.isArray(unconscious(output)));

        let saveBtn;
        appendChildren(base, <>
            <div className="tool-body">
                <div className="args-title">
                    调用ID
                    <span className={"spacer"}></span>
                    <button className={"ri-dice-line ghost"} title={"随机生成"} onClick={e => {
                        toolCallId.value = getRandomString(8);
                    }}></button>
                </div>
                <div className={"input-warp"}>
                    <input className={"text-input"} placeholder={"不能为空，点击骰子随机生成"} class:invalid={() => !unconscious(toolCallId)} value={toolCallId}
                           onInput={({target}) => toolCallId.value = target.value}/>
                </div>
            </div>
            <div className="tool-body">
                <div className="args-title">参数</div>
                <JsonEditor value={input} onChange={(text, obj, error) => argSyntax.value = error ? {error} : {obj}}/>
                <div className={"args error"} style:display={() => unconscious(argStruct) ? "" : "none"}>{argStruct}</div>
            </div>
            <div className="tool-body">
                <div className="args-title row">返回值
                    <span className="row">
                        多模态
                        <input className="switch" style="width:28px;height:16px" checked={isMultimodal} type="checkbox" onChange={e => {
                            const self = e.target;
                            const targetStatus = self.checked;

                            if (targetStatus) {
                                output.value = [{
                                    type: 'text',
                                    text: String(unconscious(output)),
                                }];
                            } else {
                                output.value = String(unconscious(output).filter(s => s.type === 'text').map(s => s.text).join('\n'));
                            }
                        }}/>
                    </span>
                    <span className="spacer"/>
                    <button className="rerun-btn" disabled={() => argSyntax.error || unconscious(argStruct)} onClick={({target}) => {
                        const oldName = fn.name;
                        const oldArg = fn.arguments;
                        fn.name = unconscious(toolName);
                        fn.arguments = JSON.stringify(argSyntax.obj);

                        target.disabled = true;
                        target.innerText = "运行中";
                        runTools(message, unconscious(selectedConversation), index(), true, undefined, tools).finally(() => {
                            target.disabled = false;
                            target.innerText = "运行";
                            fn.name = oldName;
                            fn.arguments = oldArg;
                            output.value = tool.result?.content || "";
                        });
                    }}>
                        运行
                        <span className={"tooltip"}>{"以当前参数运行工具\n会覆写返回值"}</span>
                    </button>
                </div>
                {() => unconscious(isMultimodal) ? <div>
                    {$foreach(output, part => {
                        if (part.type === 'text') {
                            return <EditWidget value={part.text} onChange={s => part.text = s} />
                        } else if (part.type === 'image_url') {
                            const file = part.image_url.url;

                            const state = $state(file);
                            return <div>
                                {() => <BlobImage src={unconscious(state)}/>}
                                {createBlobDisplay(state, "ri-file-image-line", blob => {
                                    state.value = blob;
                                    part.image_url = {url: blob};
                                }, IMAGE_MIMES)}
                            </div>;
                        } else if (part.type === 'input_audio') {
                            const src = part.input_audio.data;
                            const state = $state(src);
                            return <div>
                                {() => callCreateAudioPlayer(unconscious(state))}
                                {createBlobDisplay(state, "ri-file-music-line", blob => {
                                    state.value = blob;
                                    part.input_audio = {
                                        data: blob,
                                        format: inferAudioFormatFromBlob(blob)
                                    };
                                }, AUDIO_MIMES)}
                            </div>;
                        } else {
                           return errorBlock(part, "不兼容的数据类型");
                        }
                    })}
                </div> : <EditWidget value={output} onChange={s => output.value = s} placeholder="置空以在保存后手动运行" />}
            </div>
            <div className="tool-body">
                <div style={"display:flex;gap:8px"}>
                    <button className={"btn danger"} onClick={() => {
                        const idx = index();
                        if (idx < 0) return;
                        tools.splice(idx, 1);
                        if (!message.tool_calls.length) delete message.tool_calls;
                        $update(updateMessageUI);
                    }} disabled={Array.isArray(message.content) && message.content.some(it => it.type === 'tools')}>删除</button>
                    <span className={"spacer"}></span>
                    <button className={"btn secondary"} onClick={reset}>重置</button>
                    <button className={"btn primary"} ref={saveBtn} onClick={({target}) => {
                        fn.name = unconscious(toolName);
                        fn.arguments = JSON.stringify(argSyntax.obj);

                        const outputValue = unconscious(output);
                        tool.result = outputValue ? {
                            success: true,
                            time: Date.now(),
                            content: outputValue
                        } : {};

                        base.open = false;
                    }}>保存</button>
                </div>
            </div>
        </>);

        $watch([toolName, argSyntax], () => {
            const obj = argSyntax.obj;
            if (obj != null) {
                if (!isPureObject(obj)) {
                    argStruct.value = "顶层必须是JSON对象";
                    return;
                }

                const schema = toolScriptRegistry[unconscious(toolName)]?.parameters;
                if (schema) {
                    const error = validateAndShowError(obj, schema);
                    if (error) {
                        argStruct.value = error;
                        return;
                    }
                }
            }

            argStruct.value = "";
        });

        $watch([nameError, argSyntax, argStruct, toolCallId], () => {
            saveBtn.disabled = unconscious(nameError) || argSyntax.error || unconscious(argStruct) || !unconscious(toolCallId);
        });
    };

    const base = <details className={"tool-call editing"} onClick.once={initializeHtml}>
        <summary className="tool-header">
            <div className={"input-warp"}>
                <input className={"text-input"} class:invalid={nameError} placeholder="工具名称" value={toolName} list={"DL-tools"}
                       onInput={({target}) => toolName.value = target.value}/>
            </div>
        </summary>
    </details>;

    return base;
}

EVENT_BUS.on('load', (app) => {
    app.append(<datalist id="DL-tools">{Object.keys(toolScriptRegistry).map(item =>
        <option value={item}>{toolInfo[item]?.function.description?.slice(0, 80)}</option>)
    }</datalist>);
});