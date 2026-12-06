import {ServerEnvironment} from "@roj234/vudom";

const postMessage = self.postMessage.bind(self);

const server = new ServerEnvironment((packet, transfer) => postMessage({ _: 'v', d: packet }, transfer));

addEventListener('message', (e) => {
	const p = e.data;
	if (p._ === 'v') server.receive(p.d);
});

export {
	jsx,
	foreach,
	attach,
	rpc,
	transferCanvas,
	isReactive,
	valueOf,
	state,
	watch,
	unwatch,
	computed,
	update,
	onScopeDispose
} from "@roj234/vudom";