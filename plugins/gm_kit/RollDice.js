import {getToolParameters} from "../../src/toolset.js";

/**
 *
 * @type {AiChat.FunctionTool}
 * @private
 */
export const RollDice = {
	name: "RollDice",
	description: "Roll one group of dice for a random outcome.",
	parameters: {
		type: "object",
		properties: {
			count: {
				type: "integer",
				minimum: 1,
				maximum: 100
			},
			sides: {
				type: "integer",
				minimum: 2,
				maximum: 100
			},
			label: {
				type: "string",
				description: "Short purpose of the roll."
			},
			mode: {
				enum: ["automatic", "interactive", "hidden"],
				default: "automatic",
				description: "How the roll is resolved and presented. Only interactive allow difficulty"
			},
			difficulty: {
				type: "integer",
				description: "outcome >= difficulty to success"
			},
		},
		required: ["count", "sides"]
	},
	artifact: 'o',

	title(tc, tr) {
		const arg = getToolParameters(tr, tc, true);
		if (!arg) return;
		const {count, sides, label} = arg;
		const roll = tr.score;
		let s = roll != null ? count+"d"+sides + ' = ' + roll : '暗骰';
		if (label) s += ` (${label})`;
		return s;
	},

	script({count, sides, difficulty, comparison, mode, label}, response) {
		if (mode === 'interactive') {
			return import("/media/AnimatedDice.js").then(({default: rollDice}) => rollDice({
				description: label,
				count,
				sides,
				difficulty
			})).then(dices => {
				let score = 0;
				dices.forEach(n => score += n);
				response.score = score;
				return dices.join("+")+" = "+score;
			});
		}

		if (difficulty != null || comparison != null)
			throw 'mode=interactive is required for input';

		let score = 0;
		const dices = [];
		for (let i = 0; i < count; i++) {
			const roll = Math.floor(Math.random() * sides) + 1;
			score += roll;
			dices.push(roll);
		}

		if (mode !== 'hidden') response.score = score;
		return count === 1 ? score : dices.join("+")+" = "+score;
	},
	keyFunc(keys, {rolls}) {
		keys.push(rolls);
	},
};
