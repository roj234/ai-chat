import {$derived, $store, $watch, unconscious} from "unconscious";
import {config} from "/src/states.js";
import {getKV, setKV} from "/src/database.js";
import {DI_settings, onLoad} from "/src/hooks.js";
import {deepEqual} from "@roj234/shared/objects";
import {cloneNamed} from "/src/utils/utils.js";
import {GLOBAL_SETTINGS} from "/src/settings.js";
import {AS_IS} from "@roj234/shared";

export const registerConfigSync = () => {
	let servers = [...(config.db_servers || [])];

	onLoad(() => {
		const DB_CONFIG_KEY = GLOBAL_SETTINGS.filter(s => s._db).map(s => s.id);

		let snapshot = cloneNamed(config, DB_CONFIG_KEY);
		const kvStore = {
			setItem: (key, value) => setKV('config', snapshot = value),
			getItem: () => snapshot,
			removeItem: () => setKV('config')
		};
		const myStore = $store("cs:config", undefined, {
			ser: AS_IS,
			deser: AS_IS,
			persist: kvStore
		})

		getKV("config").catch((err) => {
			if (err.status === 401) return 0;
		}).then(newCfg => {
			if (!newCfg) {
				if (newCfg === 0) return;
				delete config._new;
				return;
			}

			const oldCfg = unconscious(config);
			for (const key of DB_CONFIG_KEY) delete oldCfg[key];
			Object.assign(oldCfg, newCfg);
			if (oldCfg._new) delete config._new;
			DI_settings.sync();

			myStore.value = newCfg;
		});

		$watch(config, () => {
			for (const key of DB_CONFIG_KEY) {
				if (!deepEqual(snapshot[key], config[key])) {
					myStore.value = cloneNamed(config, DB_CONFIG_KEY);
					return;
				}
			}
		}, false);

		// 切数据库服务时自动刷新页面
		$watch($derived(config.db_servers), () => {
			const b = config.db_servers;
			if (deepEqual(servers, b)) return;
			servers = [...b];

			config._new = true;
			location.reload();
		}, false);
	});
}