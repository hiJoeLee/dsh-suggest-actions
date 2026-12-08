/**
 * 界面侧"按轮次绑定建议"的单测。
 *
 * 为什么不用真 React：插件的客户端代码是一段要挂到宿主里的 IIFE，没有可独立
 * 渲染的入口。这里给一个最小 React（useState / useEffect / useRef / memo /
 * createElement）把它加载起来，直接驱动两个槽位组件——采集器与展示器——
 * 断言"哪一轮显示哪一组按钮"。
 *
 * 跑：node --test test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";

// ---------- 最小 React ----------

function createReact() {
	let current = null;
	const sameDeps = (left, right) => {
		if (left === undefined || right === undefined) return false;
		if (left.length !== right.length) return false;
		return left.every((value, index) => Object.is(value, right[index]));
	};
	const React = {
		createElement(type, props, ...children) {
			return { type, props: { ...(props ?? {}), children } };
		},
		memo: (component) => component,
		useState(initial) {
			const fiber = current;
			const slot = fiber.index++;
			if (!(slot in fiber.state)) fiber.state[slot] = typeof initial === "function" ? initial() : initial;
			const set = (next) => {
				fiber.state[slot] = typeof next === "function" ? next(fiber.state[slot]) : next;
				fiber.dirty = true;
			};
			return [fiber.state[slot], set];
		},
		useRef(initial) {
			const fiber = current;
			const slot = fiber.index++;
			if (!(slot in fiber.state)) fiber.state[slot] = { current: initial };
			return fiber.state[slot];
		},
		useEffect(fn, deps) {
			const fiber = current;
			const slot = fiber.index++;
			const previous = fiber.effects[slot];
			if (previous === undefined || !sameDeps(previous.deps, deps)) {
				fiber.pending.push({ slot, fn, deps });
			}
		},
		__flush(fiber, props) {
			let vnode;
			let guard = 0;
			do {
				fiber.dirty = false;
				fiber.index = 0;
				fiber.pending = [];
				current = fiber;
				vnode = fiber.component(props);
				const pending = fiber.pending;
				fiber.pending = [];
				current = null;
				for (const item of pending) {
					const previous = fiber.effects[item.slot];
					if (previous !== undefined && typeof previous.cleanup === "function") previous.cleanup();
					const cleanup = item.fn();
					fiber.effects[item.slot] = { deps: item.deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
				}
			} while (fiber.dirty && guard++ < 20);
			return vnode;
		}
	};
	return React;
}

const React = createReact();

// ---------- 宿主替身 ----------

globalThis.window = {
	__ModuleLoader__: { load(spec) { window.__spec = spec; } },
	setTimeout: (fn) => setTimeout(fn, 0),
	navigator: { language: "zh-CN" }
};
globalThis.document = {
	documentElement: { lang: "zh-CN" },
	head: { appendChild() {} },
	createElement: () => ({})
};

await import("../lib/client.js");

const registry = new Map();
const ctx = {
	get(name) { return name === "styles" ? { insert() {} } : undefined; },
	slots: {
		inject(_name, callback) { callback(); },
		register(spec, component) {
			registry.set(spec.name, component);
			return () => {};
		}
	}
};
window.__spec.factory((name) => {
	if (name !== "react") throw new Error(`测试里没准备 ${name}`);
	return React;
}).apply(ctx);

const Capture = registry.get("tool.call.toolview");
const Tail = registry.get("conversation.chat.turnTail");
assert.ok(Capture !== undefined && Tail !== undefined, "两个槽位组件都应注册成功");

// ---------- 驱动 ----------

/** 采集器：渲染一次（等于宿主更新了一次工具卡片）。 */
function mountCapture(props) {
	const fiber = { component: Capture, state: {}, effects: {}, index: 0, pending: [], dirty: false };
	React.__flush(fiber, props);
}

/** 展示器：挂载后返回一个可重复渲染的句柄。 */
function mountTail(props) {
	const fiber = { component: Tail, state: {}, effects: {}, index: 0, pending: [], dirty: false };
	React.__flush(fiber, props);
	return {
		get vnode() { return React.__flush(fiber, props); },
		unmount() {
			for (const slot of Object.keys(fiber.effects)) {
				const entry = fiber.effects[slot];
				if (entry !== undefined && typeof entry.cleanup === "function") entry.cleanup();
			}
		}
	};
}

/** 一轮里的工具调用：start 带 turn，result 不带 turn 但带结果内容。 */
function startProps(sessionId, callId, turn) {
	return { sessionId, callId, toolName: "suggest_actions", phase: "start", block: { phase: "start", callId, name: "suggest_actions", turn, step: 0, time: 0, subCalls: [], args: {} } };
}

function resultProps(sessionId, callId, labels, seq = 1) {
	const actions = labels.map((label) => ({ label }));
	const text = JSON.stringify({ actions });
	return {
		sessionId,
		callId,
		toolName: "suggest_actions",
		phase: "result",
		block: { kind: "tool-result", callId, name: "suggest_actions", seq, time: 0, content: [{ content: [{ text }] }], subCalls: [] }
	};
}

/** 轮次尾部：官方传的是 TurnLocation 对象，轮次号在 .turn 上。 */
function tailProps(sessionId, turn, range) {
	const location = { turn, steps: [] };
	if (range !== undefined) {
		// TurnLocation 里带着这一轮两端的会话事件，用于按 seq 认领。
		location.start = { seq: range[0], type: "turn/start" };
		location.end = { seq: range[1], type: "turn/end" };
	}
	return { sessionId, turn: location, seq: range === undefined ? 0 : range[1], openFile() {} };
}

/** 在按钮内部找标签文本（按 className 找，不依赖固定层数：0.1.18 在标签前插了序号）。 */
function labelOf(button) {
	let found;
	const walk = (node) => {
		if (found !== undefined || node === null || typeof node !== "object") return;
		if (Array.isArray(node)) { node.forEach(walk); return; }
		if (node.props !== undefined && node.props.className === "dsh-suggest-label") {
			found = node.props.title;
			return;
		}
		walk(node.props?.children);
	};
	walk(button.props.children);
	return found;
}

/** 数一下渲染结果里画了几个建议按钮。 */
function buttonLabels(vnode) {
	if (vnode === null || vnode === undefined) return [];
	const found = [];
	const walk = (node) => {
		if (node === null || typeof node !== "object") return;
		if (Array.isArray(node)) { node.forEach(walk); return; }
		if (node.props !== undefined && node.props.className === "dsh-suggest-btn") {
			found.push(labelOf(node) ?? "<没有标签>");
			return;
		}
		walk(node.props?.children);
	};
	walk(vnode);
	return found;
}

/** 收集所有建议按钮上的某个 prop（用来断言序号与快捷键标注）。 */
function buttonProps(vnode, propName) {
	const found = [];
	const walk = (node) => {
		if (node === null || typeof node !== "object") return;
		if (Array.isArray(node)) { node.forEach(walk); return; }
		if (node.props !== undefined && node.props.className === "dsh-suggest-btn") {
			found.push(node.props[propName]);
			return;
		}
		walk(node.props?.children);
	};
	walk(vnode);
	return found;
}

/** 走完一轮：先 start 再 result。 */
function runTurn(sessionId, callId, turn, labels) {
	mountCapture(startProps(sessionId, callId, turn));
	mountCapture(resultProps(sessionId, callId, labels));
}

// ---------- 用例 ----------

test("建议只出现在产生它的那一轮，历史轮次不再显示", () => {
	runTurn("s-a", "c-1", 1, ["第一轮的建议"]);
	const first = mountTail(tailProps("s-a", 1));
	const second = mountTail(tailProps("s-a", 2));
	assert.deepEqual(buttonLabels(first.vnode), ["第一轮的建议"]);
	assert.deepEqual(buttonLabels(second.vnode), [], "没产生建议的那一轮不该有按钮");
});

test("两轮各有一组建议时，各显示各的，不串轮", () => {
	runTurn("s-b", "c-2", 1, ["第一轮的 A"]);
	runTurn("s-b", "c-3", 2, ["第二轮 B"]);
	const first = mountTail(tailProps("s-b", 1));
	const second = mountTail(tailProps("s-b", 2));
	assert.deepEqual(buttonLabels(first.vnode), ["第一轮的 A"]);
	assert.deepEqual(buttonLabels(second.vnode), ["第二轮 B"]);
});

test("采集器晚于展示器渲染时，展示器靠订阅补上", () => {
	const tail = mountTail(tailProps("s-c", 1));
	assert.deepEqual(buttonLabels(tail.vnode), []);
	mountCapture(startProps("s-c", "c-4", 1));
	mountCapture(resultProps("s-c", "c-4", ["迟到的建议"]));
	assert.deepEqual(buttonLabels(tail.vnode), ["迟到的建议"]);
});

test("result 阶段沿用 start 阶段记下的轮次", () => {
	mountCapture(startProps("s-d", "c-5", 3));
	// 直接把 result 交给采集器，而它自己没有 turn 字段。
	mountCapture(resultProps("s-d", "c-5", ["来自第三轮"]));
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-d", 3)).vnode), ["来自第三轮"]);
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-d", 2)).vnode), [], "别的轮次仍是空的");
});

test("拿不到轮次时不显示，也不许挂到最新一轮上", () => {
	mountCapture(resultProps("s-e", "c-6", ["来路不明"]));
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-e", 1)).vnode), []);
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-e", 2)).vnode), []);
});

test("props.turn 是数字时同样可用（兼容两边的版本差异）", () => {
	runTurn("s-f", "c-7", 4, ["数字轮次"]);
	const tail = mountTail({ sessionId: "s-f", turn: 4, seq: 0, openFile() {} });
	assert.deepEqual(buttonLabels(tail.vnode), ["数字轮次"]);
});

test("同一组建议重复采集不会画出两份", () => {
	runTurn("s-g", "c-8", 1, ["唯一一组"]);
	mountCapture(resultProps("s-g", "c-8", ["唯一一组"]));
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-g", 1)).vnode), ["唯一一组"]);
});

test("两个会话的同一轮次号不会互相串", () => {
	runTurn("s-h", "c-9", 1, ["会话一的建议"]);
	runTurn("s-i", "c-10", 1, ["会话二的建议"]);
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-h", 1)).vnode), ["会话一的建议"]);
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-i", 1)).vnode), ["会话二的建议"]);
});

test("刷新后只有 result（没有 start）时，按 seq 区间认领到正确轮次", () => {
	mountCapture(resultProps("s-j", "c-11", ["恢复出来的建议"], 40));
	const first = mountTail(tailProps("s-j", 1, [10, 20]));
	const second = mountTail(tailProps("s-j", 2, [20, 50]));
	assert.deepEqual(buttonLabels(first.vnode), [], "seq 不在这一轮里，不认领");
	assert.deepEqual(buttonLabels(second.vnode), ["恢复出来的建议"]);
});

test("暂存区的建议后到时，已经在屏幕上的那一轮会补上", () => {
	const tail = mountTail(tailProps("s-k", 1, [10, 50]));
	assert.deepEqual(buttonLabels(tail.vnode), []);
	mountCapture(resultProps("s-k", "c-12", ["后来的"], 30));
	assert.deepEqual(buttonLabels(tail.vnode), ["后来的"]);
});

test("认领过的建议不会再被别的轮次认领一次", () => {
	mountCapture(resultProps("s-l", "c-13", ["只属于第二轮"], 30));
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-l", 2, [20, 40])).vnode), ["只属于第二轮"]);
	assert.deepEqual(buttonLabels(mountTail(tailProps("s-l", 3, [40, 60])).vnode), []);
});

// ---------- 序号与快捷键标注 ----------

/** 收集界面上画出来的序号文本，按渲染顺序。 */
function numberTexts(vnode) {
	const found = [];
	const walk = (node) => {
		if (node === null || typeof node !== "object") return;
		if (Array.isArray(node)) { node.forEach(walk); return; }
		if (node.props !== undefined && node.props.className === "dsh-suggest-num") {
			const kids = Array.isArray(node.props.children) ? node.props.children : [node.props.children];
			found.push(String(kids[0]));
			return;
		}
		walk(node.props?.children);
	};
	walk(vnode);
	return found;
}

test("每条建议带从 1 开始的序号，并把同一个数字标成快捷键", () => {
	runTurn("s-num", "c-num", 1, ["甲", "乙", "丙"]);
	const tail = mountTail(tailProps("s-num", 1));
	assert.deepEqual(numberTexts(tail.vnode), ["1", "2", "3"]);
	assert.deepEqual(buttonProps(tail.vnode, "aria-keyshortcuts"), ["1", "2", "3"]);
});

test("序号放在标签前面：扫读时先看到第几条，再看到内容", () => {
	runTurn("s-num2", "c-num2", 1, ["唯一一条"]);
	const tail = mountTail(tailProps("s-num2", 1));
	const row = findRow(tail.vnode);
	assert.equal(row[0].props.className, "dsh-suggest-num", "序号应是这一行的第一个元素");
	assert.equal(row[1].props.className, "dsh-suggest-label", "标签紧随其后");
});

/** 取第一行按钮内部的直接子元素。 */
function findRow(vnode) {
	let row;
	const walk = (node) => {
		if (row !== undefined || node === null || typeof node !== "object") return;
		if (Array.isArray(node)) { node.forEach(walk); return; }
		if (node.props !== undefined && node.props.className === "dsh-suggest-row") {
			row = node.props.children;
			return;
		}
		walk(node.props?.children);
	};
	walk(vnode);
	return row ?? [];
}

test("一条建议时序号也是 1，不会因为只有一条就省掉", () => {
	runTurn("s-num3", "c-num3", 1, ["就一条"]);
	assert.deepEqual(numberTexts(mountTail(tailProps("s-num3", 1)).vnode), ["1"]);
});
