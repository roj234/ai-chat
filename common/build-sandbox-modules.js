import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import {findPackageJSON} from 'node:module';
import {build as esbuildBuild} from 'esbuild';

const SANDBOX_MODULES = [
	'@roj234/stream-json',
	'@roj234/jszip',
	'@roj234/web-audio-engine',
	'@roj234/msgpack',
	'unconscious/common/xml-parser.js',
	'./common/comfy.js',
	'./plugins/gm_kit/ui/frames-server.js',
];

const SANDBOX_TYPES = {
	'@roj234/stream-json': 'stream-json.d.ts',
	'@roj234/shared/base64': 'base64.d.ts',
	'@roj234/msgpack': 'msgpack.d.ts',
	'unconscious/common/xml-parser.d.ts': 'xml-parser.d.ts',
	'./common/comfyui.d.ts': 'comfy.d.ts',
}

const SANDBOX_BUILTINS = [
	'buffer', 'fs', 'fs/promises', 'path', 'process', 'url', 'util', 'node:*',
	'tools',
	'@host/*',
	'@roj234/shared/base64',
	'@roj234/util-inspect'
];

const buildOne = async (root, specifier) => {
	const entry = resolveExport(specifier, ['import']);
	const x = path.extname(specifier);
	const outFile = path.join(root, 'public', 'assets', 'sandbox', path.basename(x ? specifier.slice(0, -x.length) : specifier)+".js");

	const renamer = {
		name: 'renamer',
		setup(build) {
			/*build.onResolve({ filter: /^@roj234\/util-inspect$/ }, () => ({
				path: 'util',
				external: true, // 不打包,保留为外部引用
			}))*/
			build.onResolve({ filter: /^\/.*/ }, (p) => ({
				path: fs.existsSync(p.path) ? p.path : path.join(path.resolve('.'), p.path),
			}))
		},
	}

	const {outputFiles} = await esbuildBuild({
		define: {
			'import.meta.env.DEV': 'false',
			'import.meta.env.PROD': 'true',
			'import.meta.env.MODE': '"production"',
			'process.env.NODE_ENV': '"production"',
			'IS_ANDROID_BUILD': 'false'
		},
		entryPoints: [entry],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'browser',
		target: 'es2022',
		minify: true,
		charset: 'utf8',
		legalComments: 'none',
		plugins: [renamer],
		external: SANDBOX_BUILTINS,
	});

	const code = outputFiles[0].text;
	if (await fsp.readFile(outFile, 'utf-8').catch(() => null) === code) return;

	await fsp.mkdir(path.dirname(outFile), {recursive: true});
	await fsp.writeFile(outFile, code);
	console.log(`[sandbox-modules] ${specifier} -> ${path.relative(root, outFile)} (${(code.length/1024).toFixed(1)} KB)`);
};

const copyOne = async (root, specifier) => {
	const src = resolveExport(specifier, ['types']);
	const outFile = path.join(root, "public/skills/aint-js-modules/references/"+SANDBOX_TYPES[specifier]);
	if ((await fsp.stat(outFile).catch(() => ({mtimeMs:0}))).mtimeMs < (await fsp.stat(src)).mtimeMs) {
		return fsp.copyFile(src, outFile);
	}
}

/**
 * @param {string} [root] 项目根目录
 */
export function sandboxModules(root = process.cwd()) {
	let built;
	const buildAll = () => built ||= (async () => {
		await Promise.all(SANDBOX_MODULES.map(specifier => buildOne(root, specifier)));
		await Promise.all(Object.keys(SANDBOX_TYPES).map(specifier => copyOne(root, specifier)));
		await fsp.writeFile('./public/skills.lst', (await listFiles('./public/skills')).trim());
		await fsp.writeFile('./public/memory.lst', (await listFiles('./public/memory')).trim());
	})();

	return {
		name: 'aint-sandbox-modules',
		configResolved: buildAll,
		buildStart: buildAll,
	};
}

const listFiles = async (d, rel = '') => (await Promise.all(
	(await fsp.readdir(d, { withFileTypes: true })).map(e => e.isDirectory()
		? listFiles(path.join(d, e.name), `${rel}${e.name}/`)
		: `${rel}${e.name}\n`)
)).flat(Infinity).join('');


function resolveExport(specifier, conditions) {
	if (specifier[0] === '.') return specifier;

	const parts = specifier.split('/');

	const path1 = parts.splice(specifier[0] === '@' ? 2 : 1);
	const path0 = parts.join('/');

	let pkgPath, pkg;

	try {
		pkgPath = findPackageJSON(path0, import.meta.url);
		pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
	} catch {
		return null;
	}

	path1.unshift('.');
	const base = path.dirname(pkgPath);
	const descent = [];

	let s = pkg.exports[path1.join('/')];
	if (!s) {
		for(;;) {
			if (path1.length === 1) return null;
			s = pkg.exports[path1.join('/')+'/*'];
			if (s) break;
			descent.push(path1.pop());
		}
	}

	let out;

	if (typeof s === 'string') out = s;
	else {
		if (conditions) {
			for (let i = 0; i < conditions.length; i++) {
				if (s[conditions[i]] !== undefined) {
					out = s[conditions[i]];
					break;
				}
			}
		}

		out ??= s.default;
	}

	if (descent.length) {
		if (!out.endsWith("/*")) return null;
		out = out.slice(0, -2);
	}

	return path.resolve(base, out, ...descent);
}
