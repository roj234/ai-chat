import './ToolCallCard.css';
import {$state, $update, $watch, appendChildren, isPureObject, unconscious} from "unconscious";
import {JsonEditor} from "./JsonEditor.jsx";
import {runTools, toolInfo, toolScriptRegistry} from "../toolset.js";
import {validateAndShowError} from "unconscious/common/json-schema-utils.js";
import {EVENT_BUS, selectedConversation, updateMessageUI} from "../states.js";
import {inspect} from "@roj234/util-inspect";
import {getRandomString} from "../utils/utils.js";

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
            output = $state(initContent),
            argSyntax = $state(),
            argStruct = $state(),
            toolCallId = $state(tool.id);
        const reset = () => {
            toolName.value = fn.name;
            toolCallId.value = tool.id;
            output.value = initContent;
            $update(input);
        };

        reset();
        $watch(toolName, () => {
            nameError.value = !toolScriptRegistry[unconscious(toolName)];
        });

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
                <div className="args-title">返回值<span className={"spacer"}></span>
                    <button className={"rerun-btn"} disabled={() => argSyntax.error || unconscious(argStruct)} onClick={({target}) => {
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
                <JsonEditor value={output} skipVerify={true} placeholder={"置空以在保存后手动运行"} />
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