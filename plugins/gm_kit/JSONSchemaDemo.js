import "./schema/StoryTurn.js";
import {$stampLock, unconscious} from "unconscious";
import {config, selectedConversation} from "/src/states.js";
import {agentLoop} from "/src/api-request.js";

export const runSchemaRole = async (role, schema, messages, overrides) => {
	const conv = unconscious(selectedConversation);
	const msgs = $stampLock(messages);
	const conf = unconscious(config);

	let additionalBody = conf.additionalBody;

	const jsonSupport = conf.jsonSupport;
	if (jsonSupport) {
		additionalBody = {
			...additionalBody,
			response_format: jsonSupport <= 1
				? {type: "json_object"}
				: {
					type: "json_schema",
					json_schema: {
						name: role,
						strict: true,
						schema
					}
				}
		}
	}

	conv.roleId = role;

	return agentLoop(conv, msgs, {
		// 禁止调用工具
		disableTools: true,
		...overrides,
		// 必须是JSON
		additionalBody
	});
};