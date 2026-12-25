import {config, EVENT_BUS} from "/src/states.js";
import {$cleanup, $computed, $derived, $foreach, $state, $unwatch, $update, $watch, unconscious} from "unconscious";
import {isLanAddress} from "/common/isLanAddress.js";
import "./llamaCpp.css";
import {prettyError} from "/src/utils/utils.js";
import {jsonFetch} from "/common/fetch-utils.js";
import {GLOBAL_SETTINGS} from "/src/settings.js";
import {showToast} from "/src/components/Layer.js";
import {models, updateModels} from "/src/presets.js";
import {resolveDBRelativeURL} from "/src/database.js";

/**
 * @param {AiChat.LocalPreset} config
 * @return {Promise<{is: null, error: null, url: string }>}
 */
const fetchState = async (config) => {
	const url1 = config.endpoint;
	const url2 = resolveDBRelativeURL(url1);
	// remove v1 postfix
	const url = url1[0] === '@' || isLanAddress(url2) ? url2.slice(0, url2.length - 2) : "";

	const result = { is: null, error: null, url };

	if (url) {
		await jsonFetch(url+"props", { key: config.accessToken }).then(json => {
			result.is = json.role;
		}, (err) => { result.error = err; });
	}

	return result;
}

EVENT_BUS.on('makeRequestBody', async (conv, _, body, config) => {
	const state = config.llamaState ??= await fetchState(config);
	if (state.is) {
		// AntiSlop
		if (body.logprobs) {
			delete body.logprobs;
			delete body.top_logprobs;

			// 在 llama.cpp 上TPS高得多，而且我本来就只需要采样器最后输出的可能候选
			body.post_sampling_probs = true;
			body.n_probs = 5;
		}

		body.return_progress = true;
		body.timings_per_token = true;
	}
});

/**
 * @type {import("unconscious").ReactivePromise<{ error?: Error, is?: string, url?: string, loading?: boolean }>}
 */
const routerState = $state();

EVENT_BUS.on('loaded', () => {
	$watch([$derived(config.endpoint), $derived(config.accessToken)], () => {
		routerState.value = { loading: true };
		fetchState(unconscious(config)).then((opt) => {
			routerState.value = opt;
		})
	});
});

const updateModelInfo = new IntersectionObserver((entries) => {
	if (routerState.is && entries.at(-1).isIntersecting) updateModels(true);
});

const BUTTON_STYLES = {
	'loaded': 'danger',
	'unloaded': 'primary'
};

const _stateChanging = $state("");

GLOBAL_SETTINGS.push({
	type: "element",
	_tab: ["provider", "model"],
	element: $computed(() => {
		if (routerState.is) {
			const div = <div className="filter-row">
				<div className="filter-label">llama.cpp 模型管理</div>
				<div className={"llama"}>
					{$foreach(models, model => {
						const status = model.status?.value;
						if (!status) return;
						return <div className="model">
							<div>
								<span>{model.id}</span>
								<small>{status}</small>
							</div>
							<button className={"btn "+(BUTTON_STYLES[status]??"ghost")}
									disabled={() => _stateChanging.value || status === "loading"}
									onClick={() => {llamaModelManage(model)}}
							>{status === 'unloaded' ? '加载' : '卸载'}
							</button>
						</div>
					})}
				</div>
			</div>;

			updateModelInfo.observe(div);
			$cleanup(div, () => {updateModelInfo.unobserve(div);});
			return div;
		} else if (routerState.error?.startsWith?.("网络")) {
			return <div>[llama]: 与 llama-server 检测接口 /props 的连接异常<br/>
				<button className={"btn primary"} onClick={() => $update(_endpoint)}>重试</button>
			</div>
		}
	}, [routerState])
});

/**
 *
 * @param {AiChat.ApiModel} model
 * @return {Promise<Record<string, any>>}
 */
const llamaModelManage = model => {
	const action = model.status.value === "unloaded" ? "load" : "unload";
	const id = model.id;

	const targetState = action + "ed";

	const modelList = models;

	function listener() {
		if (modelList.loading) return;

		if (modelList.value.find(model => model.id === id && model.status.value === targetState)) {
			$unwatch(modelList, listener);
			_stateChanging.value = "";
			return;
		}

		setTimeout(() => {
			updateModels(true);
		}, 200);
	}

	return jsonFetch(routerState.url+"models/"+action, {
		key: config.accessToken,
		body: JSON.stringify({model: id})
	}).then(json => {
		if (!json.success) throw json;
		_stateChanging.value = id;
		updateModels(true);
		$watch(modelList, listener, false);
	}).catch(e => {
		showToast(prettyError(e), "error");
	});
};
