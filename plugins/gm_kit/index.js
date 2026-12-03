import {AskUser} from "./AskUser.js";
import {registerToolset} from "/src/toolset.js";
import "./GMToolkit.css";

import "./ui/comfy-ptc-ui.js";

/** @type {AiChat.FunctionTool} */
export const GetTime = {
	name: "GetTime",
	description: "Read current date, time and timezone",
	title: () => "查看时间",
	script: () => new Date().toString()
};

registerToolset("AskUser", "向用户提问", [AskUser], {default: true,});
registerToolset("GetTime", "读取当前时间", [GetTime], {default: true,});
