import {provider_presets} from "/media/provider_presets.js";
import {DI_settings, onLoad} from "/src/hooks.js";
import {AsyncButton} from "/src/components/AsyncButton.jsx";
import {unconscious} from "unconscious";

onLoad(() => {
	const DATALIST_ID = 'DL-providers';
	const owner = DI_settings.byId('endpoint');
	owner.append(<datalist id={DATALIST_ID}>
		{Object.entries(provider_presets).map(([k, v]) =>
			<option value={k} label={v}/>
		)}
	</datalist>);
	owner.children[0].setAttribute("list", DATALIST_ID);

	const target = DI_settings.byId("provider");
	const tab = DI_settings.byId("providerTab");
	target.insertBefore(<AsyncButton className={"btn ghost"} onClick={(target) => {
		const opt = unconscious(tab)[0] === '/';
		return import("./testConnection.js").then(mod => opt ? mod.testModel() : mod.testProvider())
	}}>测试</AsyncButton>, target.lastElementChild);
})