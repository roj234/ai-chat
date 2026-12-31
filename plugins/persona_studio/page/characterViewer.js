import {$asyncState, $foreach, $state, $update, $watch, unconscious} from "unconscious";
import {HTMLTagWhitelist, renderMarkdownToElement} from "/src/markdown/markdown.js";
import "/src/database.js";
import {requestBackend} from "/src/database/remoteDB.js";
import {EVENT_BUS} from "/src/states.js";
import {BlobImage, deleteWithDrawback, downloadFile} from "/src/utils/utils.js";
import {writeJPEG, writePNG} from "/common/imate.js";
import {base64Encode} from "@roj234/shared/base64";
import {isIDB, kvListDel, kvListGet} from "/src/database.js";
import "./characterViewer.css";
import {openWindow} from "/src/components/Windows.jsx";
import {
	_viewer_characterList,
	_viewer_loadCharacterList,
	_viewer_openCharacterEditor,
	exportForCV_createConversation
} from "../persona-studio.js";
import {Icon_search} from "/src/components/Icons.jsx";
import {decodeObjects} from "/src/utils/serialization.js";

const API_PREFIX = 'cards/';
const limit = 8;
let mayUseBackend = !isIDB;

const currentPage = $state(1);
const pages = $state();
const searchTerm = $state();

const cards = $asyncState(async (page, signal) => {
	let term = unconscious(searchTerm);
	if (mayUseBackend) {
		try {
			const data = await requestBackend(API_PREFIX+'?page=' + page + '&limit=' + limit + (term ? '&search=' + encodeURIComponent(term) : ''), { signal });
			pages.value = Math.ceil(data.total / limit);
			return decodeObjects(data.data);
		} catch (e) {
			mayUseBackend = false;
		}
	}

	await _viewer_loadCharacterList();
	let data = await Promise.all(_viewer_characterList.map(item => kvListGet(CHAR_TYPE, item.name)));

	if (term) {
		term = term.toLowerCase();
		data = data.filter(c => {
			return [c.name, c.tags, c.description, c.creator, c.creatorNotes].some(f => f != null && String(f).toLowerCase().includes(term));
		});
	}

	pages.value = Math.ceil(data.length / limit);
	return data.slice((page - 1) * limit, page * limit);
}, currentPage, []);

const CHAR_TYPE = "st|char";

const showEditModal = name => _viewer_openCharacterEditor(name);

async function saveCard(name) {
	const {image, ...card} = await kvListGet(CHAR_TYPE, name);
	card.type = CHAR_TYPE;

	const buf = image && await image.arrayBuffer();

	if (!buf) {
		downloadFile(new File([JSON.stringify(card)], name+".json"));
	} else {
		const imageData =  new Uint8Array(buf);
		const embeddedImage = imageData[0] === 0xFF
			? writeJPEG(imageData, JSON.stringify({ chara: card }))
			: writePNG(imageData, { chara: base64Encode(JSON.stringify(card)) });

		downloadFile(new File([embeddedImage], name+"."+(imageData[0] === 0xFF ? 'jpg' : 'png')));
	}
}

const allowedTags = [...HTMLTagWhitelist, "style", "link"];

async function showDetail(c) {
	const text = c.creatorNotes || c.description;
	if (!text) return;
	const {name, creator} = c;

	openWindow({
		id: "charCard-"+encodeURI(name),
		// 竖版圆角卡片，内嵌人物剪影，更像一张角色卡。
		icon: <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<rect x="4" y="2" width="16" height="20" rx="3" fill="none" stroke="currentColor" stroke-width="2"/>
			<circle cx="12" cy="9" r="3.25"/>
			<path d="M6.5 18a5.5 4.5 0 0 1 11 0Z"/>
		</svg>,
		width: 600,
		height: 800,
		title: name+(creator ? " by "+creator : ""),
		element: () => {
			const node = <div className="md" />;
			const root = node.attachShadow({ mode: 'open' });
			const body = <body/>;
			root.append(<style>{'body { line-height: 1.4; overflow-wrap: anywhere; } p + p { margin-block-start: 0.65em; }'}</style>);
			root.append(<html>{body}</html>);
			renderMarkdownToElement(body, text.replaceAll(":root", ":host"), { external: true, trusted: true, quotedText: false, noHighlight: true, allowedTags });
			return node;
		}
	})
}

function confirmDelete(name, e) {
	const isKeyboard = e.detail === 0;
	deleteWithDrawback("角色 "+JSON.stringify(name), () => {
		kvListDel(CHAR_TYPE, name).then(() => {
			const idx = cards.findIndex(s => s.name === name);
			if (idx >= 0) $update(currentPage);
		});
	}, () => {}, isKeyboard);
}

EVENT_BUS.on(['kvs', CHAR_TYPE], (name) => {
	const idx = unconscious(_viewer_characterList).findIndex(item => item.name === name);
	if (idx >= 0) $update(currentPage);
});

$watch(cards, () => {}, false);

export const openCharacterViewer = () => {
	currentPage.value = 1;
	$update(currentPage);

	return <div className="cardList">
		<div className="toolbar">
			<div className="my-input -comp">
				<Icon_search/>
				<input value={searchTerm} placeholder="搜索角色名称 / 作者 / 标签..." onInput={(e) => {
					currentPage.value = 1;
					searchTerm.value = e.target.value;
					$update(currentPage);
				}} />
			</div>

			<div className="pagination">
				<button className="btn ghost sm"
						onClick={() => currentPage.value = unconscious(currentPage) - 1}
						disabled={() => unconscious(currentPage) <= 1}>&laquo; 上一页
				</button>
				<span>{currentPage} / {pages}</span>
				<button className="btn ghost sm"
						onClick={() => currentPage.value = unconscious(currentPage) + 1}
						disabled={() => unconscious(currentPage) >= unconscious(pages)}>下一页 &raquo;
				</button>
			</div>
		</div>

		<div className="cards-wrapper">
			<div className="cards">{$foreach(cards, c => {
				const div = <div className={"card-desc md"}/>;
				const text = c.creatorNotes || c.description;
				if (text) renderMarkdownToElement(div, text.slice(0, 1000));

				return <div className="card">
					<div className="cover">
						{c.image ? <BlobImage src={c.image} /> : <div className="no-img">&#x1F3AD;</div>}
						<button className="card-quick-launch" onClick.stop={() => exportForCV_createConversation(c)}>创建对话</button>
					</div>

					<div className="card-body" onClick={() => showDetail(c)}>
						<div className="col">
							<span className="card-title" title={c.name}>{c.name}</span>
							{c.creator && <span className="card-author">by {c.creator}</span>}
						</div>
						<div className="card-tags">{c.tags?.map(t => <span className="tag">{t}</span>)}</div>
						{div}
					</div>

					<div className="card-actions">
						<button className="btn" title="导出角色卡数据" onClick={() => saveCard(c.name)}>导出</button>
						<button className="btn" title="编辑人设" onClick={() => showEditModal(c.name)}>编辑</button>
						<button className="btn delete" title="删除角色卡" onClick={(e) => confirmDelete(c.name, e)}>删除</button>
					</div>
				</div>
			}, JSON.stringify)}</div>
		</div>
	</div>;
}