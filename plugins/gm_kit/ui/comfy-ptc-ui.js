import {JS_HOST_MODULES} from "/plugins/agent/index.js";
import {BlobImage} from "/src/utils/utils.js";
import {BY_PTC, getToolParameters, toolScriptRegistry} from "/src/toolset.js";
import {updateMessageIf} from "/src/states.js";
import {debugSymbol} from "@roj234/shared";
import {$state, unconscious} from "unconscious";
import "./comfy-ptc-ui.css";

const PTC_UI_ID = '\0MG:DRAW';
const PTC_UI_STATE = debugSymbol("ComfyUI Progress");
const PTC_DOM = debugSymbol("ComfyUI Preview DOM");

toolScriptRegistry[PTC_UI_ID] = {
	title(tc, ctx) {
		return "ComfyUI 生图 "+getToolParameters(ctx, tc).id;
	},
	renderer(ctx) {
		return ctx[PTC_DOM];
	}
};

JS_HOST_MODULES['@host/comfy'] = (conv, ctx, onEnded) => ({
	/**
	 * @param {Comfy.ApiProgress} ev
	 */
	onDraw(ev) {
		const promptId = ev.id;
		if (!promptId) return;

		const cbs = (ctx[PTC_UI_STATE] ??= {})[promptId] ??= (() => {
			const ptc = (ctx.delegatedCalls ??= { tool_calls: [], tool_responses: [] });

			const startTime = Date.now();

			const pct = $state("0");
			const time = $state("0");
			const currentNode = $state();
			const nodes = [];

			let blob = $state();
			let aborted = false;

			const tot = ev.tot;
			let completed = 0;
			for (let i = 0; i < tot; i++) {
				nodes.push(<div className="node"><span/></div>);
			}

			const dom = <div className="comfy-preview">
				<div className="body">
					<div className="big">
						<div className="num">{pct}<small>%</small></div>
						<div className="stats">
							<div>用时<b>{time}s</b></div>
						</div>
						<button className="btn danger-focus ri-close-line" title="取消" onClick={({target}) => {
							// 可以revolve一个过去的Promise为true来立即化。
							aborted = true;
							target.remove();
						}}/>
					</div>
					<div className="nodes">{nodes.toReversed()}</div>
				</div>
				<div className="stage busy">
					{() => unconscious(blob) ? <BlobImage src={unconscious(blob)}/> : null}
					<div className="stage-node">{currentNode}</div>
				</div>
			</div>;

			ptc.tool_calls.push({
				function: {
					name: PTC_UI_ID,
					arguments: JSON.stringify({ id: promptId })
				},
				[BY_PTC]: true
			});
			const tr = {
				time: startTime,
				success: true,
				content: "",
				[PTC_DOM]: dom
			};
			ptc.tool_responses.push(tr);

			updateMessageIf(conv);
			return (ev) => {
				time.value = ((tr.duration = Date.now() - startTime) / 1000).toFixed(1);

				if (ev.data) blob.value = ev.data;

				try {
					if (ev.fin) {
						pct.value = Math.ceil(100 * ev.fin / tot);
						for (; completed < ev.fin; completed += 1) nodes[completed].classList.add("fin");
					}
					if (ev.ntot > 1) nodes[completed].children[0].style.width = (100 * ev.nfin / ev.ntot).toFixed(0)+"%";
				} catch {}

				if (aborted) return true;
			}
		})();

		return cbs(ev);
	}
});