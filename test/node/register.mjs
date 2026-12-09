/**
 * Node 测试的 loader hook（`node --import ./test/node/register.mjs --test`）。
 *
 * 干两件事：
 * 1. 把 Vite 的根路径别名（`/src/...`、`/common/...`、`/plugins/...`、`/vendor/...`）解析成项目内文件；
 * 2. 把被测模块里浏览器/工程强耦合的依赖替换成 test/node/stubs/ 下的桩。
 */
import {registerHooks} from "node:module";
import {fileURLToPath} from "node:url";
import path from "node:path";

/** 项目根目录（test/node/ 往上两级） */
const ROOT = new URL("../../", import.meta.url);
const ROOT_DIR = fileURLToPath(ROOT);
const STUBS = new URL("./stubs/", import.meta.url);

/** 相对项目根的文件 -> 桩文件名 */
const STUB_MAP = new Map([
	["src/states.js", "states.mjs"],
	["src/components/Layer.js", "layer.mjs"],
	["src/toolset.js", "toolset.mjs"],
	["src/database.js", "database.mjs"],
	["src/utils/utils.js", "utils.mjs"],
]);

/** 需要整个模块替换的裸包 */
const BARE_MAP = new Map([
	["unconscious", "unconscious.mjs"],
]);

const stubUrl = file => new URL(file, STUBS).href;
const relId = url => path.relative(ROOT_DIR, fileURLToPath(url)).split(path.sep).join("/");

registerHooks({
	resolve(specifier, context, nextResolve) {
		const bare = BARE_MAP.get(specifier);
		if (bare) return {url: stubUrl(bare), shortCircuit: true, format: "module"};

		// Vite 根路径别名 /src/... /common/... /plugins/... /vendor/...
		let url = null;
		if (specifier.startsWith("/") && !specifier.startsWith("//")) {
			url = new URL("." + specifier, ROOT);
		} else if (specifier.startsWith("./") || specifier.startsWith("../")) {
			url = new URL(specifier, context.parentURL);
		}

		if (url) {
			const stub = STUB_MAP.get(relId(url));
			if (stub) return {url: stubUrl(stub), shortCircuit: true, format: "module"};
			// 后端测试只用仓库模板，不读取本机私有配置。
			if (relId(url) === 'backend/config.js') return {url: new URL('backend/config.default.js', ROOT).href, shortCircuit: true, format: 'module'};
			// 别名本身也要能解析（原文件存在且是 ESM）
			if (specifier.startsWith("/")) {
				return {url: url.href, shortCircuit: true, format: "module"};
			}
		}

		return nextResolve(specifier, context);
	},

	load(url, context, nextLoad) {
		const result = nextLoad(url, context);
		// 模拟 Vite 的 define：Node 里 import.meta.env 是 undefined，直接读 .DEV 会抛
		if (typeof result.source === "undefined" || !url.startsWith(ROOT.href)) return result;
		const source = result.source.toString();
		if (!source.includes("import.meta.env")) return result;
		return {...result, source: source.replaceAll("import.meta.env", "({})")};
	},
});
