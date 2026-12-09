import "/vendor/normalize.css";
import "/vendor/remixicon/remixicon.css";
import "./main.css";

import {$derived, $update, $watch, appendChild, appendChildren, AS_IS, ONCE_EVENT, ref, unconscious} from 'unconscious';
import {jsHide, prettyError, requestIdleCallback} from "./utils/utils.js";
import {ConversationList} from "./components/ConversationList.jsx";
import {GLOBAL_SETTINGS} from "./settings.js";
import {
	fetchMessages,
	getMessages,
	initialize,
	isIDB,
	listConversations,
	remoteDBUrl,
	updateConversation
} from "./database.js";
import {
	abortCompletion,
	auxSmallScreen,
	config,
	CONFIG_VERSION,
	conversations,
	EVENT_BUS,
	lastScrollDirectionIsUp,
	LOCKED,
	messages,
	PP_UNATTENDED,
	resetConversation,
	runningConversations,
	selectedConversation,
	state,
	updateConversationListUI,
	updateConversationUI
} from "./states.js";
import {submitUserChatMessage} from "./api-request.js";
import {MessageList} from "./components/MessageList.jsx";
import {closeTopLayer, openModal, showToast} from "./components/Layer.js";
import {TitleEditor} from "./components/TitleEditor.jsx";
import {createSettingDialog} from "./components/SettingDialog.jsx";
import {createUserInputComposer} from "./components/UserInputComposer.jsx";
import {onPluginLoaded} from "/plugins/PluginRegistry.js";
import {DI, DID_TITLE_POSITION, injectCommonDI} from "./hooks.js";
import {checkUpdate} from "/common/updater.js";
import {setAllowHTMLTags} from "./markdown/markdown.js";
import {sseFetch} from "/common/fetch-utils.js";
import {sleep} from "/common/pure-utils.js";
import {setBackHandler} from "../vendor/jsBridge.js";
import {unmaximizeFocusedWindow} from "./components/Windows.jsx";

const $ = sel => document.getElementById(sel);

const playLoadedAnimation = () => {
	console.log(performance.now());
	const loading = $("loading");
	if (!loading) return;

	if (config.pausePolicy === PP_UNATTENDED) {
		return loading.remove();
	}
	loading.classList.add("exiting");
	loading.addEventListener("animationend", () => loading.remove());
	setTimeout(() => loading.remove(), 600);
};

const createApp = () => {
	/**
	 * @type {HTMLElement}
	 */
	let messagesPanel = ref(),
		sidebar = ref(),
		scroller= ref(),
		updateLink= ref(),
		resizeHandle= ref();
	/**
	 * @type {SettingDialog}
	 */
	let settings;

	const doc = document;
	const toggleSidebar = () => jsHide(sidebar);

	let touchStartY = 0;
	const markdownTableScrollHandler = (event) => {
		const target = event.target.closest("table");
		if (!target) return;

		const scrollLeft = target.scrollLeft;
		if (event.deltaY > 0 ? scrollLeft < target.scrollWidth - target.clientWidth : scrollLeft > 0) {
			// 阻止浏览器默认的垂直滚动行为
			event.preventDefault();

			// noinspection JSSuspiciousNameCombination
			target.scrollLeft += event.deltaY;
		}
	};

	const scrollActionHandler = (side) => {
		const top = scroller.scrollTop;
		requestAnimationFrame(() => {
			if (scroller.scrollTop !== top) {
				lastScrollDirectionIsUp.value = side;
			}
		});
	};

	const virtualConversationList = <ConversationList/>;
	const App = (<>
		<header className={"header"} class:closed={() => !unconscious(selectedConversation)}>
			<div className="bar">
				<button className="ri-menu-line btn ghost" title="展开侧边栏" onClick={toggleSidebar}></button>
				<TitleEditor ref={DI[DID_TITLE_POSITION]} />
				<button className="ri-add-line btn ghost" title="开启新对话" onClick={resetConversation}></button>
			</div>
		</header>
		<aside ref={sidebar} className="sidebar hide" style={auxSmallScreen ? "display:none;left:-100%":undefined}>
			<div className="sidebar-header row">
				<button className="btn secondary" style="flex: 1" onClick={resetConversation}><i
					className="ri-add-line"></i>开启新对话
				</button>
				<button className="ri-arrow-left-s-line btn ghost" title="收起侧边栏" onClick={toggleSidebar}></button>
			</div>
			{virtualConversationList}
			<div className="spacer"></div>
			<div className="sidebar-header row">
				<a style={{fontSize: "14px", userSelect: "none", fontWeight: 700, color: "var(--text)", flex: 1}}
				   ref={updateLink} target={"_blank"}>Aint | v{APP_VERSION}<span className="tooltip">{BUILD_NUMBER}</span></a>
				<button className="ri-wrench-line btn ghost" title="设置" onClick={() => settings.show()}></button>
			</div>
			<div className={"bg"} onClick={toggleSidebar}></div>
			{!auxSmallScreen && <div ref={resizeHandle} className={"resize ew"} style={"right:0"}></div>}
		</aside>
		<div ref={scroller} className="chat scroll"
			 onWheel.noPassive={e => {
				 lastScrollDirectionIsUp.value = e.deltaY < 0;
				 markdownTableScrollHandler(e);
			 }}
			 onTouchStart.passive={e => {
				 touchStartY = e.touches[0].clientY;
			 }}
			 onTouchMove.passive={e => {
				 const touchY = e.touches[0].clientY;
				 scrollActionHandler(touchY > touchStartY)
			 }}
		>
			<div ref={messagesPanel} className="panel no-messages">
				<MessageList messages={messages} navBar={true} />
			</div>
		</div>
	</>);

	if (!auxSmallScreen) {
		$watch($derived(config.sidebarWidth), () => {
			sidebar.style.width = config.sidebarWidth+"px";
		});
		resizeHandle.addEventListener("mousedown", () => {
			sidebar.classList.add("moving");
			virtualConversationList.vl.startMove();
			const onMove = event => {sidebar.style.width = Math.min(Math.max(event.clientX, 200), innerWidth * 0.5, 1024)+"px";};
			doc.addEventListener("mousemove", onMove);
			doc.addEventListener("mouseup", () => {
				doc.removeEventListener("mousemove", onMove);
				sidebar.classList.remove("moving");
				config.sidebarWidth = sidebar.offsetWidth;
				settings.sync(false, true);
				virtualConversationList.vl.attach(virtualConversationList, true);
			}, ONCE_EVENT);
		});
	}

	const [userInputComposer, backToBottomObserver] = createUserInputComposer(scroller);
	let sentinel = ref();
	appendChild(messagesPanel, <div ref={sentinel} className={"scroll-spy"} aria-hidden />);
	appendChild(messagesPanel, userInputComposer);

	$watch(messages, () => {
		messagesPanel.classList.toggle("no-messages", !messages.length);
	});

	return [
		App,
		scroller,
		(set, databaseError) => {
			settings = set;
			backToBottomObserver.observe(sentinel);

			addEventListener('beforeprint', e => {
				const chat = document.querySelector(".chat");
				chat.classList.add('print');
				chat.vl.resize();
				chat.lastElementChild.append(<div style={'display:flex;justify-content:center'}>包含AI生成内容，请仔细甄别。</div>);
			});
			addEventListener('afterprint', e => {
				const chat = document.querySelector(".chat");
				chat.classList.remove('print');
				chat.lastElementChild.lastElementChild.remove();
			});

			// 配置自动同步
			addEventListener("storage", (e) => {
				if (e.key === `${UC_PERSIST_STORE}:config`) queueMicrotask(() => settings.sync(false, true));
			});
			if (!config.name) config.name = "";
			settings.sync(true);

			if (config.checkUpdate) {
				checkUpdate().then((info) => {
					if (info.hasUpdate) {
						updateLink.href = info.releaseUrl;
						updateLink.title = "下载更新";
						updateLink.append(<sup title={"发布时间: "+info.publishedAt} style={"color:red"}>*v{info.latestVersion}已可用</sup>);
					}
				});
			}

			// Hash加载消息
			let id;
			const hash = location.hash.slice(1);
			if (hash.startsWith("!chat/")) {
				const id1 = parseInt(hash.slice(6));
				if (isFinite(id1) && id1 >= 0) id = id1;
			}

			listConversations().then(async arr => {
				if (!config.endpoint && !arr.length) import("./UserOnboard.js");

				if (id != null) {
					const cid = arr.findIndex(t => t.id === id);
					if (cid >= 0) {
						if (isIDB) {
							// idb 会一次拿到所有对话元数据，所以直接在这里读取就行
							selectedConversation.value = arr[cid];
						} else {
							arr[cid] = unconscious(selectedConversation);
							await sleep(0); // 等同一个批处理请求的getMessages回调结束
						}
					}
				}
				conversations.value = arr;

				const event = ['loaded'];
				EVENT_BUS.fire(event, $("app"));
			}, err => {
				if (err.error === "no such user") {
					setupDatabase();
				} else if (err.status === 401) {
					executeLogin(remoteDBUrl);
				} else {
					databaseError(err);
				}
			}).finally(playLoadedAnimation);

			let hookGetMessages = AS_IS;
			let prevId;
			$watch(selectedConversation, () => {
				const conv = unconscious(selectedConversation);
				const id = conv?.id;

				if (conv && !conv.ready) {
					if (prevId !== id) messages.value = [];

					if (id == null) {
						conv.ready = true;
						return
					}

					hookGetMessages(conv.temporary ? getMessages(conv) : fetchMessages(conv)).then(data => {
						conv.ready = true;

						if (unconscious(selectedConversation) === conv) {
							$update(selectedConversation);
							messages.value = data;
							scroller.scrollToBottom();
						}
					}, err => {
						if (unconscious(selectedConversation) !== conv) return;
						showToast("消息读取失败\n"+prettyError(err), "error", 30000);
						console.error(err);
						selectedConversation.value = null;
					});
				}

				history.replaceState(null, "", id != null ? "#!chat/"+id : "#");

				if (conv?.ready) {
					if (prevId !== id && !runningConversations.has(conv.id) && conv.resumeId) {
						const loop = !conv[LOCKED] && Date.now() - conv.time < 3600000;
						if (loop) showToast("继续意外中断的请求", 'ok');
						submitUserChatMessage(loop);
					}

					prevId = id;
				} else {
					prevId = null;
				}

				if (auxSmallScreen && !sidebar.style.display) toggleSidebar();
			}, false);

			if (!isIDB) {
				// 只有远程数据库需要在这里调用这个函数
				const wsConnected = initialize();

				// batch 优化 对话和消息放在同一个响应里
				if (id != null) {
					selectedConversation.value = {id, ready: false};

					hookGetMessages = async (promise) => {
						hookGetMessages = AS_IS;

						const messages = await promise;
						// 等待同步服务下发 LOCKED 对象
						await wsConnected;
						return messages;
					};
				}

				$watch(updateConversationUI, () => {
					const conv = unconscious(selectedConversation);
					if (conv?.[LOCKED] && conv.resumeId && !runningConversations.has(conv.id)) {
						submitUserChatMessage();
					}
				});
			}

			// autosave
			$watch(messages, () => {
				if (selectedConversation.ready) {
					const conv = unconscious(selectedConversation);
					if (unconscious(abortCompletion)) return;

					const time = conv.time;
					const promise = updateConversation(conv, unconscious(messages));
					// insert new record
					if (conv.id == null) promise.then(() => $update(selectedConversation));
					promise.then(() => {
						// move to front
						if (time !== conv.time) $update(updateConversationListUI);
					});
				}
			}, false);

			$watch($derived(config.allowHTMLTags), () => {
				setAllowHTMLTags(config.allowHTMLTags);
			})
		}
	];
};

const executeLogin = (server) => new Promise((resolve, reject) => {
	const abort = new AbortController;
	let modal;
	sseFetch(server+"login", { signal: abort.signal }, ({code, token, skip}) => {
		if (code) {
			modal = openModal({
				title: "交互式登录",
				message: "在服务端输入\n    /accept "+code+"\n以登录",
				onCancel: null,
				confirmMessage: "取消",
				accent: "danger",
				onConfirm() {
					abort.abort();
					showToast("注：如你已有PAT，可以刷新之后手动在设置内填写");
				}
			})
		}
		if (token || skip) {
			config.db_pat = token || "";
			requestIdleCallback(() => location.reload());
		}
	}).catch((err) => {
		if (err.status === 429) return setTimeout(() => executeLogin(server), Math.trunc(Math.random() * 2000));

		modal?.remove();
		if (err.name !== 'AbortError')
			showToast("登录失败\n"+prettyError(err), 'error', 3000);
		resolve(false);
	});
});

const setupDatabase = async () => {
	$("loading")?.remove();

	let apiEndpoint, defaultUser;
	const onConfirm = (value) => {
		let pat;
		[value, pat] = value.trim().split("@");
		if (!value) return false;

		if (!value.toLowerCase().startsWith("http") && !value.startsWith('/')) {
			if (!apiEndpoint) return false;
			value = apiEndpoint + "v2/"+encodeURIComponent(value);
		}
		if (!value.endsWith('/')) value += '/';

		config.db_servers = [value];
		if (pat) config.db_pat = pat;
		config._new = true;
		return executeLogin(value);
	};

	try {
		const resp = await fetch(location.href, { method: "HEAD" });
		apiEndpoint = resp.headers.get('X-Aint-Server');
		defaultUser = resp.headers.get('X-Aint-Guest');
		if (defaultUser) return onConfirm(defaultUser);
	} catch {}
	if (import.meta.env.DEV && !apiEndpoint) apiEndpoint = '/api/';

	openModal({
		type: "input",
		title: "连接数据库",
		message: `请输入${apiEndpoint ? "用户名" : "数据库服务地址"}。` + (DB_MODE === "mixed" && "\n点击取消使用本地数据库。"),
		//value: GLOBAL_SETTINGS.filter(s => s.id.startsWith("db_")),
		placeholder: (apiEndpoint ? "输入用户名（自动注册）" : ""),
		confirmMessage: "连接",
		onConfirm,
		onCancel(value) {
			if (DB_MODE !== 'mixed') return false;
			config.db_servers = [':idb:'];
			config._new = true;
			requestIdleCallback(() => location.reload());
		}
	});
};

// Mount
addEventListener("load", () => {
	const [app, messageContainer, initApp] = createApp();
	const wrapper = $("app");
	appendChildren(wrapper, app);

	$watch($derived(config.pausePolicy), () => {
		wrapper.classList.toggle('no-motion', config.pausePolicy === PP_UNATTENDED);
	});

	// 登录
	const serverCount = config.db_servers?.length;
	if (!isIDB && !serverCount) return setupDatabase();

	// 加载插件
	const tasks = [onPluginLoaded.catch(e => new Promise(resolve => {
		openModal({
			title: "插件出错",
			message: prettyError(e),
			confirmMessage: "禁用所有插件",
			cancelMessage: "忽略",
			onConfirm() {
				config.pluginOrder = [];
				requestIdleCallback(() => location.reload());
			},
			onCancel: resolve
		});
	}))];

	const onNetworkError = e => new Promise(resolve => {
		$("loading")?.remove();

		let statusCode = '';

		if (e.name === 'network_error') {
			statusCode = ' HTTP '+e.status;
			e = e.message;
		}

		openModal({
			title: "服务连接失败"+statusCode,
			message: prettyError(e),
			confirmMessage: "重试",
			cancelMessage: "忽略",
			onConfirm() {
				location.reload();
				return false;
			},
			onCancel: resolve
		});
	});

	// 连接数据库
	if (serverCount > 1 || isIDB) tasks.push(initialize(true).catch(onNetworkError));

	Promise.all(tasks).then(() => {
		if (isIDB) playLoadedAnimation();
		else EVENT_BUS.on('lea', playLoadedAnimation);

		// 初始化配置面板的DOM，必须在插件加载之后
		let toggleSettingUI = AS_IS;
		const settings = createSettingDialog(GLOBAL_SETTINGS, config, onSettingChanged);
		toggleSettingUI =  settings.showHide;
		/**
		 * @type CSSStyleDeclaration
		 */
		const rootStyle = document.querySelector(":root").style;

		/**
		 * @typedef {Array<string> | string | number | [number, number]} SomeType
		 * @param {string} id
		 * @param {SomeType} newValue
		 * @param {Record<string, SomeType>} oldValues
		 * @return {null|string}
		 */
		function onSettingChanged(id, newValue, oldValues) {
			if (oldValues[id] !== newValue) config._dirty = '*';
			config[CONFIG_VERSION] = (config[CONFIG_VERSION] || 0) + 1;

			EVENT_BUS.post(['settings', id], newValue, toggleSettingUI, oldValues);

			if (id === 'template') {
				try {
					const fn = Function("messages", "return " + (newValue || "messages.map(m => `${m.role}: ${m.content}`).join(\'\\n\\n\')"));
					fn([{role: "user",content:"a"}]).charAt(0);
					state.completionTemplate = fn;
				} catch (e) {
					if (oldValues) return e;
					showToast("无法实例化提示词模板: " + prettyError(e));
				}
			}
			if (id === 'width') rootStyle.setProperty("--panel-width", newValue + "px");
			if (id === 'modalities') toggleSettingUI('image', newValue.includes("image"));

			if (id === 'mode') {
				const isTextCompletion = newValue === 'completions';
				$("app").classList.toggle('tc', isTextCompletion);
				toggleSettingUI('template', isTextCompletion);
				toggleSettingUI('reasoning', !isTextCompletion);
				toggleSettingUI('canPrefill', !isTextCompletion);
				toggleSettingUI('forceThink', !isTextCompletion);
				toggleSettingUI('modalities', !isTextCompletion);
				toggleSettingUI('jsonSupport', !isTextCompletion);
				toggleSettingUI('prefillPath', !isTextCompletion && config.canPrefill);
				toggleSettingUI('reasoningEffort', false, true);
				toggleSettingUI('reasoningBudget', false, true);
			}
			if (id === 'generateTitle') toggleSettingUI('title', !!newValue);
			if (id === 'canPrefill') toggleSettingUI('prefillPath', !!newValue);
		}

		injectCommonDI(settings, messageContainer);
		EVENT_BUS.fire(['load'], wrapper);

		// 从数据库拉取数据
		initApp(settings, onNetworkError);
	});
}, ONCE_EVENT);

if (import.meta.env.DEV) {
	addEventListener("unhandledrejection", ev => {
		const e = ev.reason;
		if (typeof e === 'string') return;
		showToast("未捕获的异常\n"+prettyError(e), 'error', 30000);
	});
	if (location.pathname !== '/')
		location.pathname = "/";
}

addEventListener("keydown", e => {
	const btn = e.target;
	if (e.key === "Enter" && btn.matches("[tabindex=\"0\"]"))
		btn.click();
});

if (IS_ANDROID_BUILD) {
	setBackHandler(() => {
		if (closeTopLayer()) return true;
		if (unmaximizeFocusedWindow()) return true;
	});
}