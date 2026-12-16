import './MediaPlayer.css';
import {$cleanup} from 'unconscious';
import {formatDuration} from '/common/pure-utils.js';
import {readAsString} from '/common/chardet.js';
import {downloadFile} from '/src/utils/utils.js';
import {companions, parseLyrics, toVtt} from './mediaFiles.ts';
import {VirtualList} from "unconscious/common/VirtualList.js";

export function audioWidget(src) {
	const player = createMediaPlayer(true);
	player.setMedia([{name: src.name || 'media'}], 0, {
		audio: () => true, resolve: () => src,
		download: item => downloadFile(src, item.name)
	});
	return player.element;
}

// TODO 这个组件主要是 GPT 写的，龙言龙语的
//  已知问题：播放第一首歌的时候虚拟列表还没初始化所以active类不出现
export function createMediaPlayer(compact = false) {
	let items, index, source, generation = 0, timer, repeat = false, speed = 1;
	let lyrics = [], line = -1, blobs = [], subtitleVersion = 0, trackBlob, subtitleFiles;
	const media = <video playsInline preload="metadata"
		onClick={toggle}
		onPointerDown={() => root.focus({preventScroll: true})}
		onPlay={syncPlayIcon}
		onPause={syncPlayIcon}
		onEnded={() => skip(1)}
		onError={() => error.textContent = '无法播放，请检查文件编码'}
		onVolumeChange={syncVolume}
		onLoadedMetadata={update}
		onTimeUpdate={update}
		onSeeked={update}/>;
	const button = (title, icon, click) => <button title={title} className={'btn ri-'+icon} onClick={click}/>;
	const play = button('播放 / 暂停', 'play-fill', toggle);
	const mute = button('静音', 'volume-up-line', () => media.muted = !media.muted);
	const loop = button('列表循环', 'repeat-line', () => loop.classList.toggle('active', repeat = !repeat));
	const list = button('播放列表', 'play-list-2-line', () => showQueue(queue.hidden));
	const full = button('全屏', 'fullscreen-line', () => {
		if (document.fullscreenElement === root) document.exitFullscreen();
		else root.requestFullscreen();
	});
	const download = button('下载', 'download-line', () => source.download(items[index]));
	const rate = <button type="button" title="播放速度" onClick={() => {
		const rates = [1, 1.25, 1.5, 2, 0.5, 0.75];
		media.playbackRate = speed = rates[(rates.indexOf(speed) + 1) % rates.length];
		rate.textContent = speed + '×';
	}}>1×</button>;
	const volume = <input type="range" aria-label="音量" min="0" max="100" onInput={() => {
		media.volume = volume.valueAsNumber / 100;
		media.muted = false;
	}}/>;
	media.volume = 0.3;
	syncVolume();

	const seek = <input type="range" aria-label="播放进度" min="0" max="10000" value="0" onInput={() => {
		if (Number.isFinite(media.duration)) media.currentTime = media.duration * seek.valueAsNumber / 10000;
		update();
	}}/>;
	const elapsed = <time/>;
	const duration = <time/>;
	const cover = <img alt="" hidden onError={e => e.currentTarget.hidden = true}/>;
	const song = <strong/>;
	const current = <div className="mp-current"/>;
	const following = <div className="mp-following"/>;
	const error = <div className="mp-error"/>;
	const subs = <select title="字幕" aria-label="字幕" hidden onChange={changeSubtitle}/>;


	const rows = <div className="mp-items"/>;
	const array = new VirtualList({
		element: rows,
		renderer: (item, i) => <button type="button" title={item.name} onClick={() => {
			if (root.clientWidth < 660) showQueue(false);
			load(i, true);
		}}><small>{i + 1}</small><span>{item.name}</span></button>
	});

	const count = <small/>;
	const queue = <aside hidden><header>播放列表 {count}{button('收起', 'close-line', () => showQueue(false))}</header>{rows}</aside>;
	const root = <div className={compact ? 'aint-media compact' : 'aint-media'} tabIndex={0}
		onPointerMove={reveal} onKeyDown={handleKey}>
		<div className="mp-stage">
			{media}
			<div className="mp-music">
				<div className="mp-art"><i className="ri-music-2-line"/>{cover}</div>
				{song}{current}{following}</div>
			{error}
			<div className="mp-controls">
				<div className="mp-time">{elapsed}{seek}{duration}</div>
				<div className="mp-actions">
					{button('上一项', 'skip-back-fill', () => skip(-1))}{play}{button('下一项', 'skip-forward-fill', () => skip(1))}
					{mute}{volume}<span/>{loop}{rate}{subs}{list}{full}{compact && download}
				</div>
			</div>
		</div>
		{queue}
	</div>;
	play.classList.add('mp-play');

	function syncPlayIcon() {
		play.className = 'mp-play ri-' + (media.paused ? 'play' : 'pause') + '-fill';
		reveal();
	}

	function syncVolume() {
		mute.className = media.muted || !media.volume ? 'ri-volume-mute-line' : 'ri-volume-up-line';
		volume.value = media.muted ? 0 : media.volume * 100;
		volume.style.setProperty("--progress", volume.value + "%");
	}

	function update() {
		const t = media.currentTime, d = media.duration;
		elapsed.textContent = formatDuration(t);
		duration.textContent = Number.isFinite(d) ? formatDuration(d) : '--:--';
		seek.value = d ? t / d * 10000 : 0;
		seek.style.setProperty("--progress", seek.value / 100 + "%");
		if (!lyrics.length) return;
		while (line >= 0 && lyrics[line].time > t) line--;
		while (lyrics[line + 1]?.time <= t) line++;
		current.textContent = lyrics[line]?.text || '';
		following.textContent = lyrics[line + 1]?.text || '';
	}

	function reveal() {
		clearTimeout(timer);
		root.classList.remove('idle');
		if (!compact && !media.paused) timer = setTimeout(() => root.classList.add('idle'), 2800);
	}

	function handleKey(e) {
		if (e.target.matches('input,select,button') || e.ctrlKey || e.altKey || e.metaKey) return;
		switch (e.code) {
			case 'Space':toggle();break;
			case 'KeyM':mute.click();break;
			case 'KeyF':if (!compact) full.click();break;
			case 'ArrowLeft':media.currentTime -= 5;break;
			case 'ArrowRight':media.currentTime += 5;break;
			default:return;
		}
		e.preventDefault();
		reveal();
	}

	function toggle() {
		if (!media.hasAttribute('src')) return;
		if (!media.paused) return media.pause();
		media.play().catch(e => {
			if (e.name === 'NotAllowedError') reveal();
		});
	}

	function skip(delta) {
		const next = index + delta;
		if (!repeat && !items[next]) return;
		load((next + items.length) % items.length, true);
	}

	function showQueue(show) {
		queue.hidden = !show;
		list.classList.toggle('active', show);
		if (show) {
			array.scrollIntoView(index, {block: 'nearest'});
			rows.querySelector(".active")?.classList.remove('active');
			array.getValue(index)?.classList.add('active');
		}
	}

	function clearTrack() {
		subtitleVersion++;
		media.replaceChildren();
		trackBlob?.revokeUrl();
		trackBlob = null;
	}

	function reset() {
		generation++;
		clearTimeout(timer);
		media.pause();
		clearTrack();
		media.removeAttribute('src');
		media.load();
		cover.removeAttribute('src');
		for (const blob of blobs) blob.revokeUrl();
		blobs = [];
	}

	$cleanup(root, reset);

	function urlOf(value) {
		if (typeof value === 'string') return value;
		const url = value.toUrl();
		blobs.push(value);
		return url;
	}

	async function text(file) {
		if (file.size > 5000000) throw Error('文本过大');
		return readAsString(await source.read(file));
	}

	async function extras(item, token) {
		const files = source.siblings(item);
		const found = companions(item.path, files, source.audio(item));
		if (found.lyrics) text(found.lyrics).then(value => {
			if (token !== generation) return;
			lyrics = parseLyrics(value);
			update();
		}).catch(() => {});
		if (found.cover) {
			const value = await source.resolve(found.cover);
			if (token !== generation) return;
			cover.src = urlOf(value);
			cover.hidden = false;
		}
		if (!found.subs.length) return;
		subs.hidden = false;
		subs.replaceChildren(new Option('字幕关闭', ''));
		for (const file of found.subs) subs.add(new Option(file.path.slice(item.path.lastIndexOf('.') + 1)));
		subtitleFiles = found.subs;
		subs.selectedIndex = 1;
		changeSubtitle();
	}

	async function changeSubtitle() {
		clearTrack();
		const file = subtitleFiles?.[subs.selectedIndex - 1], version = subtitleVersion;
		if (!file) return;
		try {
			const value = await text(file);
			if (version !== subtitleVersion) return;
			const track = document.createElement('track');
			trackBlob = new Blob([toVtt(value)], {type: 'text/vtt'});
			track.src = trackBlob.toUrl();
			media.append(track);
			track.track.mode = 'showing';
		} catch {
			if (version === subtitleVersion) subs.selectedIndex = 0;
		}
	}

	async function load(i, autoplay) {
		reset();
		const token = generation, item = items[i];
		array.getValue(index)?.classList.remove('active');
		index = i;
		array.getValue(index)?.classList.add('active');
		if (!queue.hidden) array.scrollIntoView(index, {block: 'nearest'});
		root.classList.toggle('audio', source.audio(item));
		source.select?.(item);
		song.textContent = item.name.replace(/\.[^.]+$/, '');
		cover.hidden = subs.hidden = true;
		subtitleFiles = undefined;
		lyrics = [];
		line = -1;
		current.textContent = following.textContent = error.textContent = '';
		update();
		reveal();
		try {
			const value = await source.resolve(item);
			if (token !== generation) return;
			media.src = urlOf(value);
			media.playbackRate = speed;
			if (autoplay) toggle();
			if (!compact) extras(item, token).catch(() => {
			});
		} catch (e) {
			if (token === generation) error.textContent = e.message || '加载失败';
		}
	}

	function setMedia(entries, start, adapter) {
		items = entries;
		source = adapter;
		count.textContent = items.length + ' 项';
		array.setItems(items);
		showQueue(!compact && items.length > 1 && source.audio(items[start]) && root.clientWidth >= 660);
		return load(start, true);
	}

	return {element: root, setMedia, actions: compact ? undefined : download};
}
