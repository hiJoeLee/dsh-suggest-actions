/**
 * dsh-suggest-actions —— 客户端侧。
 *
 * 两处注册，分工明确：
 *   1. `tool.call.toolview`（工具卡片）——**静默采集**：把这一轮的建议记进插件内存，
 *      自己不显示任何东西（它在"过程组"里，折叠起来本来就看不见）。
 *   2. `conversation.chat.turnTail`（轮次尾部）——**显示按钮**。这个位置在
 *      `TurnTailNodeView` 里，和"点赞那排"同一个容器、排在它之前，
 *      **不在过程折叠范围内**，所以过程收起来它也露着。
 *
 * 采集与展示按 **sessionId + 轮次号** 配对：采集器从工具卡片的 block 上取轮次
 * （start 阶段自带 `turn`，result 阶段用 `callId` 回查），展示器从 `props.turn`
 * 上取（官方给的是 TurnLocation 对象，轮次号在 `.turn` 里）。轮次对不上就不画——
 * 宁可这一轮空着，也不能把别轮的建议画过来（2026-12 修的串轮 bug）。
 *
 * 依据（2026-09-26 读源码确认）：
 *   - 折叠用的是 HTML `hidden` 属性（`hidden": processHidden`），不是卸载，
 *     所以采集组件在被折叠时**仍然会渲染**，数据拿得到；
 *   - `turnTail` 由 `renderSlot("conversation.chat.turnTail", { turn, seq, openFile })`
 *     渲染，本身不带 sessionId，靠 `inject: (sessionId) => ...` 注入；
 *   - 点一下走 `conversation.input.shell(sessionId).actions` 的 setDraft + submit，
 *     和用户自己敲键盘是同一条路。
 *   3. 每条建议右侧还挂一个小按钮（输入框图标，见 `fillComposer`）：把这句话放进
 *      输入框、**不发送**，用户改完自己按回车。
 */
"use strict";
(() => {
	/** 视觉意图：回复下方的一排快速操作，安静但不隐形——浅灰底、无边框、13px。 */
	const CSS = [
		// 宽度：整列按"最长的那条标签"定宽（grid 的 max-content 列），几条按钮因此一样宽。
		// 全文要用 contain:inline-size 排除出宽度计算，否则它会把整列撑宽。
		".dsh-suggest{display:grid;grid-template-columns:max-content;align-items:start;gap:10px;padding:4px 0 2px}",
		".dsh-suggest-item{display:flex;flex-direction:column;gap:4px;min-width:0}",
		".dsh-suggest-line{display:flex;align-items:center;gap:8px;min-width:0}",
		".dsh-suggest-btn{display:flex;flex-direction:column;gap:4px;align-items:stretch;flex:1 1 auto;width:auto;min-width:0;max-width:min(100%,520px);box-sizing:border-box;padding:10px 14px;border:0;border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-interactive-bg-hover,#f1f2f4);color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:13px;line-height:1.5;text-align:left;cursor:pointer;transition:background 80ms}",
		".dsh-suggest-row{display:flex;align-items:center;gap:10px;min-width:0}",
		// 序号：实心圆、白字、不用描边。和按钮的浅灰底拉开层次，扫一眼就能对号。
		// 用中灰而不是深灰：深灰（#5a6068）在浅灰按钮上太抢眼，用户反馈"重了"；
		// 中灰（#8a9099）压得住白字，又不会把注意力从文字上抢走。
		// 底色写死、不跟主题变量：变量在暗色主题下会变成浅色，白字就糊了。
		// 所有序号一个颜色——推荐项由「推荐」徽标和置顶位置交代，序号只管标位置。
		".dsh-suggest-num{flex:none;display:inline-flex;align-items:center;justify-content:center;width:17px;height:17px;border-radius:999px;background:#8a9099;color:#fff;font-size:11px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}",
		".dsh-suggest-full{contain:inline-size;max-height:0;opacity:0;overflow:hidden;color:var(--dsw-alias-label-secondary,#6b6f76);font-size:12px;line-height:1.6;word-break:break-word;transition:max-height 160ms ease,opacity 160ms ease}",
		".dsh-suggest-item:hover .dsh-suggest-full,.dsh-suggest-item:focus-within .dsh-suggest-full{max-height:9em;opacity:1;overflow:auto}",
		".dsh-suggest-btn:hover{background:var(--dsw-alias-interactive-bg-active,#e4e6ea)}",
		".dsh-suggest-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}",
		".dsh-suggest-btn:disabled{opacity:.5;cursor:default}",
		// 填入按钮：把这条建议放进输入框，让用户改完自己发。常驻可见但低调，悬停提亮。
		".dsh-suggest-fill{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:pointer;opacity:.75;transition:background 80ms,color 80ms,opacity 80ms}",
		".dsh-suggest-fill:hover{background:var(--dsw-alias-interactive-bg-hover,#f1f2f4);color:var(--dsw-alias-label-primary,#1a1a1a);opacity:1}",
		".dsh-suggest-fill:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}",
		".dsh-suggest-fill:disabled{opacity:.4;cursor:default}",
		".dsh-suggest-fill svg{display:block}",
		".dsh-suggest-btn[data-recommended]{font-weight:600}",
		".dsh-suggest-rec{flex:none;font-size:11px;line-height:1.7;padding:0 7px;border-radius:999px;background:var(--dsw-alias-brand-primary,#4176e6);color:#fff}",
		".dsh-suggest-tag{flex:none;font-size:11px;line-height:1.7;padding:0 7px;border-radius:999px;background:var(--dsw-alias-interactive-bg-active,#e4e6ea);color:var(--dsw-alias-label-secondary,#6b6f76)}",
		".dsh-suggest-error{max-width:min(100%,520px);color:var(--dsw-alias-state-error-primary,#c0392b);font-size:12px;line-height:1.6;word-break:break-word}",
		".dsh-suggest-more{justify-self:start;display:inline-flex;align-items:center;gap:6px;padding:2px 6px;border:0;background:none;color:var(--dsw-alias-label-secondary,#6b6f76);font:inherit;font-size:12px;line-height:1.8;cursor:pointer;border-radius:var(--dsw-radius-sm,6px)}",
		".dsh-suggest-more:hover{color:var(--dsw-alias-label-primary,#1a1a1a);background:var(--dsw-alias-interactive-bg-hover,#f1f2f4)}",
		".dsh-suggest-more:disabled{opacity:.5;cursor:default}",
		".dsh-suggest-label{flex:1;min-width:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}",
		".dsh-suggest-arrow{flex:none;color:var(--dsw-alias-label-tertiary,currentColor);opacity:.7}"
	].join("");

	/** 官方 styles 服务优先，取不到就退回自己插一个 <style>。 */
	function installStyles(ctx) {
		try {
			const styles = ctx.get("styles");
			if (styles !== undefined && styles !== null && typeof styles.insert === "function") {
				styles.insert(CSS);
				return;
			}
		} catch {}
		try {
			const tag = document.createElement("style");
			tag.textContent = CSS;
			document.head.appendChild(tag);
		} catch {}
	}

	/**
	 * 数字键直接选建议：1–9 对应"眼前这组"的第几条。
	 *
	 * 三条规矩，都是为了不打扰正常使用：
	 * - 焦点在输入框 / 可编辑区时不响应——那时数字是给文字用的；
	 * - 带 Ctrl / Cmd / Alt 的按下不响应——那是别的快捷键；
	 * - 只认**视口内最后一组**按钮：滚到历史某轮时，按数字选的就是眼前这组；
	 *   视口里一组都没有就不响应，绝不"看不见却触发"。
	 *
	 * 走的是按钮自己的 click，和鼠标点是同一条路：防连点、失败提示、填入逻辑
	 * 都不用另写一份。
	 */
	function installShortcuts() {
		if (window.__dshSuggestShortcuts === true) return;
		window.__dshSuggestShortcuts = true;
		document.addEventListener("keydown", (event) => {
			if (event.defaultPrevented) return;
			if (event.ctrlKey || event.metaKey || event.altKey) return;
			const index = shortcutIndex(event.key);
			if (index === 0) return;
			if (isEditableNode(event.target)) return;
			const group = shortcutGroup();
			if (group === undefined) return;
			const button = group.querySelectorAll(".dsh-suggest-btn:not(:disabled)")[index - 1];
			if (button === undefined) return;
			event.preventDefault();
			button.click();
		}, true);
	}

	/** "1"–"9" 转成 1–9；其它键返回 0。 */
	function shortcutIndex(key) {
		if (typeof key !== "string" || key.length !== 1) return 0;
		const value = Number(key);
		return Number.isInteger(value) && value >= 1 && value <= 9 ? value : 0;
	}

	/** 焦点是不是落在"要打字"的地方。 */
	function isEditableNode(node) {
		if (node === null || typeof node !== "object") return false;
		const tag = String(node.tagName ?? "").toUpperCase();
		if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
		return node.isContentEditable === true;
	}

	/** 视口内最后一组建议；一组都看不见时返回 undefined。 */
	function shortcutGroup() {
		const viewport = window.innerHeight || document.documentElement.clientHeight || 0;
		let last;
		for (const group of document.querySelectorAll("[data-tool='suggest_actions']")) {
			const rect = group.getBoundingClientRect();
			if (rect.bottom > 0 && rect.top < viewport) last = group;
		}
		return last;
	}

	/** 宿主没给 document 事件能力时（单测替身就是这种）整段跳过，不去猜。 */
	function shortcutsSupported() {
		return typeof document !== "undefined" && document !== null
			&& typeof document.addEventListener === "function"
			&& typeof document.querySelectorAll === "function";
	}

	/**
	 * 读 host 交回来的最终列表：清洗、去重、排序、截断都由 host 定，界面照抄。
	 *
	 * 客户端 bundle 拿不到插件配置（`maxActions`），上限在本地算不出来；host 把结果随
	 * 工具结果一起送过来（`render` 里那段 JSON），规则因此只剩一份。
	 *
	 * ⚠️ 取不到就是空数组——**这里没有兜底**。真取不到，界面一条按钮都不会出现。
	 *
	 * @param block - toolview 组件拿到的 block。
	 * @returns 建议列表；取不到返回空数组。
	 */
	function readHostActions(block) {
		const content = block !== null && typeof block === "object" && "kind" in block ? block.content : undefined;
		if (!Array.isArray(content)) return [];
		for (const entry of content) {
			const parts = Array.isArray(entry?.content) ? entry.content : [entry];
			for (const part of parts) {
				if (typeof part?.text !== "string") continue;
				let parsed;
				try {
					parsed = JSON.parse(part.text);
				} catch {
					continue;
				}
				if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.actions)) {
					return parsed.actions;
				}
			}
		}
		return [];
	}

	/**
	 * 取会话输入框的 shell：会话、输入框服务都从 ctx 懒取，取不到就返回 undefined。
	 *
	 * @param ctx - 插件上下文。
	 * @param sessionId - 目标会话。
	 * @returns shell，或 undefined。
	 */
	function composerShell(ctx, sessionId) {
		const conversation = ctx.get("conversation");
		const input = conversation === undefined || conversation === null ? undefined : conversation.input;
		const shell = input !== undefined && input !== null && typeof input.shell === "function"
			? input.shell(sessionId)
			: undefined;
		return shell === undefined || shell === null ? undefined : shell;
	}

	/**
	* 用用户的身份发一条消息：写草稿 → 等草稿真的落定 → 提交。
	*
	* 两步之间必须等：setDraft 走 Lexical 的异步更新，而 submit 读的是编辑器投影，
	* 同一 tick 里连着调，提交上去的还是空草稿。
	*
	* @param ctx - 插件上下文。
	* @param sessionId - 目标会话。
	* @param text - 要发出去的文本。
	*/
	function sendAsUser(ctx, sessionId, text) {
		const shell = composerShell(ctx, sessionId);
		if (shell === undefined) throw new Error(`no composer shell for session "${sessionId}"`);
		const actions = shell.actions;
		const setDraft = actions !== undefined && actions !== null && typeof actions.setDraft === "function"
			? (value) => actions.setDraft(value)
			: typeof shell.setDraft === "function" ? (value) => shell.setDraft(value) : undefined;
		if (setDraft === undefined) throw new Error("composer shell exposes no setDraft");
		const submit = actions !== undefined && actions !== null && typeof actions.submit === "function"
			? () => actions.submit()
			: undefined;
		if (submit === undefined) throw new Error("composer shell exposes no submit");
		setDraft(text);
		let tries = 0;
		const settle = () => {
			let draft;
			try {
				draft = shell.state.getSnapshot().draft;
			} catch {
				draft = undefined;
			}
			if (draft === text || tries >= 12) {
				try {
					submit();
				} catch (error) {
					console.error("[dsh-suggest-actions] submit failed:", error);
				}
				return;
			}
			tries += 1;
			window.setTimeout(settle, 25);
		};
		window.setTimeout(settle, 0);
	}

	/** 点一条建议时真正要用的文本：优先 prompt，退回 label。 */
	function actionText(item) {
		return typeof item.prompt === "string" && item.prompt !== "" ? item.prompt : item.label;
	}

	/**
	* 把建议文本放进当前会话的输入框，**不发送**——用户改完自己按回车。
	*
	* 写进去之前先清空：输入框里原有的内容会被这句替换掉，不留上一句的尾巴。
	*
	* @param ctx - 插件上下文。
	* @param sessionId - 当前会话。
	* @param text - 要放进去的文本。
	*/
	function fillComposer(ctx, sessionId, text) {
		const shell = composerShell(ctx, sessionId);
		if (shell === undefined) throw new Error(`no composer shell for session "${sessionId}"`);
		const actions = shell.actions;
		const setDraft = actions !== undefined && actions !== null && typeof actions.setDraft === "function"
			? (value) => actions.setDraft(value)
			: typeof shell.setDraft === "function" ? (value) => shell.setDraft(value) : undefined;
		if (setDraft === undefined) throw new Error("composer shell exposes no setDraft");
		setDraft(text);
		if (typeof shell.focus === "function") shell.focus();
	}

	/** 填入图标：一个带光标的输入框——点它把建议写进下面那个输入框。 */
	function fillIcon(React) {
		return React.createElement("svg", {
			width: 16,
			height: 16,
			viewBox: "0 0 16 16",
			fill: "none",
			"aria-hidden": "true",
			focusable: "false"
		}, React.createElement("rect", {
			x: 1.9,
			y: 3.9,
			width: 12.2,
			height: 8.2,
			rx: 2.2,
			stroke: "currentColor",
			strokeWidth: 1.4
		}), React.createElement("path", {
			d: "M5.6 6.1v3.8",
			stroke: "currentColor",
			strokeWidth: 1.4,
			strokeLinecap: "round"
		}));
	}

	/**
	* 新建一个会话、把界面切过去，再把交接文本放进它的输入框。
	*
	* 为什么不用官方的 fork：fork 带的是整段历史，上下文一样长，省不下钱；
	* 这条要的是"从零开始、只带结论"。所以走 create——新会话落在同一个工作目录，
	* 文本只写进草稿、**不自动发送**，用户能看一眼、再补一句。
	*
	* @param ctx - 插件上下文。
	* @param sessionId - 当前会话，用它推出新会话该落在哪个目录。
	* @param text - 要带过去的文本。
	* @returns 新会话 id。
	*/
	function openNewSession(ctx, sessionId, text) {
		return (async () => {
			const sessions = ctx.get("sessions");
			if (sessions === undefined || sessions === null || typeof sessions.create !== "function") {
				throw new Error("会话服务不可用，建不了新会话");
			}
			const childId = await sessions.create(currentWorkspaceTarget(ctx, sessions, sessionId));
			const uiWorkspace = ctx.get("uiWorkspace");
			if (uiWorkspace !== undefined && uiWorkspace !== null && typeof uiWorkspace.openSession === "function") {
				uiWorkspace.openSession(childId);
			} else if (typeof sessions.open === "function") {
				sessions.open(childId);
			} else {
				throw new Error(`新会话 ${childId} 已建好，但没找到把它切到前台的办法`);
			}
			await fillDraft(ctx, childId, text);
			return childId;
		})();
	}

	/**
	* 新会话该落在哪儿：先按"当前会话所属的工作区"建，这样它会出现在侧栏同一组里；
	* 工作区读不到就退回当前会话的工作目录，再不行交给 create 用默认值。
	*
	* 为什么不是只给 cwd：官方自己人（ui-workspace）建会话时传的是 workspaceId。
	*
	* @param ctx - 插件上下文。
	* @param sessions - 会话服务。
	* @param sessionId - 当前会话。
	* @returns 传给 `sessions.create` 的参数对象。
	*/
	function currentWorkspaceTarget(ctx, sessions, sessionId) {
		const workspaceId = currentWorkspaceId(ctx, sessionId);
		if (workspaceId !== undefined) return { workspaceId };
		const cwd = currentCwd(sessions, sessionId);
		return cwd === undefined ? {} : { cwd };
	}

	/**
	* 从工作区列表里找当前会话属于哪一个。
	* 读不到不是错误，交给调用方退回别的办法，所以这里不抛。
	*
	* @param ctx - 插件上下文。
	* @param sessionId - 当前会话。
	* @returns 工作区 id，或 undefined。
	*/
	function currentWorkspaceId(ctx, sessionId) {
		const workspaces = ctx.get("workspaces");
		if (workspaces === undefined || workspaces === null || workspaces.list === undefined
			|| workspaces.list === null || typeof workspaces.list.getSnapshot !== "function") return undefined;
		const snapshot = workspaces.list.getSnapshot();
		const items = snapshot === undefined || snapshot === null || !Array.isArray(snapshot.items) ? [] : snapshot.items;
		const current = items.find((item) => item !== null && typeof item === "object"
			&& Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId));
		if (current === undefined || typeof current.workspaceId !== "string" || current.workspaceId === "") return undefined;
		return current.workspaceId;
	}

	/**
	* 读当前会话的工作目录，新会话照它落位。
	* 读不到就返回 undefined（交给 create 用默认目录）——这不是错误，所以不抛。
	*
	* @param sessions - 会话服务。
	* @param sessionId - 当前会话。
	* @returns 工作目录，或 undefined。
	*/
	function currentCwd(sessions, sessionId) {
		if (sessions.list === undefined || sessions.list === null || typeof sessions.list.getSnapshot !== "function") return undefined;
		const snapshot = sessions.list.getSnapshot();
		const summary = snapshot === undefined || snapshot === null || snapshot.byId === undefined ? undefined : snapshot.byId[sessionId];
		return summary === undefined || summary === null ? undefined : summary.cwd;
	}

	/**
	* 把文本写进目标会话的输入框，等到它真的落定。
	*
	* 新建出来的会话，输入框不是立刻就在的（要先挂载），所以这里轮询；
	* 轮询到期仍写不进去就抛错——静默失败会让用户以为"已经带过去了"。
	*
	* @param ctx - 插件上下文。
	* @param sessionId - 目标会话。
	* @param text - 要写进草稿的文本。
	* @returns 写入成功时以 sessionId 结算。
	*/
	function fillDraft(ctx, sessionId, text) {
		return new Promise((resolve, reject) => {
			let attempts = 0;
			const attempt = () => {
				let shell;
				try {
					shell = composerShell(ctx, sessionId);
				} catch (error) {
					reject(error);
					return;
				}
				if (shell !== undefined && shell !== null) {
					const actions = shell.actions;
					const setDraft = actions !== undefined && actions !== null && typeof actions.setDraft === "function"
						? (value) => actions.setDraft(value)
						: typeof shell.setDraft === "function" ? (value) => shell.setDraft(value) : undefined;
					if (setDraft !== undefined) {
						try {
							setDraft(text);
						} catch (error) {
							reject(error);
							return;
						}
						let draft;
						try {
							draft = shell.state.getSnapshot().draft;
						} catch {
							// 读不到状态就按写入成功算：setDraft 已经调用过了。
							draft = undefined;
						}
						if (draft === undefined || draft === text) {
							resolve(sessionId);
							return;
						}
					}
				}
				attempts += 1;
				if (attempts > NEW_SESSION_WAIT_TRIES) {
					reject(new Error("新会话的输入框一直没准备好，交接内容没能带过去"));
					return;
				}
				window.setTimeout(attempt, NEW_SESSION_WAIT_MS);
			};
			attempt();
		});
	}

	/**
	 * 按**轮次**存建议：`sessionId#turn` → 建议列表。
	 *
	 * 2026-12 改成按轮次绑定。原先按会话只存一份，而 `turnTail` 每一轮都会
	 * 渲染一次，于是每个历史轮次都画出"最新一轮"的按钮、点过也不消失
	 * （GitHub issue #1 / #2 报的就是这个，两个人的复现一致）。
	 */
	const suggestionsByTurn = new Map();
	/** `sessionId|callId` → 轮次号：工具卡片 start 阶段记下，result 阶段取用。 */
	const turnByCall = new Map();
	/** `sessionId#turn` → 展示器订阅回调；采集器后到时主动通知。 */
	const turnListeners = new Map();
	/**
	 * sessionId → Map<callId, { seq, actions }>：**拿不到轮次**的建议暂存在这。
	 *
	 * 为什么会有这种情况：刷新页面 / 重新打开旧会话时，工具卡片可能直接以
	 * result 形式出现（没有经过 start 阶段），而 result 的 block 上没有 turn。
	 * 这类建议按"结果事件的 seq 落在哪一轮的区间里"由展示器认领——seq 是持久
	 * 数据，不依赖渲染顺序。认领不了就永远不显示，绝不猜。
	 */
	const unboundBySession = new Map();
	/** 空结果共用一份，避免每次读取都产生新数组、白触发一次重渲染。 */
	const NO_ACTIONS = [];
	/** sessionId → 展示器回调：暂存区有变化时叫醒它们来认领。 */
	const sessionListeners = new Map();

	function turnKey(sessionId, turn) {
		return `${sessionId}#${turn}`;
	}

	/**
	* 取轮次号。
	*
	* 官方传给 `conversation.chat.turnTail` 的 `turn` 是 **TurnLocation 对象**
	* （轮次号在它的 `.turn` 上），不是数字——按 `typeof turn === "number"` 判断
	* 会恒为 undefined，按钮会全部消失。数字形式一并兼容，免得两边的版本对不上。
	*
	* @param value - `props.turn`（TurnLocation）或直接给的轮次号。
	* @returns 轮次号，取不到返回 undefined。
	*/
	function turnNumber(value) {
		if (typeof value === "number" && Number.isFinite(value)) return value;
		if (value !== null && typeof value === "object"
			&& typeof value.turn === "number" && Number.isFinite(value.turn)) return value.turn;
		return undefined;
	}

	/** 采集组件在渲染时调用：把**这一轮**的建议记下来，并叫醒已经挂载的展示器。 */
	function remember(sessionId, turn, actions) {
		if (typeof sessionId !== "string" || sessionId === "") return;
		if (typeof turn !== "number" || !Number.isFinite(turn)) return;
		if (!Array.isArray(actions) || actions.length === 0) return;
		const key = turnKey(sessionId, turn);
		const previous = suggestionsByTurn.get(key);
		if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(actions)) return;
		suggestionsByTurn.set(key, actions);
		const listeners = turnListeners.get(key);
		if (listeners !== undefined) for (const notify of listeners) notify();
	}

	/**
	* 读出某一轮的建议：先按轮次号精确取；取不到再让**这一轮的 seq 区间**认领暂存区里的。
	*
	* 轮次号缺失且没有区间时返回空：宁可这一轮没有按钮，也不显示别轮的——
	* 那才是被报的 bug。
	*
	* @param sessionId - 目标会话。
	* @param turn - 轮次号（number）。
	* @param bounds - 这一轮事件 seq 的闭开区间 `{ start, end }`，取不到就 undefined。
	* @returns 建议列表。
	*/
	function take(sessionId, turn, bounds) {
		if (typeof sessionId !== "string" || sessionId === "") return NO_ACTIONS;
		if (typeof turn !== "number" || !Number.isFinite(turn)) return NO_ACTIONS;
		const key = turnKey(sessionId, turn);
		const known = suggestionsByTurn.get(key);
		if (known !== undefined) return known;
		if (bounds === undefined) return NO_ACTIONS;
		const unbound = unboundBySession.get(sessionId);
		if (unbound === undefined) return NO_ACTIONS;
		let claimed;
		for (const [callId, entry] of unbound) {
			if (entry.seq <= bounds.start || entry.seq > bounds.end) continue;
			if (claimed === undefined || entry.seq > claimed.entry.seq) claimed = { callId, entry };
		}
		if (claimed === undefined) return NO_ACTIONS;
		// 认领即转正：写进精确轮次、从暂存区删掉，免得被别的轮次再认领一次。
		unbound.delete(claimed.callId);
		if (unbound.size === 0) unboundBySession.delete(sessionId);
		suggestionsByTurn.set(key, claimed.entry.actions);
		return claimed.entry.actions;
	}

	/**
	* 取这一轮的 seq 区间：`turn/start` 到 `turn/end` 之间。
	*
	* 官方给的 `turn` 是 TurnLocation，里面的 `start` / `end` 就是两个端点事件。
	* 拿不到（早期轮次被裁出窗口）就返回 undefined，这一轮不认领任何东西。
	*
	* @param location - `props.turn`（TurnLocation）。
	* @returns `{ start, end }`，取不到返回 undefined。
	*/
	function turnBounds(location) {
		if (location === null || typeof location !== "object") return undefined;
		const start = location.start;
		const end = location.end;
		if (start === null || typeof start !== "object" || end === null || typeof end !== "object") return undefined;
		if (typeof start.seq !== "number" || typeof end.seq !== "number") return undefined;
		return { start: start.seq, end: end.seq };
	}

	/** 采集器拿不到轮次时调用：先存进暂存区，等某一轮的 seq 区间来认领。 */
	function rememberUnbound(sessionId, callId, seq, actions) {
		if (typeof sessionId !== "string" || sessionId === "") return;
		if (typeof seq !== "number" || !Number.isFinite(seq)) return;
		if (!Array.isArray(actions) || actions.length === 0) return;
		let unbound = unboundBySession.get(sessionId);
		if (unbound === undefined) {
			unbound = new Map();
			unboundBySession.set(sessionId, unbound);
		}
		unbound.set(callId === "" ? `seq:${seq}` : callId, { seq, actions });
		const listeners = sessionListeners.get(sessionId);
		if (listeners !== undefined) for (const notify of listeners) notify();
	}

	/**
	* 订阅某一轮：采集器写入后回调。返回取消订阅的函数。
	*
	* 采集器挂在工具卡片上、展示器挂在轮次尾部，两个组件谁先渲染没有保证。
	* 靠定时轮询兜底会漏掉"晚于轮询窗口才落地"的那些轮次（表现为有的轮次有
	* 按钮、有的没有），所以改为写入时主动通知。
	*
	* @param sessionId - 目标会话。
	* @param turn - 轮次号（number）。
	* @param notify - 有新数据时调用。
	* @returns 取消订阅。
	*/
	function subscribe(sessionId, turn, notify) {
		if (typeof sessionId !== "string" || sessionId === "") return () => {};
		if (typeof turn !== "number" || !Number.isFinite(turn)) return () => {};
		const key = turnKey(sessionId, turn);
		let listeners = turnListeners.get(key);
		if (listeners === undefined) {
			listeners = new Set();
			turnListeners.set(key, listeners);
		}
		listeners.add(notify);
		return () => {
			listeners.delete(notify);
			if (listeners.size === 0) turnListeners.delete(key);
		};
	}

	/** 订阅整个会话：暂存区有新东西时叫醒展示器去认领。返回取消订阅的函数。 */
	function subscribeSession(sessionId, notify) {
		if (typeof sessionId !== "string" || sessionId === "") return () => {};
		let listeners = sessionListeners.get(sessionId);
		if (listeners === undefined) {
			listeners = new Set();
			sessionListeners.set(sessionId, listeners);
		}
		listeners.add(notify);
		return () => {
			listeners.delete(notify);
			if (listeners.size === 0) sessionListeners.delete(sessionId);
		};
	}
	/**
	* 点击逻辑：防连点 + 分发。
	*
	* 两条路：
	*   - 普通建议 —— 把句子作为用户消息发在当前会话（`sendAsUser`）。
	*   - `opensNewSession` —— 新建会话、切过去、把文本放进那边的草稿。
	*
	* 两条路的失败都要让人看见：只往控制台写一句，用户会以为已经生效了。
	*
	* @param React - 官方 React。
	* @param ctx - 插件上下文。
	* @param sessionId - 当前会话。
	* @returns [进行中, 点击处理, 填入输入框, 失败文案]。
	*/
	function usePicker(React, ctx, sessionId) {
		const [pending, setPending] = React.useState(false);
		const [failure, setFailure] = React.useState("");
		const busy = React.useRef(false);
		const settle = () => {
			busy.current = false;
			setPending(false);
		};
		const pick = (item) => {
			if (busy.current || sessionId === "") return;
			busy.current = true;
			setPending(true);
			setFailure("");
			const text = actionText(item);
			if (item.opensNewSession === true) {
				openNewSession(ctx, sessionId, text).then(settle, (error) => {
					console.error("[dsh-suggest-actions] open new session failed:", error);
					setFailure(errorMessage(error));
					settle();
				});
				return;
			}
			try {
				sendAsUser(ctx, sessionId, text);
			} catch (error) {
				console.error("[dsh-suggest-actions] send failed:", error);
				setFailure(errorMessage(error));
			}
			window.setTimeout(settle, 900);
		};
		const fill = (item) => {
			if (sessionId === "") return;
			try {
				fillComposer(ctx, sessionId, actionText(item));
				setFailure("");
			} catch (error) {
				console.error("[dsh-suggest-actions] fill composer failed:", error);
				setFailure(errorMessage(error));
			}
		};
		return [pending, pick, fill, failure];
	}

	/** 失败的文案：说清哪儿错了，别只给个"出错了"。 */
	function errorMessage(error) {
		if (error !== null && typeof error === "object" && typeof error.message === "string" && error.message !== "") {
			return error.message;
		}
		return String(error);
	}

	/** 采集器：挂在工具卡片上，只记数据，不画东西。 */
	function createCapture(React, ctx) {
		return function SuggestActionsCapture(props) {
			const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
			const callId = typeof props.callId === "string" ? props.callId : "";
			const block = props.block;
			// start 阶段的 block 自带 turn（ToolCallHead 里有 turn，是数字）；
			// result 阶段的 block 没有这个字段，用 callId 回查 start 时记下的那个。
			const blockTurn = block !== null && typeof block === "object" ? turnNumber(block.turn) : undefined;
			const callKey = `${sessionId}|${callId}`;
			if (blockTurn !== undefined && callId !== "") turnByCall.set(callKey, blockTurn);
			// 规则只有一份，在 host：这里只把 host 交回来的列表记下来。
			const actions = readHostActions(block);
			if (actions.length === 0) return null;
			// 两处都拿不到轮次就退到暂存区：刷新页面后工具卡片可能只有 result
			// （没有经过 start），这类建议靠结果事件的 seq 让对应轮次来认领。
			const turn = blockTurn !== undefined ? blockTurn : turnByCall.get(callKey);
			if (turn !== undefined) {
				remember(sessionId, turn, actions);
			} else {
				rememberUnbound(sessionId, callId, typeof block.seq === "number" ? block.seq : undefined, actions);
			}
			return null;
		};
	}

	/**
	 * 默认直接露出几条，其余折叠起来。
	 *
	 * 2026-09-30 从 3 改成 5：单轮上限本来就是 5（立场五档各一条），阈值设成 3
	 * 会让界面上永远只有 3 个按钮、多出来的要点一下才看得见——用户连着两轮
	 * 反馈"最多只能看到 3 个"。设成 5 等于默认铺开；折叠这段逻辑留着，给
	 * 以后上限被调高（配置到 6）时用。
	 */
	const VISIBLE_ACTIONS = 5;

	/** 新会话的输入框要等它挂载：最多等 40 × 100ms = 4 秒。 */
	const NEW_SESSION_WAIT_TRIES = 40;
	const NEW_SESSION_WAIT_MS = 100;

	/**
	 * 界面文案：只分中英两套，够用就行，不引翻译框架。
	 *
	 * ⚠️ 组件的 props 里其实带了官方翻译入口 `t`（插件笔记里记着这一条），但它的
	 * 词条格式还没查清，所以这里先按界面语言自己判断；查清之后可以整段换掉。
	 * 判断不出语言时按中文——那是原来的行为。
	 */
	function uiStrings() {
		const lang = String(document.documentElement?.lang || window.navigator?.language || "").toLowerCase();
		const zh = lang === "" || lang.startsWith("zh");
		return zh
			? { recommended: "推荐", newSession: "新会话", failed: "没能带过去：", more: (n) => `还有 ${n} 条`, less: "收起", fillHint: "填入输入框，改完再发" }
			: { recommended: "Recommended", newSession: "New session", failed: "Could not carry it over: ", more: (n) => `${n} more`, less: "Show less", fillHint: "Put in the message box to edit before sending" };
	}

	/**
	 * 一条建议：序号 + 按钮 + 悬停展开的全文。
	 *
	 * 序号除了标位置，还是键盘的对应物——按同名数字键就选中这一条（见 installShortcuts）。
	 * 它是 `aria-hidden` 的：屏幕阅读器读一遍"1 好的，提交吧"没有意义，键盘可达性由
	 * 按钮本身的 `aria-keyshortcuts` 交代。
	 *
	 * 全文**放在按钮外面**（做按钮的兄弟节点）：一是不参与按钮宽度计算，二展开之后
	 * 点它不会误发——它原先长在按钮里，想选中文字复制一下都会点出去。
	 */
	function actionItem(React, item, key, number, pending, pick, fill, text) {
		// 只有确实比标签更长、内容也不同的 prompt 才值得展开；缺省时发送的就是 label 本身。
		const full = typeof item.prompt === "string" && item.prompt !== "" && item.prompt !== item.label
			? item.prompt
			: undefined;
		return React.createElement("div", {
			key,
			className: "dsh-suggest-item"
		}, React.createElement("div", {
			className: "dsh-suggest-line"
		}, React.createElement("button", {
			type: "button",
			className: "dsh-suggest-btn",
			"data-recommended": item.recommended === true ? "" : undefined,
			"aria-keyshortcuts": String(number),
			disabled: pending,
			onClick: () => pick(item)
		}, React.createElement("span", {
			className: "dsh-suggest-row"
		}, React.createElement("span", {
			className: "dsh-suggest-num",
			"aria-hidden": "true"
		}, String(number)), React.createElement("span", {
			className: "dsh-suggest-label", title: item.label
		}, item.label), item.opensNewSession === true ? React.createElement("span", {
			className: "dsh-suggest-tag"
		}, text.newSession) : null, item.recommended === true ? React.createElement("span", {
			className: "dsh-suggest-rec"
		}, text.recommended) : null, React.createElement("span", {
			className: "dsh-suggest-arrow",
			"aria-hidden": "true"
		}, "\u2192"))), React.createElement("button", {
			type: "button",
			className: "dsh-suggest-fill",
			title: text.fillHint,
			"aria-label": text.fillHint,
			disabled: pending,
			onClick: () => fill(item)
		}, fillIcon(React))), full === undefined ? null : React.createElement("span", {
			className: "dsh-suggest-full"
		}, full));
	}

	/** 展示器：挂在轮次尾部，画按钮；只画**这一轮**的建议。 */
	function createTail(React, ctx) {
		return function SuggestActionsTail(props) {
			const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
			const turn = turnNumber(props.turn);
			const bounds = turnBounds(props.turn);
			const [items, setItems] = React.useState(() => take(sessionId, turn, bounds));
			// 展开状态**故意不记忆**：组件重新挂载（滚动、切会话回来）就回到收起，
			// 否则历史轮次会把"还有 N 条"全撑开，屏幕很快失控。
			const [expanded, setExpanded] = React.useState(false);
			// 采集器可能比这里晚渲染：挂载时先补读一次，再订阅——
			// 这一轮有新写入（精确轮次）或暂存区多了待认领的建议，都重读一次。
			React.useEffect(() => {
				setItems(take(sessionId, turn, bounds));
				const offTurn = subscribe(sessionId, turn, () => setItems(take(sessionId, turn, bounds)));
				const offSession = subscribeSession(sessionId, () => setItems(take(sessionId, turn, bounds)));
				return () => {
					offTurn();
					offSession();
				};
			}, [sessionId, turn]);
			const [pending, pick, fill, failure] = usePicker(React, ctx, sessionId);
			if (items.length === 0) return null;
			const text = uiStrings();
			const overflow = items.length > VISIBLE_ACTIONS;
			const visible = expanded || !overflow ? items : items.slice(0, VISIBLE_ACTIONS);
			const children = visible.map((item, index) => actionItem(React, item, `a${index}`, index + 1, pending, pick, fill, text));
			if (failure !== "") children.push(React.createElement("div", {
				key: "failure",
				className: "dsh-suggest-error"
			}, `${text.failed}${failure}`));
			if (overflow) children.push(React.createElement("button", {
				key: "toggle",
				type: "button",
				className: "dsh-suggest-more",
				disabled: pending,
				onClick: () => setExpanded(!expanded)
			}, expanded ? `${text.less} \u25B4` : `${text.more(items.length - VISIBLE_ACTIONS)} \u25BE`));
			return React.createElement("div", {
				className: "dsh-suggest",
				"data-tool": "suggest_actions"
			}, children);
		};
	}

	window.__ModuleLoader__.load({
		id: "dsh-suggest-actions",
		factory: (require) => {
			const React = require("react");
			return {
				name: "dsh-suggest-actions",
				inject: ["slots"],
				apply(ctx) {
					installStyles(ctx);
					if (shortcutsSupported()) installShortcuts();
					ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
						name: "tool.call.toolview",
						key: "suggest_actions"
					}, createCapture(React, ctx)));
					ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
						name: "conversation.chat.turnTail",
						id: "suggest-actions",
						inject: (sessionId) => ({ sessionId })
					}, createTail(React, ctx)));
				}
			};
		}
	});
})();
