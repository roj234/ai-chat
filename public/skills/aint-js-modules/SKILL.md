---
name: 'js-sandbox-modules'
description: 'Available npm packages and modules in RunJS sandbox. Including office document, archive, image, audio, XML and SVG chart'
---

## Authored
- `comfy`
  - [Types](references/comfy.d.ts)
  - [Usage](references/comfy.md)
- `@roj234/stream-json`
  - [Types](references/stream-json.d.ts)
- `@roj234/shared/base64`
  - [Types](references/base64.d.ts)
- `@roj234/msgpack`
  - [Types](references/msgpack.d.ts)
- `unconscious/common/xml-parser.js`
  - [Types](references/xml-parser.d.ts)
- `web-audio-engine`
  - export { AudioBuffer, AudioParam, OfflineAudioContext, AudioNode, GainNode, OscillatorNode,
    BiquadFilterNode, DelayNode, ConvolverNode, StereoPannerNode, DynamicsCompressorNode,
    AnalyserNode, AudioWorkletNode, AudioWorkletProcessor };
  - export default OfflineAudioContext;

## Builtins
- OffscreenCanvas / WebGL
- crypto.subtle
- CompressionStream

## Vendored
- `decimal.js`
- `jszip`
  - export { crc32(data: Uint8Array): number }
  - export default JSZip;
- `lamejs`
  - export { Mp3Encoder, WavHeader }
- `docx` v9.7.1
  - export { Document, Paragraph, Table, ... }
- `pdf-lib` v1.17.1
  - export { PDFDocument, rgb, StandardFonts, ... }
  - 需要提供字体以渲染中文
- `xlsx` v0.20.3 (mini, SheetJS)
  - export default XLSX;
  - XLSX.write 类型可用: [array: ArrayBuffer, buffer: Uint8Array, base64, binary]
- `papaparse`

## External

Import arbitrary npm packages, needs `remote-import` permission.
```js
import z from "zod@3";
import "lodash/merge";
import {x} from "@scope/pkg";
```