import {IMAGE_EXT} from "./preview";

type Entry = {path: string, size?: number};
export function companions(path: string, files: Entry[], audio: boolean) {
	const base = path.slice(0, path.lastIndexOf('.') + 1);
	const matches = files.filter(f => f.path.startsWith(base) && !f.path.slice(base.length).includes('/'));
	const suffix = (f: Entry) => f.path.slice(base.length);
	return {
		cover: audio && matches.find(f => IMAGE_EXT.test(suffix(f))),
		lyrics: audio && matches.find(f => /^lrc$/i.test(suffix(f))),
		subs: audio ? [] : matches.filter(f => /^(?:[\w-]+\.)*(?:srt|vtt)$/i.test(suffix(f)))
	};
}

export function parseLyrics(text: string) {
	const lines: {time:number, text:string}[] = [];
	const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
	for (const line of text.split(/\r?\n/)) {
		const stamps = /\[(\d+):(\d{2}(?:\.\d+)?)\]/g;
		const value = line.replace(stamps, '').trim();
		for (const [, min, sec] of line.matchAll(stamps)) {
			lines.push({time: Number(min)*60 + Number(sec) - offset, text: value});
		}
	}
	return lines.sort((a,b) => a.time - b.time);
}

export function toVtt(text: string) {
	text = text.replace(/^\uFEFF/, '');
	return text.startsWith('WEBVTT') ? text : 'WEBVTT\n\n' + text.replace(/^(.*-->.*)$/gm, line => line.replace(/(\d\d:\d\d),(\d{3})/g, '$1.$2'));
}
