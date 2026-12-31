import {rollup} from 'rollup';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'path';
import {fileURLToPath} from 'url';
import serverPackageInfo from './backend/package.json' with {type: 'json'};
import clientPackageInfo from './package.json' with {type: 'json'};
import {configProxy, makeBrotliZip, nodeResolve} from '@roj234/ie/plugins/build-backend-helper.js';
import {ZipWriter} from "@roj234/jszip/io";
import fs from "node:fs/promises";
import {globMacroPlugin} from "./common/fs-glob.js";

const execFilePromise = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distPath = path.resolve(__dirname, 'dist');
let commitNumber = 'unknown';

try {
	const result = await execFilePromise("git", "describe --tags --abbrev=7 --dirty=* --always".split(" "));
	commitNumber = result.stdout.trim();
} catch {}


const rollupConfig = {
	input: 'backend/server.js',
	external: [
		'bufferutil',
		...Object.keys(serverPackageInfo.peerDependencies || {}),
		...Object.keys(serverPackageInfo.dependencies || {}),
	],
	plugins: [
		nodeResolve({basePath: __dirname}),
		configProxy({
			include: /[\\/]config\.js$/
		}),
		globMacroPlugin(),
		{
			name: 'my-plugin',
			/**
			 *
			 * @param {string} code
			 * @param {string} id
			 * @return {Promise<{code: string, map: null}>}
			 */
			async transform(code, id) {
				code = code.replaceAll("IS_ANDROID_BUILD", "false");
				if (/[\\/]api-proxy-utils\.js$/.test(id)) {
					code = code.replaceAll("__DISABLE_LOG_TEST__", "false");
				}

				if (/[\\/]server\.js$/.test(id)) {
					code = code.replaceAll("{{BUILD_TIME}}", new Date().toISOString());
					code = code.replaceAll("{{PROJECT_VERSION}}", clientPackageInfo.version);
					code = code.replaceAll("{{GIT_COMMIT}}", commitNumber);
				}

				return { code, map: null };
			}
		}
	],
};

async function createZip(algorithm, name) {
	const zw = ZipWriter();
	await zw.add("/INFO", JSON.stringify({
		v: clientPackageInfo.version,
		b: process.env.BUILD_NUMBER,
		t: Date.now()
	}));
	const filter = (path) => {
		if (path === 'server.js' || path.startsWith("plugins/")) return;
		if (path.startsWith('dist.')) return;
		if (path.endsWith(".woff2") || path.endsWith(".webp") || path.endsWith(".png")) return 0;
		return algorithm;
	};
	await makeBrotliZip(zw, distPath, filter);
	await makeBrotliZip(zw, path.resolve(__dirname, 'public'), filter);
	await makeBrotliZip(zw, path.resolve(__dirname, "misc/pwa-config"), filter);

	const blob = await zw.finish().bytes();
	await fs.writeFile(path.join(distPath, name), blob);
}

async function buildServer() {
	const bundle = await rollup(rollupConfig);
	const out = path.resolve(__dirname, 'dist/server.js');
	await bundle.write({
		file: out,
		format: 'esm',
	});
	console.log("Server built: ", out);
}

async function buildServerPlugins() {
	for await (const entry of fs.glob("plugins/*/main.js", { cwd: path.resolve(__dirname, 'backend'), withFileTypes: true })) {
		if (entry.isFile()) {
			const rollupConfig = {
				input: path.resolve(entry.parentPath, entry.name),
				external: [

				],
				plugins: [
					nodeResolve({basePath: entry.parentPath}),
				],
			};

			const name = path.basename(entry.parentPath);
			const bundle = await rollup(rollupConfig);
			const out = path.resolve(__dirname, `dist/plugins/${name}/main.js`);
			await bundle.write({
				file: out,
				format: 'esm',
			});
			console.log("Plugin built: ", out);
		}
	}
}

await Promise.all([
	createZip(92, "dist.brip"),
	createZip(8, "dist.zip"),
	buildServer(),
	buildServerPlugins()
])
