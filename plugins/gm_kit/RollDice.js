import {getToolParameters} from "../../src/toolset.js";

/**
 *
 * @type {AiChat.FunctionTool}
 * @private
 */
export const RollDice = {
	name: "RollDice",
	description: "Produce random outcomes for probability-based events. Use only when an *actual random roll* is needed, not for deterministic math.",
	parameters: {
		type: "object",
		properties: {
			rolls: {
				type: "array",
				minItems: 1,
				items: {
					type: "object",
					properties: {
						count: {
							type: "integer",
							minimum: 1,
							maximum: 100,
						},
						sides: {
							type: "integer",
							minimum: 2,
						},
						modifier: {
							type: "integer",
							default: 0
						},
						label: {
							type: "string",
							description: "Short purpose of the roll.",
							example: "理智检定"
						},
						hidden: {
							type: "boolean",
							description: "Hide the roll from the player.",
							default: false
						}
					},
					required: ["count", "sides"]
				}
			}
		},
		required: ["rolls"]
	},
	artifact: 'o',

	script(parameters, response) {
		const rolls = response.rolls = [];

		return parameters.rolls.map(({count, sides, modifier = 0, label, hidden}) => {
			let score = modifier;
			const dices = [];
			for (let i = 0; i < count; i++) {
				const roll = Math.floor(Math.random() * sides) + 1;
				score += roll;
				dices.push(roll);
			}

			rolls.push(hidden ? null : { dices, score });
			return score+" = "+dices.join("+")+(modifier>0?"+"+modifier:modifier||"")+(label&&" ("+label+")");
		}).join("\n");
	},
	keyFunc(keys, {rolls}) {
		keys.push(rolls);
	},
	renderer(tr, last, tc) {
		const {rolls} = tr;
		if (!rolls.length) return;
		const arg = getToolParameters(tr, tc);
		return <div className="rp-dice">
			{rolls.map((res, i) => {
				if (!res) return;

				const {count, sides, modifier = 0, label} = arg.rolls[i];
				const exp = count+"d"+sides+(modifier>0?"+"+modifier:modifier||"");
				return (
					<div>
						{label}🎲{exp}
						<span className="ellipsis">[{res.dices.join('+')}]</span>
						<span style={{margin: "0 4px"}}>=</span>
						<strong>{res.score}</strong>
					</div>
				);
			})}
		</div>;
	}
};
