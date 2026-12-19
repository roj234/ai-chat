// vite.config.js

import unconscious from 'unconscious/vite';
import purgecss from '@roj234/ie/plugins/purgecss.js';
import {purgeIconFont} from "@roj234/ie-plugin-purge-iconfont";
import {postcssOkLCHFallback} from "@roj234/ie/plugins/postcss-oklch-fallback.js";
import {postcssInlineLengthVars} from "@roj234/ie/plugins/postcss-inline-length-vars.js";
import {postcssWoff2Only} from "@roj234/ie/plugins/postcss-woff2-only.js";
import {sandboxModules} from "./common/build-sandbox-modules.js";

import packageInfo from "./package.json";

import {globMacroPlugin} from "./common/fs-glob.js";
import {HLJS_LANGUAGE_FAMILIES, HLJS_LANGUAGE_RE} from "./misc/hljs-language-families.js";
import {buildPackages} from "./misc/build-packages.js";

const cleanHtml = s => s
    .replaceAll(/[\r\n]|^[ \t]+|<!--.+?-->|\/\*.+?\*\//gm, '')
    .replaceAll(/([:,])\s+/g, '$1')
    .replaceAll(";}", "}")
    .replaceAll(/\s*{\s*/g, "{");

export default {
    define: {
        APP_NAME: JSON.stringify(packageInfo.name),
        APP_VERSION: JSON.stringify(packageInfo.version),
        DB_MODE: JSON.stringify('mixed'),
        IS_ANDROID_BUILD: JSON.stringify(true),
        BUILD_NUMBER: JSON.stringify(process.env.BUILD_NUMBER || "0"),
    },

    plugins: [
        unconscious({
            exclude: ["vendor/*"]
        }),
        buildPackages({
            '@roj234/deltatex': '../@roj234/deltatex',
            '@roj234/mdstream': '../@roj234/mdstream',
        }),
        purgecss({
            safelist: [
                // Explorer.jsx
                /^ri-folder(?:-open)?-(?:fill|line)$/,
                // pele
                /^pele\b/,
                // hljs
                /^hljs-/,
            ]
        }),
        purgeIconFont(),
        sandboxModules(),
        globMacroPlugin(),
        {
            name: 'remove-pwa',
            transformIndexHtml(html) {
                return cleanHtml(html).replace("<link rel=\"manifest\" href=\"manifest.json\" />", "");
            }
        }
    ],

    css: {
        postcss: {
            plugins: [
                postcssWoff2Only,
                postcssOkLCHFallback,
                postcssInlineLengthVars({
                    safelist: [
                        "--panel-width"
                    ]
                })
            ]
        }
    },

    base: '',
    build: {
        modulePreload: { polyfill: false },
        reportCompressedSize: false,
        chunkSizeWarningLimit: 9999999,

        mergeUniqueCss: true,

        outDir: 'dist-app',

        assetsInlineLimit: 512,
        rollupOptions: {
            input: {
                main: 'index.html',
                sw: "sw.js",
            },

            external(id) {
                return id.startsWith("node:")
            },

            output: {
                entryFileNames(chunkInfo) {
                    if (chunkInfo.name === 'sw') return '[name].js'
                    return 'assets/[name]-[hash].js'
                },
                // 手动控制 chunk 拆分
                manualChunks(id) {
                    const normalized = id.replaceAll('\\', '/');

                    const match = HLJS_LANGUAGE_RE.exec(normalized);
                    if (match) {
                        const i = HLJS_LANGUAGE_FAMILIES.findIndex(s => s.languages.includes(match[1]));
                        if (i >= 0) return "hljs/"+String(i).padStart(2, "0")+"-"+HLJS_LANGUAGE_FAMILIES[i].id;
                        return 'hljs/'+match[1];
                    }
                },

                experimentalMinChunkSize: 5120000,
            },
        }
    }
};