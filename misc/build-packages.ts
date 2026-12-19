import type {Plugin} from 'vite'
import {normalizePath} from 'vite'
import {resolve} from 'node:path'
import {access} from 'node:fs/promises'
import {spawn} from 'node:child_process'

interface PackageInfo {
	name: string
	dir: string
	script: string
	entry: string
}

function runBuild(pkg: PackageInfo): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [pkg.script], {
			cwd: pkg.dir,
			stdio: 'inherit',
			env: process.env,
		})

		child.on('error', reject)

		child.on('close', (code, signal) => {
			if (code === 0) {
				resolve()
			} else {
				reject(
					new Error(
						`Failed to build ${pkg.name}: ${signal ?? `exit code ${code}`}`,
					),
				)
			}
		})
	})
}

export function buildPackages(
	packages: Record<string, string>,
): Plugin {
	const packageMap = new Map<string, PackageInfo>()

	return {
		name: 'vite-plugin-build-packages',
		enforce: 'pre',
		apply: 'build',

		configResolved(config) {
			packageMap.clear()

			for (const [name, path] of Object.entries(packages)) {
				const dir = resolve(config.root, path)

				packageMap.set(name, {
					name,
					dir,
					script: resolve(dir, 'build.mjs'),
					entry: normalizePath(resolve(dir, 'dist/index.js')),
				})
			}
		},

		async buildStart() {
			for (const pkg of packageMap.values()) {
				this.info(`Building ${pkg.name}...`)

				await access(pkg.script)
				await runBuild(pkg)
				await access(pkg.entry)

				this.info(`Built ${pkg.name}`)
			}
		},

		resolveId(source) {
			return packageMap.get(source)?.entry ?? null
		},
	}
}